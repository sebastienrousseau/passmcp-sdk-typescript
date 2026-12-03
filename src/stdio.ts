// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { type ChildProcess, spawn } from "node:child_process";
import { createInterface, type Interface as ReadlineInterface } from "node:readline";
import { PassThrough, type Readable, type Writable } from "node:stream";
import type { McpServer } from "./server.ts";
import {
  INTERNAL_ERROR,
  isRecord,
  JsonRpcError,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "./types.ts";

/**
 * Serves an MCP server over newline-delimited JSON-RPC (the stdio transport): one message per
 * line in, one response per line out, notifications unanswered, blank lines skipped. Resolves
 * when the input ends.
 * @param server - the server
 * @param input - where requests arrive; default `process.stdin`
 * @param output - where responses go; default `process.stdout`
 */
export async function serveStdio(
  server: McpServer,
  input: Readable = process.stdin,
  output: Writable = process.stdout,
): Promise<void> {
  const rl = createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    const stripped = line.trim();
    if (stripped === "") {
      continue;
    }
    const response = await server.handleJson(stripped);
    if (response === null) {
      continue;
    }
    const singleLine = response.replace(/[\r\n]+/g, "");
    await new Promise<void>((resolveWrite, rejectWrite) => {
      output.write(`${singleLine}\n`, "utf8", (err) => {
        if (err) {
          rejectWrite(err);
        } else {
          resolveWrite();
        }
      });
    });
  }
}

/**
 * How {@link StdioTransport.spawn} starts the server process: its environment and working
 * directory.
 */
export interface StdioSpawnOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly cwd?: string;
}

/**
 * The client side of the stdio transport: writes one request per line and reads the response
 * line for each request with an id. Requests are answered in order; send them one at a time.
 */
export class StdioTransport {
  private readonly writer: Writable;
  private readonly rl: ReadlineInterface;
  private readonly lineQueue: string[] = [];
  private readonly waiters: Array<{
    resolve: (line: string) => void;
    reject: (err: Error) => void;
  }> = [];
  private readonly child?: ChildProcess;
  private readonly serverTask?: Promise<void>;
  private closed = false;

  /**
   * @param writer - the stream requests are written to
   * @param reader - the stream responses are read from
   * @param options - a spawned child or an in-process server task to wait for on close
   */
  constructor(
    writer: Writable,
    reader: Readable,
    options?: { child?: ChildProcess; serverTask?: Promise<void> },
  ) {
    this.writer = writer;
    this.child = options?.child;
    this.serverTask = options?.serverTask;
    this.rl = createInterface({ input: reader, crlfDelay: Infinity });
    this.rl.on("line", (line) => {
      const waiter = this.waiters.shift();
      if (waiter) {
        waiter.resolve(line);
      } else {
        this.lineQueue.push(line);
      }
    });
    this.rl.on("close", () => {
      this.closed = true;
      while (this.waiters.length > 0) {
        this.waiters.shift()?.reject(new JsonRpcError(INTERNAL_ERROR, "Unexpected EOF on stdio"));
      }
    });
  }

  /**
   * @param writer - the stream requests are written to
   * @param reader - the stream responses are read from
   * @returns a transport over the two streams
   */
  static fromStreams(writer: Writable, reader: Readable): StdioTransport {
    return new StdioTransport(writer, reader);
  }

  /**
   * Runs `server` in this process over in-memory pipes, for tests.
   * @returns the transport
   */
  static fromInMemoryServer(server: McpServer): StdioTransport {
    const clientToServer = new PassThrough();
    const serverToClient = new PassThrough();
    const task = serveStdio(server, clientToServer, serverToClient).finally(() => {
      serverToClient.end();
    });
    return new StdioTransport(clientToServer, serverToClient, { serverTask: task });
  }

  /**
   * Starts a server process and talks to it over its stdin and stdout.
   * @param command - the executable
   * @param args - its arguments
   * @param options - environment and working directory
   * @returns the transport
   * @throws Error when the command is empty or the pipes cannot be opened
   */
  static spawn(
    command: string,
    args: readonly string[] = [],
    options?: StdioSpawnOptions,
  ): StdioTransport {
    if (command.trim() === "") {
      throw new Error("StdioTransport.spawn requires a non-empty command");
    }
    const child = spawn(command, [...args], {
      stdio: ["pipe", "pipe", "pipe"],
      env: options?.env,
      cwd: options?.cwd,
    });
    if (!child.stdin || !child.stdout) {
      throw new Error("Failed to open stdio pipes on child process");
    }
    return new StdioTransport(child.stdin, child.stdout, { child });
  }

  private readNextLine(): Promise<string> {
    const queued = this.lineQueue.shift();
    if (queued !== undefined) {
      return Promise.resolve(queued);
    }
    if (this.closed) {
      return Promise.reject(new JsonRpcError(INTERNAL_ERROR, "StdioTransport is closed"));
    }
    return new Promise<string>((resolveLine, rejectLine) => {
      this.waiters.push({ resolve: resolveLine, reject: rejectLine });
    });
  }

  /**
   * Sends one message.
   * @param request - the JSON-RPC request or notification
   * @returns the response, or null for a notification
   * @throws {@link JsonRpcError} -32603 when the transport is closed, the stream ends, or a
   * line is not a JSON object
   */
  readonly send = async (request: JsonRpcRequest): Promise<JsonRpcResponse | null> => {
    if (this.closed) {
      throw new JsonRpcError(INTERNAL_ERROR, "StdioTransport is closed");
    }
    const frame = `${JSON.stringify(request)}\n`;
    await new Promise<void>((resolveWrite, rejectWrite) => {
      this.writer.write(frame, "utf8", (err) => {
        if (err) {
          rejectWrite(err);
        } else {
          resolveWrite();
        }
      });
    });
    if (!Object.hasOwn(request, "id")) {
      return null;
    }
    const line = await this.readNextLine();
    let decoded: unknown;
    try {
      decoded = JSON.parse(line);
    } catch (err) {
      throw new JsonRpcError(INTERNAL_ERROR, `Invalid JSON frame from stdio: ${String(err)}`);
    }
    if (!isRecord(decoded)) {
      throw new JsonRpcError(INTERNAL_ERROR, "Non-object JSON-RPC frame from stdio");
    }
    return decoded as unknown as JsonRpcResponse;
  };

  /**
   * Ends the request stream and waits for an in-process server to finish, or for a spawned
   * process to exit (sending SIGTERM after 1.5 s).
   */
  async close(): Promise<void> {
    this.closed = true;
    this.writer.end();
    this.rl.close();
    if (this.serverTask) {
      await this.serverTask;
    }
    if (this.child && this.child.exitCode === null) {
      await new Promise<void>((resolveExit) => {
        const timer = setTimeout(() => {
          this.child?.kill("SIGTERM");
        }, 1500);
        this.child?.once("exit", () => {
          clearTimeout(timer);
          resolveExit();
        });
      });
    }
  }
}
