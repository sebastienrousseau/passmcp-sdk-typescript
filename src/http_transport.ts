// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { httpEra, metaRefusal } from "./conformance.ts";
import { decodeHeaderValue, NAME_FIELDS, targetName } from "./http_shared.ts";
import { buildBearerChallenge } from "./oauth.ts";
import { loopbackOriginOrAbsent } from "./origin.ts";
import type { McpServer, OriginGuard } from "./server.ts";
import {
  HEADER_MISMATCH,
  INVALID_REQUEST,
  isRecord,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  REVISION_2026_07_28,
  rpcError,
} from "./types.ts";

/**
 * Decides whether a bearer token is valid for this resource server; it should check the
 * audience (RFC 8707) as well as the signature or introspection result.
 */
export type BearerValidator = (token: string) => Promise<boolean> | boolean;
/** The shape of the WHATWG `fetch` function, used both to serve and to send requests. */
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

/**
 * Options for {@link StreamableHttpHandler}: an `originGuard` (default: the server's, else
 * loopback only), a `bearerValidator` that turns on authentication, the `resourceMetadataUrl`
 * and `requiredScope` its 401 challenge names, and `Mcp-Session-Id` handling (`enableSessions`,
 * default on for handshake-era servers; `requireSession`).
 */
export interface StreamableHttpOptions {
  readonly originGuard?: OriginGuard;
  readonly bearerValidator?: BearerValidator;
  readonly resourceMetadataUrl?: string;
  readonly requiredScope?: string;
  readonly enableSessions?: boolean;
  readonly requireSession?: boolean;
}

function jsonResponse(
  status: number,
  payload: unknown,
  extraHeaders?: Record<string, string>,
): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      "Content-Type": "application/json",
      ...(extraHeaders ?? {}),
    },
  });
}

function extractBearerToken(authHeader: string | null): string | null {
  if (!authHeader) {
    return null;
  }
  const match = /^\s*Bearer\s+(\S+)\s*$/i.exec(authHeader);
  return match ? match[1] : null;
}

function readRequestId(decoded: unknown): string | number | null {
  if (!isRecord(decoded)) {
    return null;
  }
  const rawId = decoded.id;
  return typeof rawId === "string" || typeof rawId === "number" ? rawId : null;
}


interface BodyShape {
  readonly method: unknown;
  readonly params: unknown;
  readonly isRequest: boolean;
}

function bodyShape(decoded: unknown): BodyShape {
  if (!isRecord(decoded)) {
    return { method: undefined, params: undefined, isRequest: false };
  }
  return { method: decoded.method, params: decoded.params, isRequest: Object.hasOwn(decoded, "id") };
}

function methodHeaderProblem(hdr: string | null, bodyMethod: unknown, strict: boolean): string | null {
  if (hdr === null) {
    return strict ? "MCP-Method header is missing" : null;
  }
  return hdr === bodyMethod ? null : "MCP-Method header disagrees with body method";
}

function nameHeaderProblem(hdr: string | null, body: BodyShape, strict: boolean): string | null {
  if (typeof body.method !== "string" || !Object.hasOwn(NAME_FIELDS, body.method)) {
    return null;
  }
  const bodyName = targetName(body.method, body.params);
  if (hdr === null) {
    return strict && bodyName !== undefined ? "Mcp-Name header is missing" : null;
  }
  return decodeHeaderValue(hdr) === bodyName ? null : "Mcp-Name header disagrees with body";
}

// checkStatelessHeaders validates the headers the 2026-07-28 binding
// mirrors from the body. A request declaring 2026-07-28 must carry
// MCP-Method, and Mcp-Name for tools/call, prompts/get and resources/read;
// any mirrored header present must match the body (Mcp-Name after Base64
// sentinel decoding). Failures are HTTP 400 with -32020.
function checkStatelessHeaders(req: Request, decoded: unknown): Response | null {
  const protoHdr = req.headers.get("MCP-Protocol-Version");
  const methodHdr = req.headers.get("MCP-Method");
  if (protoHdr !== REVISION_2026_07_28 && methodHdr === null) {
    return null;
  }
  const body = bodyShape(decoded);
  const strict = protoHdr === REVISION_2026_07_28 && body.isRequest;
  const problem =
    methodHeaderProblem(methodHdr, body.method, strict) ??
    nameHeaderProblem(req.headers.get("Mcp-Name"), body, strict);
  return problem === null
    ? null
    : jsonResponse(400, rpcError(readRequestId(decoded), HEADER_MISMATCH, problem));
}

function nodeRequestHeaders(req: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [k, v] of Object.entries(req.headers)) {
    if (typeof v === "string") {
      headers.set(k, v);
    } else if (Array.isArray(v) && v.length > 0) {
      headers.set(k, v[0]);
    }
  }
  return headers;
}

/**
 * Serves an {@link McpServer} over Streamable HTTP as a `fetch` handler or a `node:http`
 * listener. Each POST is checked in order: Origin (403), bearer token (401 with an RFC 6750 /
 * RFC 9728 challenge), method (405 for anything but POST), JSON (400, -32700), the
 * `MCP-Protocol-Version` rules (400, -32020 or -32022), the mirrored `MCP-Method` and
 * `Mcp-Name` headers (400, -32020), the session (404), and the request `_meta` (400, -32602).
 * An unknown method on a 2026-07-28 server is 404; a notification is 202.
 */
export class StreamableHttpHandler {
  /** The server requests are dispatched to. */
  readonly server: McpServer;
  private readonly originGuard?: OriginGuard;
  private readonly bearerValidator?: BearerValidator;
  private readonly resourceMetadataUrl: string;
  private readonly requiredScope: string;
  private readonly enableSessions: boolean;
  private readonly requireSession: boolean;
  private readonly sessions = new Set<string>();

  /**
   * @param server - the server to expose
   * @param options - origin, authentication and session settings
   */
  constructor(server: McpServer, options?: StreamableHttpOptions) {
    this.server = server;
    this.originGuard = options?.originGuard ?? server.originGuard;
    this.bearerValidator = options?.bearerValidator;
    this.resourceMetadataUrl = options?.resourceMetadataUrl ?? "";
    this.requiredScope = options?.requiredScope ?? "";
    this.requireSession = options?.requireSession ?? false;
    this.enableSessions =
      options?.enableSessions ?? (this.requireSession || server.revision !== REVISION_2026_07_28);
  }

  private async authenticate(req: Request): Promise<Response | null> {
    if (!this.bearerValidator) {
      return null;
    }
    const token = extractBearerToken(req.headers.get("Authorization"));
    if (token !== null && (await this.bearerValidator(token))) {
      return null;
    }
    const challenge = buildBearerChallenge({
      resourceMetadata: this.resourceMetadataUrl,
      scope: this.requiredScope,
      error: token !== null ? "invalid_token" : undefined,
    });
    return jsonResponse(401, rpcError(null, INVALID_REQUEST, "Unauthorized"), {
      "WWW-Authenticate": challenge,
    });
  }

  private checkSession(
    req: Request,
    decoded: unknown,
  ): { err: Response | null; headers: Record<string, string> } {
    if (!this.enableSessions) {
      return { err: null, headers: {} };
    }
    const method = isRecord(decoded) ? decoded.method : undefined;
    const reqId = readRequestId(decoded);
    const sid = req.headers.get("Mcp-Session-Id");
    if (method === "initialize") {
      const newSid = randomBytes(18).toString("base64url");
      this.sessions.add(newSid);
      return { err: null, headers: { "Mcp-Session-Id": newSid } };
    }
    if ((sid === null && this.requireSession) || (sid !== null && !this.sessions.has(sid))) {
      return {
        err: jsonResponse(404, rpcError(reqId, INVALID_REQUEST, "Unknown session")),
        headers: {},
      };
    }
    return { err: null, headers: sid ? { "Mcp-Session-Id": sid } : {} };
  }

  private async preflight(req: Request): Promise<Response | null> {
    const origin = req.headers.get("Origin");
    const originOk = this.originGuard
      ? this.originGuard.isAllowed(origin)
      : loopbackOriginOrAbsent(origin);
    if (!originOk) {
      return jsonResponse(403, rpcError(null, INVALID_REQUEST, "Forbidden Origin"));
    }
    const authErr = await this.authenticate(req);
    if (authErr !== null) {
      return authErr;
    }
    if (req.method.toUpperCase() !== "POST") {
      return jsonResponse(405, rpcError(null, INVALID_REQUEST, "Method Not Allowed"), {
        Allow: "POST",
      });
    }
    return null;
  }

  /**
   * Handles one HTTP request.
   * @param input - a `Request`, or a URL with `init`
   * @param init - request options when `input` is a URL
   * @returns the HTTP response
   */
  readonly fetch: FetchLike = async (
    input: string | URL | Request,
    init?: RequestInit,
  ): Promise<Response> => {
    const req = input instanceof Request ? input : new Request(input, init);
    const pre = await this.preflight(req);
    if (pre !== null) {
      return pre;
    }
    let decoded: unknown;
    try {
      decoded = JSON.parse(await req.text());
    } catch {
      return jsonResponse(400, rpcError(null, PARSE_ERROR, "Parse error"));
    }
    const era = httpEra(this.server, req.headers.get("MCP-Protocol-Version"), decoded);
    if (era.refusal) {
      return jsonResponse(400, era.refusal);
    }
    const mismatch = checkStatelessHeaders(req, decoded);
    if (mismatch !== null) {
      return mismatch;
    }
    const sess = this.checkSession(req, decoded);
    if (sess.err !== null) {
      return sess.err;
    }
    const refusal = metaRefusal(this.server, decoded, era.hint);
    if (refusal !== null) {
      return jsonResponse(400, refusal, sess.headers);
    }
    const rpcResp = await this.server.handleRequest(decoded, era.hint);
    if (rpcResp === null) {
      return new Response(null, { status: 202, headers: sess.headers });
    }
    const isUnknownOn2026 =
      this.server.revision === REVISION_2026_07_28 && rpcResp.error?.code === METHOD_NOT_FOUND;
    return jsonResponse(isUnknownOn2026 ? 404 : 200, rpcResp, sess.headers);
  };

  /**
   * @returns a `node:http` request listener that adapts Node requests to {@link
   * StreamableHttpHandler.fetch}.
   */
  toNodeListener(): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
    return async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
      const chunks: Buffer[] = [];
      for await (const chunk of req) {
        chunks.push(Buffer.from(chunk as Uint8Array));
      }
      const method = req.method ?? "GET";
      const hasBody = method !== "GET" && method !== "HEAD";
      const webReq = new Request(`http://${req.headers.host ?? "127.0.0.1"}${req.url ?? "/mcp"}`, {
        method,
        headers: nodeRequestHeaders(req),
        body: hasBody ? Buffer.concat(chunks) : undefined,
      });
      const webResp = await this.fetch(webReq);
      const outHeaders: Record<string, string> = {};
      webResp.headers.forEach((val, key) => {
        outHeaders[key] = val;
      });
      res.writeHead(webResp.status, outHeaders);
      const bodyBuf = Buffer.from(await webResp.arrayBuffer());
      res.end(bodyBuf.length > 0 ? bodyBuf : undefined);
    };
  }

  /** @returns an unstarted `node:http` server; call `listen` on it. */
  createNodeServer(): Server {
    const listener = this.toNodeListener();
    return createServer((req, res) => {
      void listener(req, res);
    });
  }
}

/**
 * Shorthand for `new StreamableHttpHandler(server, options).fetch`.
 * @returns the fetch handler
 */
export function createFetchHandler(
  server: McpServer,
  options?: StreamableHttpOptions,
): FetchLike {
  return new StreamableHttpHandler(server, options).fetch;
}
