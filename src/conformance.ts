// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// Envelope rules of MCP 2026-07-28 that apply to every request rather than
// to any one method.
//
// A server on 2026-07-28 that also declares handshake-era revisions in
// supportedVersions serves both generations on one endpoint, choosing the
// era from how the client opens (versioning, Backward Compatibility): an
// initialize opens a handshake-era conversation, and only that conversation
// (the stdio connection, or HTTP requests naming a handshake-era
// MCP-Protocol-Version) is answered without the stateless _meta. Any other
// request is stateless and must carry both keys. A server that declares
// only 2026-07-28 treats every request as stateless.

import {
  INVALID_PARAMS,
  isRecord,
  type JsonRpcResponse,
  type McpRevision,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  HEADER_MISMATCH,
  REVISION_2026_07_28,
  rpcError,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "./types.ts";

/** The part of a server the envelope rules read: its revision and the revisions it declares. */
export interface RevisionView {
  readonly revision: McpRevision;
  readonly supportedVersions: readonly McpRevision[];
}

/** @returns whether the server also declares a handshake-era revision, which makes it dual-era. */
export function servesHandshakeEra(view: RevisionView): boolean {
  return view.supportedVersions.some((v) => v !== REVISION_2026_07_28);
}

// Methods 2026-07-28 removed. A server answers them only while it declares a
// handshake-era revision in supportedVersions; otherwise they are -32601.
const REMOVED_METHODS: ReadonlySet<string> = new Set([
  "initialize",
  "ping",
  "logging/setLevel",
  "resources/subscribe",
  "resources/unsubscribe",
]);

/**
 * Methods 2026-07-28 removed (`initialize`, `ping`, `logging/setLevel`, `resources/subscribe`,
 * `resources/unsubscribe`). A server answers them only while it declares a handshake-era
 * revision in `supportedVersions`; otherwise they are -32601.
 * @returns whether `method` is removed for this server
 */
export function isRemovedMethod(view: RevisionView, method: string): boolean {
  return (
    view.revision === REVISION_2026_07_28 &&
    REMOVED_METHODS.has(method) &&
    !servesHandshakeEra(view)
  );
}

function requestMeta(params: unknown): Record<string, unknown> {
  return isRecord(params) && isRecord(params._meta) ? params._meta : {};
}

function hasStatelessMeta(params: unknown): boolean {
  const meta = requestMeta(params);
  return Object.hasOwn(meta, META_PROTOCOL_VERSION) || Object.hasOwn(meta, META_CLIENT_CAPABILITIES);
}

/**
 * What the transport knows about the conversation a request belongs to: `stateless` when it
 * declared 2026-07-28 (the HTTP header), and `legacy` when the client opened it with
 * `initialize`.
 */
export interface EraHint {
  readonly stateless?: boolean;
  readonly legacy?: boolean;
}

/**
 * Decides whether a request is served under the 2026-07-28 stateless rules. On a 2026-07-28
 * server it is, unless the server is dual-era and the request carries no stateless `_meta` and
 * is either `initialize` or part of a conversation opened by one.
 * @param view - the server's revisions
 * @param method - the request method
 * @param params - the request params
 * @param hint - what the transport knows
 * @returns true for a stateless request
 */
export function isStatelessRequest(
  view: RevisionView,
  method: string,
  params: unknown,
  hint: EraHint,
): boolean {
  if (view.revision !== REVISION_2026_07_28) {
    return false;
  }
  if (hint.stateless === true || !servesHandshakeEra(view) || hasStatelessMeta(params)) {
    return true;
  }
  return method !== "initialize" && hint.legacy !== true;
}

/**
 * @returns the required `_meta` keys (protocol version, client capabilities) that `params`
 * lacks or carries with the wrong type.
 */
export function missingRequestMeta(params: unknown): string[] {
  const meta = requestMeta(params);
  const missing: string[] = [];
  const version = meta[META_PROTOCOL_VERSION];
  if (typeof version !== "string" || version === "") {
    missing.push(META_PROTOCOL_VERSION);
  }
  if (!isRecord(meta[META_CLIENT_CAPABILITIES])) {
    missing.push(META_CLIENT_CAPABILITIES);
  }
  return missing;
}

/** @returns the request id when it is a string or number, otherwise null. */
export function rpcIdOf(req: Record<string, unknown>): string | number | null {
  return typeof req.id === "string" || typeof req.id === "number" ? req.id : null;
}

/**
 * Builds the -32022 error for a protocol version the server does not implement, listing the
 * versions it does.
 * @param view - the server's revisions
 * @param id - the request id
 * @param requested - the version the client asked for
 * @returns the error response
 */
export function unsupportedVersion(
  view: RevisionView,
  id: string | number | null,
  requested: string,
): JsonRpcResponse {
  return rpcError(id, UNSUPPORTED_PROTOCOL_VERSION, "Unsupported protocol version", {
    supported: [...view.supportedVersions],
    requested,
  });
}

function isSupportedVersion(view: RevisionView, version: string): boolean {
  return (view.supportedVersions as readonly string[]).includes(version);
}

/**
 * The answer to a stateless request whose `_meta` lacks a required key (-32602) or names a
 * version the server does not implement (-32022). Envelope errors and notifications are left to
 * the ordinary dispatch path.
 * @param view - the server's revisions
 * @param req - the decoded request
 * @param hint - what the transport knows
 * @returns the error response, or null when the request is not refused
 */
export function metaRefusal(
  view: RevisionView,
  req: unknown,
  hint: EraHint,
): JsonRpcResponse | null {
  if (!isRecord(req) || !Object.hasOwn(req, "id") || typeof req.method !== "string") {
    return null;
  }
  if (isRemovedMethod(view, req.method)) {
    return null;
  }
  if (!isStatelessRequest(view, req.method, req.params, hint)) {
    return null;
  }
  const id = rpcIdOf(req);
  const missing = missingRequestMeta(req.params);
  if (missing.length > 0) {
    return rpcError(id, INVALID_PARAMS, `Invalid params: _meta is missing ${missing.join(", ")}`, {
      missing,
    });
  }
  const version = requestMeta(req.params)[META_PROTOCOL_VERSION] as string;
  return isSupportedVersion(view, version) ? null : unsupportedVersion(view, id, version);
}

/**
 * The outcome of the `MCP-Protocol-Version` header check: either a refusal (always HTTP 400) or
 * the era hint the request is served under.
 */
export type HttpEra =
  | { readonly refusal: JsonRpcResponse; readonly hint?: undefined }
  | { readonly refusal?: undefined; readonly hint: EraHint };

/**
 * Applies the Streamable HTTP version-header rules. Every POST carries `MCP-Protocol-Version`
 * except the handshake-era `initialize`, which negotiates it; this server supports no client
 * older than 2025-06-18, so a missing header is refused with -32020. An unsupported version is
 * -32022, and a header that disagrees with `_meta` is -32020.
 * @param view - the server's revisions
 * @param header - the header value, or null when absent
 * @param decoded - the decoded body
 * @returns the refusal or the era hint
 */
export function httpEra(view: RevisionView, header: string | null, decoded: unknown): HttpEra {
  if (!isRecord(decoded) || typeof decoded.method !== "string") {
    return { hint: {} };
  }
  const id = rpcIdOf(decoded);
  if (header === null) {
    return decoded.method === "initialize"
      ? { hint: { legacy: true } }
      : { refusal: rpcError(id, HEADER_MISMATCH, "MCP-Protocol-Version header is missing") };
  }
  if (!isSupportedVersion(view, header)) {
    return { refusal: unsupportedVersion(view, id, header) };
  }
  const bodyVer = requestMeta(decoded.params)[META_PROTOCOL_VERSION];
  if (bodyVer !== undefined && bodyVer !== header) {
    return {
      refusal: rpcError(id, HEADER_MISMATCH, "MCP-Protocol-Version disagrees with _meta"),
    };
  }
  const stateless = header === REVISION_2026_07_28;
  return { hint: { stateless, legacy: !stateless } };
}

/**
 * Stamps a stateless result with the `resultType` every 2026-07-28 result carries, and the
 * `serverInfo` servers SHOULD put in each result's `_meta`. A handler that already chose a
 * `resultType` keeps it.
 * @param result - the handler's result
 * @param serverInfo - the server's name and version
 * @returns the stamped result
 */
export function completeResult(
  result: Record<string, unknown>,
  serverInfo: Readonly<Record<string, string>>,
): Record<string, unknown> {
  const meta = isRecord(result._meta) ? result._meta : {};
  return {
    ...result,
    resultType: typeof result.resultType === "string" ? result.resultType : "complete",
    _meta: { ...meta, [META_SERVER_INFO]: { ...serverInfo } },
  };
}

// Tool names SHOULD be 1-128 characters of A-Z a-z 0-9 _ - . so that
// clients, gateways and the Mcp-Name header carry them unchanged.
const TOOL_NAME_RE = /^[A-Za-z0-9_.-]{1,128}$/;

/**
 * Checks a tool name is 1-128 characters of `A-Z a-z 0-9 _ - .`.
 * @throws Error when it is not
 */
export function assertToolName(name: string): void {
  if (!TOOL_NAME_RE.test(name)) {
    throw new Error(
      `Tool.name must be 1-128 characters of A-Z a-z 0-9 _ - . (got ${JSON.stringify(name.slice(0, 140))})`,
    );
  }
}

/** @returns the parsed JSON, or undefined when `raw` is not UTF-8 JSON. */
export function decodeJsonOrUndefined(raw: string | Uint8Array): unknown {
  try {
    const text =
      typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
