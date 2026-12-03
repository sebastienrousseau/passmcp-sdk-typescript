// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// The client side of Streamable HTTP.

import { encodeHeaderValue, targetName } from "./http_shared.ts";
import type { FetchLike } from "./http_transport.ts";
import {
  INVALID_REQUEST,
  isRecord,
  JsonRpcError,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpRevision,
  REVISION_2026_07_28,
} from "./types.ts";

/**
 * Options for {@link HttpClientTransport}: a `bearerToken`, the `protocolVersion` to name in
 * `MCP-Protocol-Version` (default 2026-07-28; null sends no header), extra `headers`, and a
 * `fetchFn` (default the global `fetch`).
 */
export interface HttpTransportOptions {
  readonly bearerToken?: string;
  readonly protocolVersion?: McpRevision | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchFn?: FetchLike;
}

/**
 * The client side of Streamable HTTP. It sends each request as a POST with the bearer token,
 * the session id it was given, and the version headers: none on `initialize`, the negotiated
 * revision after it, otherwise `protocolVersion`; on 2026-07-28 it also mirrors `MCP-Method`
 * and `Mcp-Name` (Base64 sentinel for unsafe values).
 */
export class HttpClientTransport {
  /** The MCP endpoint URL. */
  readonly endpoint: string;
  /** The access token sent as `Authorization: Bearer`, if any. */
  readonly bearerToken?: string;
  /** The revision named before any `initialize`; null sends no version header. */
  readonly protocolVersion: McpRevision | null;
  /** The `Mcp-Session-Id` the server last handed out, sent back on later requests. */
  sessionId: string | null = null;
  /**
   * The revision an `initialize` settled on; later requests name it in `MCP-Protocol-Version`
   * instead of `protocolVersion`.
   */
  negotiatedVersion: string | null = null;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly fetchFn: FetchLike;

  /**
   * @param endpoint - the MCP endpoint URL
   * @param options - token, version, headers and fetch function
   */
  constructor(endpoint: string, options?: HttpTransportOptions) {
    this.endpoint = endpoint;
    this.bearerToken = options?.bearerToken;
    this.protocolVersion =
      options?.protocolVersion === undefined ? REVISION_2026_07_28 : options.protocolVersion;
    this.extraHeaders = options?.headers ?? {};
    this.fetchFn = options?.fetchFn ?? fetch;
  }

  /**
   * Sends one message.
   * @param payload - the JSON-RPC request or notification
   * @returns the response, or null on HTTP 202/204 or an empty success body
   * @throws {@link JsonRpcError} -32600 on an empty error body (with `status` and
   * `wwwAuthenticate` in `data`) or a non-object response
   */
  readonly send = async (payload: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
    const hdrs: Record<string, string> = {
      "Content-Type": "application/json",
      Accept: "application/json, text/event-stream",
      ...this.extraHeaders,
    };
    if (this.bearerToken) {
      hdrs.Authorization = `Bearer ${this.bearerToken}`;
    }
    if (this.sessionId) {
      hdrs["Mcp-Session-Id"] = this.sessionId;
    }
    const version = this.headerVersion(payload.method);
    if (version !== null) {
      hdrs["MCP-Protocol-Version"] = version;
    }
    if (version === REVISION_2026_07_28) {
      hdrs["MCP-Method"] = payload.method;
      const name = targetName(payload.method, payload.params);
      if (name !== undefined) {
        hdrs["Mcp-Name"] = encodeHeaderValue(name);
      }
    }
    const resp = await this.fetchFn(this.endpoint, {
      method: "POST",
      headers: hdrs,
      body: JSON.stringify(payload),
    });
    const sid = resp.headers.get("Mcp-Session-Id");
    if (sid) {
      this.sessionId = sid;
    }
    if (resp.status === 202 || resp.status === 204) {
      return null;
    }
    const text = await resp.text();
    if (text.trim() === "") {
      if (resp.status >= 400) {
        throw new JsonRpcError(INVALID_REQUEST, `HTTP ${resp.status}`, {
          status: resp.status,
          wwwAuthenticate: resp.headers.get("WWW-Authenticate"),
        });
      }
      return null;
    }
    const decoded: unknown = JSON.parse(text);
    if (!isRecord(decoded)) {
      throw new JsonRpcError(INVALID_REQUEST, "Invalid JSON-RPC response envelope");
    }
    if (payload.method === "initialize" && isRecord(decoded.result)) {
      const negotiated = decoded.result.protocolVersion;
      this.negotiatedVersion = typeof negotiated === "string" ? negotiated : null;
    }
    return decoded as unknown as JsonRpcResponse;
  };

  // headerVersion is the MCP-Protocol-Version a request carries: none on
  // the handshake-era initialize, which negotiates it, and none when the
  // caller turned the header off.
  private headerVersion(method: string): string | null {
    if (this.protocolVersion === null || method === "initialize") {
      return null;
    }
    return this.negotiatedVersion ?? this.protocolVersion;
  }
}
