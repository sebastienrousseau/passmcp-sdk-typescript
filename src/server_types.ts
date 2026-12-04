// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// The types an McpServer is configured and called with: handler shapes,
// constructor options and the per-request transport hint.

import type { EraHint } from "./conformance.ts";
import type { OriginGuard } from "./origin.ts";
import type { CacheHints } from "./schema.ts";
import type {
  JsonRpcError,
  McpRevision,
  PromptMessage,
  ResourceContent,
  ToolCallOutput,
} from "./types.ts";

/**
 * Runs a tool. It receives the arguments, already checked against the tool's `inputSchema`, and
 * returns a string (one text item), a {@link ToolCallOutput}, or an object (`structuredContent`
 * when the tool has an `outputSchema`). A thrown {@link JsonRpcError} becomes the error
 * response.
 */
export type ToolHandler = (
  args: Record<string, unknown>,
) =>
  | Promise<ToolCallOutput | Record<string, unknown> | string>
  | ToolCallOutput
  | Record<string, unknown>
  | string;

/**
 * Reads a resource. It receives the URI and returns its text, or one or more {@link
 * ResourceContent} items.
 */
export type ResourceHandler = (
  uri: string,
) =>
  | Promise<ResourceContent | readonly ResourceContent[] | string>
  | ResourceContent
  | readonly ResourceContent[]
  | string;

/**
 * Renders a prompt. It receives the string arguments (required ones checked) and returns a
 * string (one user message), {@link PromptMessage} items, or a full `prompts/get` result.
 */
export type PromptHandler = (
  args: Record<string, string>,
) =>
  | Promise<readonly PromptMessage[] | Record<string, unknown> | string>
  | readonly PromptMessage[]
  | Record<string, unknown>
  | string;

/**
 * Options for {@link McpServer}: its `name` and `version`; the `revision` it speaks (default
 * 2026-07-28) and the `supportedVersions` it declares (default: every revision this SDK
 * implements, which makes it dual-era); SEP-2549 `cacheHints` (default 0 ms, private); an
 * `originGuard` for HTTP; and `instructions` returned by `initialize`.
 */
export interface McpServerOptions {
  readonly name: string;
  readonly version: string;
  readonly revision?: McpRevision;
  readonly cacheHints?: CacheHints;
  readonly originGuard?: OriginGuard;
  readonly instructions?: string;
  readonly supportedVersions?: readonly McpRevision[];
}

/**
 * What the transport knows about the conversation (see {@link EraHint}). Without options the
 * server assumes a single connection (stdio) and remembers whether it opened with `initialize`.
 */
export interface HandleRequestOptions extends EraHint {}
