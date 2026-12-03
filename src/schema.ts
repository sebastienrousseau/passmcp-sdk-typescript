// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { INVALID_PARAMS, isRecord, JsonRpcError, type Prompt } from "./types.ts";

/** Who may cache a result (SEP-2549): any cache, or only the requesting client. */
export type CacheScope = "public" | "private";

/**
 * Ways to build {@link CacheHints}: `ttlMs` or `ttl` (seconds), `scope` or `cacheScope`;
 * `cacheable: false` forces a TTL of 0.
 */
export interface CacheHintsInit {
  readonly cacheable?: boolean;
  readonly ttl?: number;
  readonly ttlMs?: number;
  readonly scope?: CacheScope;
  readonly cacheScope?: CacheScope;
}

function requireNonNegativeInt(value: number, label: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new RangeError(`${label} must be an integer >= 0`);
  }
  return value;
}

function resolveTtlMs(init: CacheHintsInit): number {
  if (init.ttlMs !== undefined) {
    const ms = requireNonNegativeInt(init.ttlMs, "CacheHints.ttlMs");
    return init.cacheable === false ? 0 : ms;
  }
  if (init.ttl !== undefined) {
    const secs = requireNonNegativeInt(init.ttl, "CacheHints.ttl");
    return init.cacheable === false ? 0 : secs * 1000;
  }
  if (init.cacheable === false) {
    return 0;
  }
  throw new RangeError("CacheHints requires ttlMs, ttl, or cacheable: false");
}

/**
 * SEP-2549 cache hints a 2026-07-28 server states on list results, `server/discover` and
 * `resources/read`: how long the result stays fresh and who may cache it.
 */
export class CacheHints {
  /** Freshness in milliseconds; 0 means do not cache. */
  readonly ttlMs: number;
  /** Who may cache the result. */
  readonly cacheScope: CacheScope;

  /**
   * @param ttlMsOrInit - a TTL in milliseconds, or a {@link CacheHintsInit}
   * @param cacheScope - the scope when a number is given; default `private`
   * @throws RangeError for a negative or fractional TTL, an unknown scope, or an init with no
   * TTL and without `cacheable: false`
   */
  constructor(ttlMsOrInit: number | CacheHintsInit, cacheScope: CacheScope = "private") {
    if (typeof ttlMsOrInit === "number") {
      if (!Number.isInteger(ttlMsOrInit) || ttlMsOrInit < 0) {
        throw new RangeError("CacheHints.ttlMs must be an integer >= 0");
      }
      if (cacheScope !== "public" && cacheScope !== "private") {
        throw new RangeError("CacheHints.cacheScope must be 'public' or 'private'");
      }
      this.ttlMs = ttlMsOrInit;
      this.cacheScope = cacheScope;
      return;
    }
    const resolvedScope = ttlMsOrInit.scope ?? ttlMsOrInit.cacheScope ?? "private";
    if (resolvedScope !== "public" && resolvedScope !== "private") {
      throw new RangeError("CacheHints.cacheScope must be 'public' or 'private'");
    }
    this.ttlMs = resolveTtlMs(ttlMsOrInit);
    this.cacheScope = resolvedScope;
  }

  /** @returns whether the TTL is above 0. */
  get cacheable(): boolean {
    return this.ttlMs > 0;
  }

  /** @returns the TTL in whole seconds. */
  get ttl(): number {
    return Math.floor(this.ttlMs / 1000);
  }

  /** @returns the cache scope (alias of `cacheScope`). */
  get scope(): CacheScope {
    return this.cacheScope;
  }

  /** @returns `{ ttlMs, cacheScope }` for a result's `_meta`. */
  toMeta(): Record<string, unknown> {
    return { ttlMs: this.ttlMs, cacheScope: this.cacheScope };
  }

  /**
   * Adds the hints to a result, both at top level and in `_meta`, keeping existing `_meta`
   * keys.
   * @param payload - the result
   * @returns a new result with the hints
   */
  applyToList(payload: Record<string, unknown>): Record<string, unknown> {
    const meta = isRecord(payload._meta) ? payload._meta : {};
    return {
      ...payload,
      ttlMs: this.ttlMs,
      cacheScope: this.cacheScope,
      _meta: { ...meta, ...this.toMeta() },
    };
  }
}

function matchesJsonType(expected: string, value: unknown): boolean {
  switch (expected) {
    case "string":
      return typeof value === "string";
    case "boolean":
      return typeof value === "boolean";
    case "integer":
      return typeof value === "number" && Number.isInteger(value);
    case "number":
      return typeof value === "number" && Number.isFinite(value);
    case "object":
      return isRecord(value);
    case "array":
      return Array.isArray(value);
    case "null":
      return value === null;
    default:
      return true;
  }
}

function validatePropertyValue(
  key: string,
  propSchema: Record<string, unknown>,
  value: unknown,
): void {
  const expected = propSchema.type;
  if (typeof expected === "string" && !matchesJsonType(expected, value)) {
    throw new JsonRpcError(INVALID_PARAMS, `Invalid argument "${key}": expected ${expected}`, {
      argument: key,
      expected,
    });
  }
  if (
    Array.isArray(expected) &&
    !expected.some((t) => typeof t === "string" && matchesJsonType(t, value))
  ) {
    throw new JsonRpcError(INVALID_PARAMS, `Invalid argument "${key}": wrong type`, {
      argument: key,
    });
  }
  if (Array.isArray(propSchema.enum) && !propSchema.enum.includes(value)) {
    throw new JsonRpcError(INVALID_PARAMS, `Invalid argument "${key}": value not in enum`, {
      argument: key,
    });
  }
}

function checkRequiredKeys(required: unknown, args: Record<string, unknown>): void {
  if (!Array.isArray(required)) {
    return;
  }
  for (const reqKey of required) {
    if (typeof reqKey === "string" && !Object.hasOwn(args, reqKey)) {
      throw new JsonRpcError(INVALID_PARAMS, `Missing required argument: ${reqKey}`, {
        argument: reqKey,
      });
    }
  }
}

/**
 * Validates tool arguments against an object `inputSchema`: `required` keys,
 * `additionalProperties: false`, and each property's `type` (or list of types) and `enum`.
 * Other JSON Schema keywords are not checked.
 * @param schema - the tool's input schema; undefined accepts anything
 * @param args - the arguments
 * @throws {@link JsonRpcError} -32602 naming the offending argument
 */
export function validateObjectSchema(
  schema: Record<string, unknown> | undefined,
  args: Record<string, unknown>,
): void {
  if (!schema) {
    return;
  }
  if (!isRecord(args)) {
    throw new JsonRpcError(INVALID_PARAMS, "Invalid params: arguments must be an object");
  }
  checkRequiredKeys(schema.required, args);
  const props = isRecord(schema.properties) ? schema.properties : {};
  if (schema.additionalProperties === false) {
    for (const key of Object.keys(args)) {
      if (!Object.hasOwn(props, key)) {
        throw new JsonRpcError(INVALID_PARAMS, `Unexpected argument: ${key}`, { argument: key });
      }
    }
  }
  for (const [key, val] of Object.entries(args)) {
    const propSchema = props[key];
    if (isRecord(propSchema)) {
      validatePropertyValue(key, propSchema, val);
    }
  }
}

/**
 * Validates `prompts/get` arguments: an object of strings, with every required argument
 * present and non-blank.
 * @param prompt - the prompt definition
 * @param rawArgs - the request's `arguments`
 * @returns the arguments as strings
 * @throws {@link JsonRpcError} -32602 naming the offending argument
 */
export function validatePromptArguments(prompt: Prompt, rawArgs: unknown): Record<string, string> {
  if (!isRecord(rawArgs)) {
    throw new JsonRpcError(INVALID_PARAMS, "Invalid params: arguments must be an object");
  }
  const args: Record<string, string> = {};
  for (const [k, v] of Object.entries(rawArgs)) {
    if (typeof v !== "string") {
      throw new JsonRpcError(INVALID_PARAMS, `Prompt argument "${k}" must be a string`);
    }
    args[k] = v;
  }
  const declared = prompt.arguments ?? [];
  for (const arg of declared) {
    const missing = !Object.hasOwn(args, arg.name) || args[arg.name].trim() === "";
    if (arg.required && missing) {
      throw new JsonRpcError(INVALID_PARAMS, `Missing required prompt argument: ${arg.name}`, {
        argument: arg.name,
      });
    }
  }
  return args;
}
