// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
// SPDX-License-Identifier: Apache-2.0

// Envelope rules of MCP 2026-07-28 that apply to every request rather than
// to any one method.
//
// A server on 2026-07-28 that also declares handshake-era revisions in
// supportedVersions serves both generations on one endpoint. A request that
// carries neither stateless _meta key (and no 2026-07-28 HTTP header) is
// then a handshake-era request and is answered as one; anything else is a
// stateless request and must carry both keys. A server that declares only
// 2026-07-28 treats every request as stateless.

import {
  INVALID_PARAMS,
  isRecord,
  type JsonRpcResponse,
  type McpRevision,
  META_CLIENT_CAPABILITIES,
  META_PROTOCOL_VERSION,
  META_SERVER_INFO,
  REVISION_2026_07_28,
  rpcError,
} from "./types.ts";

export interface RevisionView {
  readonly revision: McpRevision;
  readonly supportedVersions: readonly McpRevision[];
}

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

export function isStatelessRequest(
  view: RevisionView,
  method: string,
  params: unknown,
  statelessHint: boolean,
): boolean {
  if (view.revision !== REVISION_2026_07_28) {
    return false;
  }
  return (
    statelessHint ||
    method === "server/discover" ||
    !servesHandshakeEra(view) ||
    hasStatelessMeta(params)
  );
}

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

// metaRefusal is the -32602 answer to a stateless request whose _meta lacks
// a required key, or null when the request is not one. Envelope errors and
// notifications are left to the ordinary dispatch path.
export function metaRefusal(
  view: RevisionView,
  req: unknown,
  statelessHint: boolean,
): JsonRpcResponse | null {
  if (!isRecord(req) || !Object.hasOwn(req, "id") || typeof req.method !== "string") {
    return null;
  }
  if (isRemovedMethod(view, req.method)) {
    return null;
  }
  if (!isStatelessRequest(view, req.method, req.params, statelessHint)) {
    return null;
  }
  const missing = missingRequestMeta(req.params);
  if (missing.length === 0) {
    return null;
  }
  const id = typeof req.id === "string" || typeof req.id === "number" ? req.id : null;
  return rpcError(id, INVALID_PARAMS, `Invalid params: _meta is missing ${missing.join(", ")}`, {
    missing,
  });
}

// completeResult stamps a stateless result with the resultType every
// 2026-07-28 result carries, and the serverInfo servers SHOULD put in each
// result's _meta. A handler that already chose a resultType keeps it.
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

export function assertToolName(name: string): void {
  if (!TOOL_NAME_RE.test(name)) {
    throw new Error(
      `Tool.name must be 1-128 characters of A-Z a-z 0-9 _ - . (got ${JSON.stringify(name.slice(0, 140))})`,
    );
  }
}

export function decodeJsonOrUndefined(raw: string | Uint8Array): unknown {
  try {
    const text =
      typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}
