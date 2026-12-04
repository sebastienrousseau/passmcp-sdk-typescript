// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// Pieces of the Streamable HTTP binding both sides use: the request fields
// mirrored into Mcp-Name and their header encoding, and the node:http
// adapter McpServer.createHttpServer runs on.

import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { INVALID_REQUEST, isRecord, rpcError } from "./types.ts";

/**
 * The request field the Streamable HTTP binding mirrors into `Mcp-Name`, by method: `name` for
 * `tools/call` and `prompts/get`, `uri` for `resources/read`.
 */
export const NAME_FIELDS: Readonly<Record<string, string>> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
};

/**
 * @param method - the request method
 * @param params - the request params
 * @returns the value to mirror into `Mcp-Name`, or undefined when the method has none or it is
 * empty
 */
export function targetName(method: unknown, params: unknown): string | undefined {
  if (typeof method !== "string" || !Object.hasOwn(NAME_FIELDS, method) || !isRecord(params)) {
    return undefined;
  }
  const val = params[NAME_FIELDS[method]];
  return typeof val === "string" && val !== "" ? val : undefined;
}

const SENTINEL_PREFIX = "=?base64?";
const SENTINEL_SUFFIX = "?=";

function isSentinel(v: string): boolean {
  return v.startsWith(SENTINEL_PREFIX) && v.endsWith(SENTINEL_SUFFIX);
}

// headerSafe reports whether v can travel as a plain RFC 9110 field value:
// visible ASCII, space and tab, no leading or trailing whitespace, and not
// mistakable for the Base64 sentinel.
function headerSafe(v: string): boolean {
  if (isSentinel(v) || /^[ \t]|[ \t]$/.test(v)) {
    return false;
  }
  return /^[\x20-\x7e\t]*$/.test(v);
}

/**
 * Encodes a value for an HTTP header: as-is when it is visible ASCII without edge whitespace,
 * otherwise as the `=?base64?...?=` sentinel over its UTF-8 bytes.
 * @returns the header value
 */
export function encodeHeaderValue(v: string): string {
  return headerSafe(v)
    ? v
    : `${SENTINEL_PREFIX}${Buffer.from(v, "utf8").toString("base64")}${SENTINEL_SUFFIX}`;
}

/**
 * Reverses {@link encodeHeaderValue}.
 * @returns the decoded value, or null for a malformed sentinel
 */
export function decodeHeaderValue(v: string): string | null {
  if (!isSentinel(v)) {
    return v;
  }
  const body = v.slice(SENTINEL_PREFIX.length, v.length - SENTINEL_SUFFIX.length);
  if (body.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(body)) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(body, "base64"));
  } catch {
    return null;
  }
}

/** What {@link nodePostServer} hands each POST to: the body and the two headers it reads. */
export type PostHandler = (
  raw: Uint8Array,
  headers: { readonly origin?: string; readonly protocolVersion?: string },
) => Promise<{ readonly status: number; readonly body: string | null }>;

function firstHeader(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Builds an unstarted `node:http` server that answers anything but POST with 405 and passes
 * each POST body, with its Origin and MCP-Protocol-Version headers, to `handle`.
 * @param handle - answers one POST
 * @returns the server
 */
export function nodePostServer(handle: PostHandler): Server {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    if (req.method !== "POST") {
      res.writeHead(405, { Allow: "POST", "Content-Type": "application/json" });
      res.end(JSON.stringify(rpcError(null, INVALID_REQUEST, "Method Not Allowed")));
      return;
    }
    const chunks: Buffer[] = [];
    for await (const chunk of req) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array));
    }
    const out = await handle(Buffer.concat(chunks), {
      origin: firstHeader(req.headers.origin),
      protocolVersion: firstHeader(req.headers["mcp-protocol-version"]),
    });
    if (out.body === null) {
      res.writeHead(out.status).end();
      return;
    }
    res.writeHead(out.status, { "Content-Type": "application/json" });
    res.end(out.body);
  });
}
