// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

/**
 * MCP revision 2026-07-28: stateless, every request carries its version and client capabilities
 * in `_meta`.
 */
export const REVISION_2026_07_28 = "2026-07-28";
/** MCP revision 2025-11-25: handshake era, negotiated once by `initialize`. */
export const REVISION_2025_11_25 = "2025-11-25";
/** MCP revision 2025-06-18: handshake era, the oldest revision this SDK speaks. */
export const REVISION_2025_06_18 = "2025-06-18";

/** An MCP protocol revision this SDK implements. */
export type McpRevision =
  | typeof REVISION_2026_07_28
  | typeof REVISION_2025_11_25
  | typeof REVISION_2025_06_18;

/**
 * Every revision this SDK implements, newest first. A 2026-07-28 server declares all of them
 * unless told otherwise.
 */
export const SUPPORTED_REVISIONS: readonly McpRevision[] = [
  REVISION_2026_07_28,
  REVISION_2025_11_25,
  REVISION_2025_06_18,
];

/** JSON-RPC error code: the request body is not valid JSON. */
export const PARSE_ERROR = -32700;
/** JSON-RPC error code: the body is not a valid JSON-RPC request. */
export const INVALID_REQUEST = -32600;
/** JSON-RPC error code: the method is unknown, or its capability is not declared. */
export const METHOD_NOT_FOUND = -32601;
/**
 * JSON-RPC error code: the params are invalid, including a 2026-07-28 request missing its
 * `_meta` and an unknown resource on 2026-07-28 (SEP-2164).
 */
export const INVALID_PARAMS = -32602;
/** JSON-RPC error code: a handler failed. */
export const INTERNAL_ERROR = -32603;
/** MCP error code for an unknown resource on the handshake-era revisions. */
export const LEGACY_RESOURCE_NOT_FOUND = -32002;
/**
 * MCP error code (`HeaderMismatch`): a Streamable HTTP header is missing, malformed or
 * disagrees with the body. Sent with HTTP 400.
 */
export const HEADER_MISMATCH = -32020;
/**
 * MCP error code (`UnsupportedProtocolVersionError`): the requested protocol version is not
 * implemented. `error.data` carries `supported` (the versions the server implements) and
 * `requested`.
 */
export const UNSUPPORTED_PROTOCOL_VERSION = -32022;

/** `_meta` key under which a 2026-07-28 result names the server (`{ name, version }`). */
export const META_SERVER_INFO = "io.modelcontextprotocol/serverInfo";
/** `_meta` key under which a 2026-07-28 request names its protocol version. */
export const META_PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
/** `_meta` key under which a 2026-07-28 request declares the client's capabilities. */
export const META_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
/** `_meta` key under which a 2026-07-28 request may name the client. */
export const META_CLIENT_INFO = "io.modelcontextprotocol/clientInfo";

/**
 * A JSON-RPC error. Handlers throw it to answer with a specific code; clients throw it when a
 * server answers with an error.
 */
export class JsonRpcError extends Error {
  /** The JSON-RPC error code, for example {@link INVALID_PARAMS}. */
  readonly code: number;
  /** The optional `error.data` payload. */
  readonly data: unknown;

  /**
   * @param code - the JSON-RPC error code
   * @param message - a short human-readable description
   * @param data - optional structured detail sent as `error.data`
   */
  constructor(code: number, message: string, data?: unknown) {
    super(message);
    this.name = "JsonRpcError";
    this.code = code;
    this.data = data;
  }

  /**
   * @returns the `error` member of a JSON-RPC response: `code`, `message` and `data` when set.
   */
  toWire(): Record<string, unknown> {
    const out: Record<string, unknown> = { code: this.code, message: this.message };
    if (this.data !== undefined) {
      out.data = this.data;
    }
    return out;
  }
}

/** Behaviour hints a tool declares (MCP `ToolAnnotations`). They are hints, not guarantees. */
export interface ToolAnnotations {
  readonly title?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
}

/**
 * A tool a server registers. Top-level hints are shorthands for the same fields in
 * `annotations`, which win when both are set. A tool without `readOnlyHint: true` is treated as
 * mutating.
 */
export interface Tool {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly readOnlyHint?: boolean;
  readonly destructiveHint?: boolean;
  readonly idempotentHint?: boolean;
  readonly openWorldHint?: boolean;
  readonly annotations?: ToolAnnotations;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
}

/** One text item of a tool result's `content`. */
export interface ToolContentItem {
  readonly type: "text";
  readonly text: string;
}

/**
 * The full result a tool handler may return: `content`, optional `structuredContent` (checked
 * against the tool's `outputSchema`) and `isError`.
 */
export interface ToolCallOutput {
  readonly content: readonly ToolContentItem[];
  readonly structuredContent?: Record<string, unknown>;
  readonly isError?: boolean;
}

/** A resource a server registers, read through `resources/read` by its `uri`. */
export interface Resource {
  readonly uri: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/** A parameterised resource listed by `resources/templates/list` (RFC 6570 `uriTemplate`). */
export interface ResourceTemplate {
  readonly uriTemplate: string;
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly mimeType?: string;
}

/** One item of a `resources/read` result: text or a base64 `blob`. */
export interface ResourceContent {
  readonly uri: string;
  readonly mimeType?: string;
  readonly text?: string;
  readonly blob?: string;
}

/** An argument a prompt accepts; `required` ones must be non-empty strings. */
export interface PromptArgument {
  readonly name: string;
  readonly description?: string;
  readonly required?: boolean;
}

/** A prompt a server registers, rendered by `prompts/get`. */
export interface Prompt {
  readonly name: string;
  readonly title?: string;
  readonly description?: string;
  readonly arguments?: readonly PromptArgument[];
}

/** One message of a rendered prompt. */
export interface PromptMessage {
  readonly role: "user" | "assistant";
  readonly text: string;
}

/** A JSON-RPC 2.0 request; without `id` it is a notification. */
export interface JsonRpcRequest {
  readonly jsonrpc: "2.0";
  readonly id?: string | number | null;
  readonly method: string;
  readonly params?: Record<string, unknown>;
}

/** The `error` member of a JSON-RPC response. */
export interface JsonRpcErrorBody {
  readonly code: number;
  readonly message: string;
  readonly data?: unknown;
}

/** A JSON-RPC 2.0 response: exactly one of `result` and `error` is set. */
export interface JsonRpcResponse {
  readonly jsonrpc: "2.0";
  readonly id: string | number | null;
  readonly result?: Record<string, unknown>;
  readonly error?: JsonRpcErrorBody;
}

/** @returns whether `value` is a plain object (not null, not an array). */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Builds a successful JSON-RPC response.
 * @param id - the request id
 * @param result - the result object
 * @returns the response envelope
 */
export function rpcResult(
  id: string | number | null,
  result: Record<string, unknown>,
): JsonRpcResponse {
  return { jsonrpc: "2.0", id, result };
}

/**
 * Builds a JSON-RPC error response.
 * @param id - the request id, or null when it could not be read
 * @param code - the error code
 * @param message - a short description
 * @param data - optional `error.data`
 * @returns the response envelope
 */
export function rpcError(
  id: string | number | null,
  code: number,
  message: string,
  data?: unknown,
): JsonRpcResponse {
  const error = data !== undefined ? { code, message, data } : { code, message };
  return { jsonrpc: "2.0", id, error };
}

function setIfDefined(
  target: Record<string, unknown>,
  key: string,
  primary: unknown,
  fallback?: unknown,
): void {
  const chosen = primary !== undefined ? primary : fallback;
  if (chosen !== undefined) {
    target[key] = chosen;
  }
}

function buildToolAnnotationsWire(tool: Tool): Record<string, unknown> {
  const src = tool.annotations;
  const out: Record<string, unknown> = {
    readOnlyHint: (src?.readOnlyHint ?? tool.readOnlyHint) === true,
  };
  setIfDefined(out, "title", src?.title, tool.title);
  setIfDefined(out, "destructiveHint", src?.destructiveHint, tool.destructiveHint);
  setIfDefined(out, "idempotentHint", src?.idempotentHint, tool.idempotentHint);
  setIfDefined(out, "openWorldHint", src?.openWorldHint, tool.openWorldHint);
  return out;
}

/**
 * Serialises a tool for `tools/list` and `server/discover`, with a default object `inputSchema`
 * and its annotations (top-level hints folded in).
 * @returns the wire object
 */
export function toolToWire(tool: Tool): Record<string, unknown> {
  return {
    name: tool.name,
    ...(tool.title ? { title: tool.title } : {}),
    description: tool.description ?? "",
    inputSchema: tool.inputSchema ?? { type: "object", properties: {} },
    ...(tool.outputSchema ? { outputSchema: tool.outputSchema } : {}),
    annotations: buildToolAnnotationsWire(tool),
  };
}

/**
 * Reads a tool from a `tools/list` entry.
 * @param raw - the wire entry
 * @returns the tool, read-only when either `annotations.readOnlyHint` or `readOnlyHint` is true
 * @throws Error when the entry has no non-empty name
 */
export function toolFromWire(raw: Record<string, unknown>): Tool {
  const name = raw.name;
  if (typeof name !== "string" || name.trim() === "") {
    throw new Error("Wire tool entry is missing a non-empty name");
  }
  const annotations = raw.annotations;
  const readOnly =
    (isRecord(annotations) && annotations.readOnlyHint === true) || raw.readOnlyHint === true;
  return {
    name,
    description: typeof raw.description === "string" ? raw.description : "",
    readOnlyHint: readOnly,
    inputSchema: isRecord(raw.inputSchema) ? raw.inputSchema : undefined,
    outputSchema: isRecord(raw.outputSchema) ? raw.outputSchema : undefined,
    title: typeof raw.title === "string" ? raw.title : undefined,
  };
}

/**
 * Serialises a resource for `resources/list`; `mimeType` defaults to `text/plain`.
 * @returns the wire object
 */
export function resourceToWire(resource: Resource): Record<string, unknown> {
  return {
    uri: resource.uri,
    name: resource.name,
    ...(resource.title ? { title: resource.title } : {}),
    ...(resource.description ? { description: resource.description } : {}),
    mimeType: resource.mimeType ?? "text/plain",
  };
}

/**
 * Serialises a resource template for `resources/templates/list`.
 * @returns the wire object
 */
export function templateToWire(tpl: ResourceTemplate): Record<string, unknown> {
  return {
    uriTemplate: tpl.uriTemplate,
    name: tpl.name,
    ...(tpl.title ? { title: tpl.title } : {}),
    ...(tpl.description ? { description: tpl.description } : {}),
    ...(tpl.mimeType ? { mimeType: tpl.mimeType } : {}),
  };
}

/**
 * Serialises a prompt for `prompts/list`.
 * @returns the wire object
 */
export function promptToWire(prompt: Prompt): Record<string, unknown> {
  return {
    name: prompt.name,
    ...(prompt.title ? { title: prompt.title } : {}),
    ...(prompt.description ? { description: prompt.description } : {}),
    ...(prompt.arguments && prompt.arguments.length > 0
      ? {
          arguments: prompt.arguments.map((arg) => ({
            name: arg.name,
            required: arg.required === true,
            ...(arg.description ? { description: arg.description } : {}),
          })),
        }
      : {}),
  };
}

/**
 * Turns what a tool handler returned into a `tools/call` result. A string becomes one text
 * item; a {@link ToolCallOutput} is passed through; another object becomes `structuredContent`
 * (with a JSON text copy) when the tool declares an `outputSchema`, and is returned as-is
 * otherwise.
 * @param tool - the tool that ran
 * @param out - the handler's return value
 * @returns the result object
 */
export function formatToolOutput(
  tool: Tool,
  out: ToolCallOutput | Record<string, unknown> | string,
): Record<string, unknown> {
  if (typeof out === "string") {
    return { content: [{ type: "text", text: out }] };
  }
  if ("content" in out && Array.isArray(out.content)) {
    const typed = out as ToolCallOutput;
    return {
      content: typed.content,
      ...(typed.structuredContent !== undefined
        ? { structuredContent: typed.structuredContent }
        : {}),
      ...(typed.isError !== undefined ? { isError: typed.isError } : {}),
    };
  }
  if (tool.outputSchema !== undefined) {
    return {
      content: [{ type: "text", text: JSON.stringify(out) }],
      structuredContent: out,
    };
  }
  return out as Record<string, unknown>;
}

/**
 * Turns what a resource handler returned into a `resources/read` result.
 * @param uri - the resource URI
 * @param mimeType - the MIME type used for a string result
 * @param out - a string, one {@link ResourceContent} or several
 * @returns the result object
 */
export function formatResourceOutput(
  uri: string,
  mimeType: string,
  out: ResourceContent | readonly ResourceContent[] | string,
): Record<string, unknown> {
  if (typeof out === "string") {
    return { contents: [{ uri, mimeType, text: out }] };
  }
  return { contents: Array.isArray(out) ? out : [out] };
}

/**
 * Turns what a prompt handler returned into a `prompts/get` result. A string becomes one user
 * message; messages are wrapped as text content; another object is returned as-is.
 * @param description - the prompt's description, if any
 * @param out - the handler's return value
 * @returns the result object
 */
export function formatPromptOutput(
  description: string | undefined,
  out: readonly PromptMessage[] | Record<string, unknown> | string,
): Record<string, unknown> {
  if (typeof out === "string") {
    return {
      ...(description ? { description } : {}),
      messages: [{ role: "user", content: { type: "text", text: out } }],
    };
  }
  if (Array.isArray(out)) {
    return {
      ...(description ? { description } : {}),
      messages: out.map((m) => ({ role: m.role, content: { type: "text", text: m.text } })),
    };
  }
  return out as Record<string, unknown>;
}
