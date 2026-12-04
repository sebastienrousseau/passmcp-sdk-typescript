// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { NoSuchCheckError, type Statement } from "./attestation.ts";
import { HttpClientTransport, type HttpTransportOptions } from "./http_client.ts";
import type { McpServer } from "./server.ts";
import { type StdioSpawnOptions, StdioTransport } from "./stdio.ts";
import {
  isRecord,
  JsonRpcError,
  type JsonRpcRequest,
  type JsonRpcResponse,
  META_CLIENT_CAPABILITIES,
  META_CLIENT_INFO,
  META_PROTOCOL_VERSION,
  METHOD_NOT_FOUND,
  REVISION_2026_07_28,
  type Tool,
  UNSUPPORTED_PROTOCOL_VERSION,
  toolFromWire,
} from "./types.ts";

/**
 * Sends one JSON-RPC message and returns the response, or null for a notification. Any function
 * of this shape can carry an {@link McpClient}.
 */
export type TransportCallable = (
  request: JsonRpcRequest,
) => Promise<JsonRpcResponse | null> | JsonRpcResponse | null;

const CLIENT_INFO = { name: "@passmcp/sdk", version: "0.0.11" };

// withRequestMeta adds the per-request metadata 2026-07-28 requires on every
// request. initialize is the handshake-era opener and keeps its own shape,
// and so does every request after it: a dual-era server answers stateless
// _meta statelessly, and refuses it when it disagrees with the negotiated
// MCP-Protocol-Version header.
function withRequestMeta(
  method: string,
  params: Record<string, unknown> | undefined,
  legacy: boolean,
): Record<string, unknown> | undefined {
  if (method === "initialize" || legacy) {
    return params;
  }
  const base = params ?? {};
  const meta = isRecord(base._meta) ? base._meta : {};
  return {
    ...base,
    _meta: {
      [META_PROTOCOL_VERSION]: REVISION_2026_07_28,
      [META_CLIENT_INFO]: CLIENT_INFO,
      [META_CLIENT_CAPABILITIES]: {},
      ...meta,
    },
  };
}

/**
 * Thrown by a {@link Policy} when a call would break it: a target the attestation does not
 * cover, a failing or low-scoring attestation, a required check that did not pass, or a tool
 * that is not read-only.
 */
export class PolicyViolationError extends Error {
  /** @param message - which rule the call breaks */
  constructor(message: string) {
    super(message);
    this.name = "PolicyViolationError";
  }
}

/** Options for a {@link Policy}. See its properties for the defaults. */
export interface PolicyOptions {
  readonly allowMutations?: boolean;
  readonly statement?: Statement;
  readonly requireZeroFailures?: boolean;
  readonly minScore?: number;
  readonly requiredChecks?: readonly string[];
}

/**
 * What an {@link McpClient} is allowed to do. By default it runs only tools marked
 * `readOnlyHint: true`. With a passmcp `statement` it also refuses a target the statement does
 * not cover, a statement with failures (unless `requireZeroFailures` is false), a score below
 * `minScore`, and any `requiredChecks` that did not pass.
 */
export class Policy {
  /** Whether tools without `readOnlyHint: true` may run. Default false. */
  readonly allowMutations: boolean;
  /** The passmcp attestation the target must satisfy, if any. */
  readonly statement?: Statement;
  /** Whether a statement with any failing verdict is refused. Default true. */
  readonly requireZeroFailures: boolean;
  /** The lowest acceptable score total, if any. */
  readonly minScore?: number;
  /** Check ids whose verdict must be `pass`. */
  readonly requiredChecks: readonly string[];

  /** @param options - the policy; omitted fields take the defaults above */
  constructor(options?: PolicyOptions) {
    this.allowMutations = options?.allowMutations ?? false;
    this.statement = options?.statement;
    this.requireZeroFailures = options?.requireZeroFailures ?? true;
    this.minScore = options?.minScore;
    this.requiredChecks = options?.requiredChecks ? [...options.requiredChecks] : [];
  }

  private checkRequiredVerdicts(stmt: Statement): void {
    for (const checkId of this.requiredChecks) {
      let status: string;
      try {
        status = stmt.verdictFor(checkId).status;
      } catch (err) {
        if (err instanceof NoSuchCheckError) {
          throw new PolicyViolationError(err.message);
        }
        throw err;
      }
      if (status !== "pass") {
        throw new PolicyViolationError(
          `Required check "${checkId}" has status "${status}", want "pass"`,
        );
      }
    }
  }

  /**
   * Checks a target against the statement, when one is set. The client calls it before every
   * request.
   * @param transport - `http` or `stdio`
   * @param endpoint - the URL or command
   * @throws {@link PolicyViolationError} when the target breaks the policy
   */
  checkTarget(transport: string, endpoint: string): void {
    const stmt = this.statement;
    if (!stmt) {
      return;
    }
    if (!stmt.covers(transport, endpoint)) {
      throw new PolicyViolationError(
        `Attestation statement does not cover target ${transport}:${endpoint}`,
      );
    }
    if (this.requireZeroFailures && stmt.predicate.counts.fail > 0) {
      throw new PolicyViolationError(
        `Attestation statement records ${stmt.predicate.counts.fail} failure(s)`,
      );
    }
    if (this.minScore !== undefined) {
      const total = stmt.scoreTotal;
      if (total === undefined || total < this.minScore) {
        throw new PolicyViolationError(
          `Attestation score ${String(total)} is below minimum ${this.minScore}`,
        );
      }
    }
    this.checkRequiredVerdicts(stmt);
  }

  /**
   * Checks a tool may run: it must be read-only unless `allowMutations` is set.
   * @throws {@link PolicyViolationError} otherwise
   */
  checkTool(tool: Tool): void {
    const readOnly = tool.annotations?.readOnlyHint ?? tool.readOnlyHint;
    if (!this.allowMutations && readOnly !== true) {
      throw new PolicyViolationError(
        `Refusing to execute tool "${tool.name}": readOnlyHint is not true and Policy.allowMutations is false`,
      );
    }
  }
}

/**
 * Builds a Streamable HTTP transport function for {@link McpClient}.
 * @param endpoint - the MCP endpoint URL
 * @param options - {@link HttpTransportOptions}, or a plain map of extra headers
 * @returns the transport function
 */
export function httpTransport(
  endpoint: string,
  options?: HttpTransportOptions | Readonly<Record<string, string>>,
): TransportCallable {
  if (
    options &&
    !("bearerToken" in options) &&
    !("fetchFn" in options) &&
    !("protocolVersion" in options) &&
    !("headers" in options)
  ) {
    return new HttpClientTransport(endpoint, {
      headers: options as Readonly<Record<string, string>>,
    }).send;
  }
  return new HttpClientTransport(endpoint, options as HttpTransportOptions | undefined).send;
}

/**
 * Options for {@link McpClient}: the endpoint and transport kind the policy checks targets
 * against (default `stdio://local` and `stdio`), and the {@link Policy} (default read-only).
 */
export interface McpClientOptions {
  readonly endpoint?: string;
  readonly transportKind?: string;
  readonly policy?: Policy;
}

/** A transport with a `send` function and an optional `close`. */
export interface TransportObject {
  readonly send: TransportCallable;
  close?: () => Promise<void>;
}

/**
 * How {@link McpClient.fromStdio} starts a server process: the command, its arguments and the
 * policy.
 */
export interface StdioClientSpawnInit extends StdioSpawnOptions {
  readonly command: string;
  readonly args?: readonly string[];
  readonly policy?: Policy;
}

/**
 * An MCP client. It speaks 2026-07-28 first (every request carries the per-request `_meta`) and
 * falls back to the `initialize` handshake when the server does not. Every call is checked
 * against its {@link Policy}.
 */
export class McpClient {
  /** The endpoint the policy checks targets against. */
  readonly endpoint: string;
  /** `http` or `stdio`, as the policy checks it. */
  readonly transportKind: string;
  /** The policy every call is checked against. */
  readonly policy: Policy;
  private readonly send: TransportCallable;
  private readonly closeFn?: () => Promise<void>;
  private nextId = 0;
  private toolsCache: Map<string, Tool> | null = null;
  private legacy = false;

  /**
   * @param transport - a transport function or object
   * @param options - endpoint, transport kind and policy
   */
  constructor(transport: TransportCallable | TransportObject, options?: McpClientOptions) {
    if (typeof transport === "function") {
      this.send = transport;
    } else {
      this.send = transport.send;
      this.closeFn = transport.close ? () => transport.close!() : undefined;
    }
    this.endpoint = options?.endpoint ?? "stdio://local";
    this.transportKind = options?.transportKind ?? "stdio";
    this.policy = options?.policy ?? new Policy();
  }

  /**
   * Connects to a server in the same process, for tests and embedding.
   * @param server - the server
   * @param options - endpoint (default `https://mcp.example.com/mcp`), kind (default `http`)
   * and policy
   * @returns the client
   */
  static fromServer(server: McpServer, options?: McpClientOptions): McpClient {
    return new McpClient((req) => server.handleRequest(req), {
      endpoint: options?.endpoint ?? "https://mcp.example.com/mcp",
      transportKind: options?.transportKind ?? "http",
      policy: options?.policy,
    });
  }

  /**
   * Connects over Streamable HTTP.
   * @param endpoint - the MCP endpoint URL
   * @param options - {@link HttpTransportOptions} and the policy
   * @returns the client
   */
  static fromHttp(
    endpoint: string,
    options?: HttpTransportOptions & { readonly policy?: Policy },
  ): McpClient {
    const tr = new HttpClientTransport(endpoint, options);
    return new McpClient(tr, {
      endpoint,
      transportKind: "http",
      policy: options?.policy,
    });
  }

  /**
   * Starts a server process and connects over its stdin and stdout.
   * @param commandOrInit - the command, or a {@link StdioClientSpawnInit}
   * @param args - the command's arguments when a command string is given
   * @param options - spawn options and the policy
   * @returns the client
   */
  static fromStdio(
    commandOrInit: string | StdioClientSpawnInit,
    args: readonly string[] = [],
    options?: StdioSpawnOptions & { readonly policy?: Policy },
  ): McpClient {
    const cmd = typeof commandOrInit === "string" ? commandOrInit : commandOrInit.command;
    const cmdArgs = typeof commandOrInit === "string" ? args : (commandOrInit.args ?? []);
    const opts = typeof commandOrInit === "string" ? options : commandOrInit;
    const transport = StdioTransport.spawn(cmd, cmdArgs, opts);
    return new McpClient(transport, {
      endpoint: [cmd, ...cmdArgs].join(" "),
      transportKind: "stdio",
      policy: opts?.policy,
    });
  }

  /** Closes the transport, ending a spawned server process. */
  async close(): Promise<void> {
    if (this.closeFn) {
      await this.closeFn();
    }
  }

  private async call(
    method: string,
    params?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.policy.checkTarget(this.transportKind, this.endpoint);
    this.nextId += 1;
    const wireParams = withRequestMeta(method, params, this.legacy);
    const req: JsonRpcRequest = {
      jsonrpc: "2.0",
      id: this.nextId,
      method,
      ...(wireParams !== undefined ? { params: wireParams } : {}),
    };
    const response = await this.send(req);
    if (!response) {
      throw new JsonRpcError(-32603, `Missing JSON-RPC response for ${method}`);
    }
    if (response.error) {
      throw new JsonRpcError(response.error.code, response.error.message, response.error.data);
    }
    if (!isRecord(response.result)) {
      throw new JsonRpcError(-32603, `Malformed JSON-RPC result for ${method}`);
    }
    return response.result;
  }

  /**
   * Opens the conversation. Calls `server/discover` and caches the tools it lists; when the
   * server answers -32601 or -32022 it falls back to {@link McpClient.initialize}.
   * @returns the discover result, or the initialize result after a fallback
   * @throws {@link JsonRpcError} for any other error
   */
  async discover(): Promise<Record<string, unknown>> {
    try {
      const res = await this.call("server/discover", {});
      if (Array.isArray(res.tools)) {
        const map = new Map<string, Tool>();
        for (const item of res.tools) {
          if (isRecord(item)) {
            const parsed = toolFromWire(item);
            map.set(parsed.name, parsed);
          }
        }
        this.toolsCache = map;
      }
      return res;
    } catch (err) {
      // A handshake-era server answers server/discover with -32601, or
      // with -32022 when it does not implement 2026-07-28.
      const fallback =
        err instanceof JsonRpcError &&
        (err.code === METHOD_NOT_FOUND || err.code === UNSUPPORTED_PROTOCOL_VERSION);
      if (!fallback) {
        throw err;
      }
    }
    return this.initialize();
  }

  /**
   * Runs the handshake-era `initialize` and `notifications/initialized`. Later requests carry
   * no stateless `_meta`.
   * @param protocolVersion - the revision to ask for
   * @returns the initialize result
   */
  async initialize(protocolVersion = "2025-11-25"): Promise<Record<string, unknown>> {
    const initRes = await this.call("initialize", {
      protocolVersion,
      capabilities: {},
      clientInfo: CLIENT_INFO,
    });
    this.legacy = true;
    await this.send({ jsonrpc: "2.0", method: "notifications/initialized" });
    return initRes;
  }

  /**
   * Sends `ping`, which only handshake-era servers answer.
   * @returns the empty result
   */
  async ping(): Promise<Record<string, unknown>> {
    return this.call("ping");
  }

  /**
   * Lists the server's tools and caches them for {@link McpClient.callTool}.
   * @returns the tools
   */
  async listTools(): Promise<Tool[]> {
    const res = await this.call("tools/list", {});
    if (!Array.isArray(res.tools)) {
      throw new JsonRpcError(-32603, "Invalid tools/list response");
    }
    const tools: Tool[] = [];
    const map = new Map<string, Tool>();
    for (const item of res.tools) {
      if (isRecord(item)) {
        const parsed = toolFromWire(item);
        tools.push(parsed);
        map.set(parsed.name, parsed);
      }
    }
    this.toolsCache = map;
    return tools;
  }

  /**
   * Calls a tool after checking it against the policy (read-only unless mutations are allowed).
   * @param name - the tool name
   * @param args - its arguments
   * @returns the `tools/call` result
   * @throws {@link PolicyViolationError} when the policy refuses the tool
   * @throws {@link JsonRpcError} when the tool is unknown or the server answers with an error
   */
  async callTool(
    name: string,
    args?: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    this.policy.checkTarget(this.transportKind, this.endpoint);
    if (this.toolsCache === null) {
      await this.listTools();
    }
    const tool = this.toolsCache?.get(name);
    if (!tool) {
      throw new JsonRpcError(-32602, `Unknown tool: ${name}`, { name });
    }
    this.policy.checkTool(tool);
    return this.call("tools/call", { name, arguments: args ?? {} });
  }

  /**
   * @param uri - the resource URI
   * @returns the `resources/read` result
   */
  async readResource(uri: string): Promise<Record<string, unknown>> {
    return this.call("resources/read", { uri });
  }

  /**
   * @param name - the prompt name
   * @param args - its string arguments
   * @returns the `prompts/get` result
   */
  async getPrompt(
    name: string,
    args?: Record<string, string>,
  ): Promise<Record<string, unknown>> {
    return this.call("prompts/get", {
      name,
      ...(args !== undefined ? { arguments: args } : {}),
    });
  }
}
