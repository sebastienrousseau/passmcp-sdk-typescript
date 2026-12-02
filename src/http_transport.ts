// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
// SPDX-License-Identifier: Apache-2.0

import { randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { httpEra, metaRefusal } from "./conformance.ts";
import { buildBearerChallenge } from "./oauth.ts";
import { loopbackOriginOrAbsent } from "./origin.ts";
import type { McpServer, OriginGuard } from "./server.ts";
import {
  HEADER_MISMATCH,
  INVALID_REQUEST,
  isRecord,
  JsonRpcError,
  type JsonRpcRequest,
  type JsonRpcResponse,
  type McpRevision,
  METHOD_NOT_FOUND,
  PARSE_ERROR,
  REVISION_2026_07_28,
  rpcError,
} from "./types.ts";

export type BearerValidator = (token: string) => Promise<boolean> | boolean;
export type FetchLike = (input: string | URL | Request, init?: RequestInit) => Promise<Response>;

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

// The Streamable HTTP binding mirrors params.name or params.uri into
// Mcp-Name for these methods.
const NAME_FIELDS: Readonly<Record<string, string>> = {
  "tools/call": "name",
  "prompts/get": "name",
  "resources/read": "uri",
};

function targetName(method: unknown, params: unknown): string | undefined {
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

function encodeHeaderValue(v: string): string {
  return headerSafe(v)
    ? v
    : `${SENTINEL_PREFIX}${Buffer.from(v, "utf8").toString("base64")}${SENTINEL_SUFFIX}`;
}

function decodeHeaderValue(v: string): string | null {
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

export class StreamableHttpHandler {
  readonly server: McpServer;
  private readonly originGuard?: OriginGuard;
  private readonly bearerValidator?: BearerValidator;
  private readonly resourceMetadataUrl: string;
  private readonly requiredScope: string;
  private readonly enableSessions: boolean;
  private readonly requireSession: boolean;
  private readonly sessions = new Set<string>();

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

  createNodeServer(): Server {
    const listener = this.toNodeListener();
    return createServer((req, res) => {
      void listener(req, res);
    });
  }
}

export function createFetchHandler(
  server: McpServer,
  options?: StreamableHttpOptions,
): FetchLike {
  return new StreamableHttpHandler(server, options).fetch;
}

export interface HttpTransportOptions {
  readonly bearerToken?: string;
  readonly protocolVersion?: McpRevision | null;
  readonly headers?: Readonly<Record<string, string>>;
  readonly fetchFn?: FetchLike;
}

export class HttpClientTransport {
  readonly endpoint: string;
  readonly bearerToken?: string;
  readonly protocolVersion: McpRevision | null;
  sessionId: string | null = null;
  // negotiatedVersion is the revision an initialize settled on; later
  // requests name it in MCP-Protocol-Version instead of protocolVersion.
  negotiatedVersion: string | null = null;
  private readonly extraHeaders: Readonly<Record<string, string>>;
  private readonly fetchFn: FetchLike;

  constructor(endpoint: string, options?: HttpTransportOptions) {
    this.endpoint = endpoint;
    this.bearerToken = options?.bearerToken;
    this.protocolVersion =
      options?.protocolVersion === undefined ? REVISION_2026_07_28 : options.protocolVersion;
    this.extraHeaders = options?.headers ?? {};
    this.fetchFn = options?.fetchFn ?? fetch;
  }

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
