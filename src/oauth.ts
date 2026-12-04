// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { isRecord } from "./types.ts";

const PKCE_UNRESERVED_RE = /^[A-Za-z0-9\-._~]{43,128}$/;

/**
 * Thrown by the OAuth helpers when an input breaks OAuth 2.1, PKCE (RFC 7636), RFC 6750, RFC
 * 8414, RFC 9207 or RFC 9728.
 */
export class OAuthError extends Error {
  /** @param message - which rule the input breaks */
  constructor(message: string) {
    super(message);
    this.name = "OAuthError";
  }
}

/**
 * The parameters of a `WWW-Authenticate: Bearer` challenge an MCP server sends; absent ones are
 * empty strings.
 */
export interface BearerChallenge {
  readonly resourceMetadata: string;
  readonly scope: string;
  readonly error: string;
  readonly errorDescription: string;
}

/** RFC 9728 Protected Resource Metadata, validated by {@link validateProtectedResourceMetadata}. */
export interface ProtectedResourceMetadata {
  readonly resource: string;
  readonly authorizationServers: readonly string[];
  readonly scopesSupported: readonly string[];
  readonly bearerMethodsSupported: readonly string[];
}

/**
 * RFC 8414 Authorization Server Metadata, validated by {@link
 * validateAuthorizationServerMetadata}. Optional members are empty when absent.
 */
export interface AuthorizationServerMetadata {
  readonly issuer: string;
  readonly authorizationEndpoint: string;
  readonly tokenEndpoint: string;
  readonly codeChallengeMethodsSupported: readonly string[];
  readonly registrationEndpoint: string;
  readonly scopesSupported: readonly string[];
  readonly authorizationResponseIssParameterSupported: boolean;
}

/**
 * Generates a PKCE `code_verifier` (RFC 7636) from 96 random bytes.
 * @param length - 43 to 128 characters; default 64
 * @returns the verifier
 * @throws {@link OAuthError} for a length outside 43..128
 */
export function generatePkceVerifier(length = 64): string {
  if (typeof length !== "number" || !Number.isInteger(length) || length < 43 || length > 128) {
    throw new OAuthError("PKCE code_verifier length must be an integer between 43 and 128");
  }
  return randomBytes(96).toString("base64url").slice(0, length);
}

/**
 * @param verifier - a `code_verifier` of 43..128 unreserved characters
 * @returns its S256 `code_challenge`: base64url(SHA-256(verifier))
 * @throws {@link OAuthError} for a malformed verifier
 */
export function computeS256Challenge(verifier: string): string {
  if (typeof verifier !== "string" || !PKCE_UNRESERVED_RE.test(verifier)) {
    throw new OAuthError("PKCE code_verifier must be 43..128 RFC 7636 unreserved characters");
  }
  return createHash("sha256").update(verifier, "ascii").digest("base64url");
}

/**
 * Checks a verifier against an S256 challenge in constant time.
 * @returns true when they match; false for a malformed verifier or an empty challenge
 */
export function verifyS256(verifier: string, challenge: string): boolean {
  if (typeof challenge !== "string" || challenge.trim() === "") {
    return false;
  }
  let expected: string;
  try {
    expected = computeS256Challenge(verifier);
  } catch {
    return false;
  }
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(challenge, "utf8");
  return a.length === b.length && timingSafeEqual(a, b);
}

function escapeQuoted(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

/** The parameters {@link buildBearerChallenge} writes; empty ones are left out. */
export interface BearerChallengeInit {
  readonly resourceMetadata?: string;
  readonly scope?: string;
  readonly error?: string;
  readonly errorDescription?: string;
}

/**
 * Builds a `WWW-Authenticate` value: `Bearer` followed by the quoted, escaped parameters that
 * are set, in the order resource_metadata, scope, error, error_description.
 * @returns the header value
 */
export function buildBearerChallenge(init?: BearerChallengeInit): string {
  const pairs: Array<[string, string | undefined]> = [
    ["resource_metadata", init?.resourceMetadata],
    ["scope", init?.scope],
    ["error", init?.error],
    ["error_description", init?.errorDescription],
  ];
  const parts: string[] = [];
  for (const [key, val] of pairs) {
    if (val && val.length > 0) {
      parts.push(`${key}="${escapeQuoted(val)}"`);
    }
  }
  return parts.length === 0 ? "Bearer" : `Bearer ${parts.join(", ")}`;
}

// The auth-params of a challenge are read in one left-to-right pass, so a
// hostile header costs time linear in its length. A value is a token or an
// RFC 9110 quoted-string, whose quoted-pairs (a backslash and the character
// it escapes) are unescaped; an unterminated quote is read as a token.
interface Cursor {
  readonly s: string;
  i: number;
}

const TOKEN_CHAR = /[A-Za-z0-9_-]/;
const SPACE = /\s/;
const SEPARATOR = /[\s,]/;
const VALUE_CHAR = /[^\s,]/;

function takeWhile(c: Cursor, re: RegExp): string {
  const start = c.i;
  while (c.i < c.s.length && re.test(c.s[c.i])) {
    c.i += 1;
  }
  return c.s.slice(start, c.i);
}

function takeQuoted(c: Cursor): string | null {
  let out = "";
  for (let i = c.i + 1; i < c.s.length; i += 1) {
    const ch = c.s[i];
    if (ch === '"') {
      c.i = i + 1;
      return out;
    }
    if (ch === "\\" && i + 1 < c.s.length) {
      i += 1;
    }
    out += c.s[i];
  }
  return null;
}

function takeValue(c: Cursor): string {
  const quoted = c.s[c.i] === '"' ? takeQuoted(c) : null;
  return quoted ?? takeWhile(c, VALUE_CHAR);
}

function extractAuthParams(afterScheme: string): Record<string, string> {
  const parsed: Record<string, string> = {};
  const c: Cursor = { s: afterScheme.trim(), i: 0 };
  while (c.i < c.s.length) {
    takeWhile(c, SEPARATOR);
    const key = takeWhile(c, TOKEN_CHAR);
    takeWhile(c, SPACE);
    if (key === "" || c.s[c.i] !== "=") {
      // Skip a character that can start neither a key nor a separator.
      c.i += key === "" && c.i < c.s.length ? 1 : 0;
      continue;
    }
    c.i += 1;
    takeWhile(c, SPACE);
    parsed[key.toLowerCase()] = takeValue(c);
  }
  return parsed;
}

/**
 * Reads a `WWW-Authenticate: Bearer` challenge in one linear pass. Parameter names are
 * case-insensitive; quoted values are unescaped; unknown parameters are ignored.
 * @param headerValue - the header value
 * @returns the challenge parameters
 * @throws {@link OAuthError} when the scheme is not Bearer
 */
export function parseBearerChallenge(headerValue: string): BearerChallenge {
  const trimmed = headerValue.trim();
  if (!trimmed.toLowerCase().startsWith("bearer")) {
    throw new OAuthError("WWW-Authenticate header does not start with Bearer scheme");
  }
  const afterScheme = trimmed.slice(6);
  if (afterScheme.length > 0 && !/^\s/.test(afterScheme)) {
    throw new OAuthError("Invalid scheme prefix in WWW-Authenticate header");
  }
  const parsed = extractAuthParams(afterScheme);
  return {
    resourceMetadata: parsed.resource_metadata ?? "",
    scope: parsed.scope ?? "",
    error: parsed.error ?? "",
    errorDescription: parsed.error_description ?? "",
  };
}

function parseHttpsUrl(raw: string, label: string, allowLoopbackHttp = false): URL {
  if (typeof raw !== "string" || raw.trim() === "") {
    throw new OAuthError(`${label} must be a non-empty URL`);
  }
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new OAuthError(`Invalid ${label}: ${raw}`);
  }
  const loopback =
    allowLoopbackHttp &&
    parsed.protocol === "http:" &&
    ["127.0.0.1", "localhost", "[::1]"].includes(parsed.hostname.toLowerCase());
  if (parsed.protocol !== "https:" && !loopback) {
    throw new OAuthError(`${label} must use https:// (got ${raw})`);
  }
  if (parsed.search || parsed.hash) {
    throw new OAuthError(`${label} must not carry query or hash: ${raw}`);
  }
  return parsed;
}

/**
 * The RFC 9728 well-known URLs to try for a resource, in order: the path-specific one, then the
 * root one (only the root one for a URL without a path).
 * @param resourceUrl - the MCP endpoint; https, or http on a loopback host
 * @returns the candidate metadata URLs
 * @throws {@link OAuthError} for a non-https URL or one with a query or fragment
 */
export function protectedResourceMetadataUrls(resourceUrl: string): readonly string[] {
  const parsed = parseHttpsUrl(resourceUrl, "resource URL", true);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  const rootUrl = `${parsed.origin}/.well-known/oauth-protected-resource`;
  if (cleanPath === "") {
    return [rootUrl];
  }
  return [`${parsed.origin}/.well-known/oauth-protected-resource${cleanPath}`, rootUrl];
}

/** @returns the first of {@link protectedResourceMetadataUrls}. */
export function protectedResourceMetadataUrl(resourceUrl: string): string {
  return protectedResourceMetadataUrls(resourceUrl)[0];
}

/**
 * The RFC 8414 well-known URL for an issuer, with the issuer's path appended.
 * @param issuerUrl - the https issuer identifier
 * @returns the metadata URL
 * @throws {@link OAuthError} for a non-https issuer or one with a query or fragment
 */
export function authorizationServerMetadataUrl(issuerUrl: string): string {
  const parsed = parseHttpsUrl(issuerUrl, "issuer URL");
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return cleanPath === ""
    ? `${parsed.origin}/.well-known/oauth-authorization-server`
    : `${parsed.origin}/.well-known/oauth-authorization-server${cleanPath}`;
}

function decodeMetadataObject(
  raw: string | Uint8Array | Record<string, unknown>,
  label: string,
): Record<string, unknown> {
  if (isRecord(raw)) {
    return raw;
  }
  try {
    const text =
      typeof raw === "string" ? raw : new TextDecoder("utf-8", { fatal: true }).decode(raw);
    const decoded: unknown = JSON.parse(text);
    if (!isRecord(decoded)) {
      throw new OAuthError(`${label} root must be a JSON object`);
    }
    return decoded;
  } catch (err) {
    if (err instanceof OAuthError) {
      throw err;
    }
    throw new OAuthError(`Invalid ${label} JSON: ${String(err)}`);
  }
}

function readStringList(obj: Record<string, unknown>, key: string): readonly string[] {
  const val = obj[key];
  if (val === undefined) {
    return [];
  }
  if (!Array.isArray(val) || !val.every((x) => typeof x === "string" && x.trim() !== "")) {
    throw new OAuthError(`${key} must be an array of non-empty strings`);
  }
  return [...val];
}

function canonicalResource(url: string): string {
  const parsed = parseHttpsUrl(url, "resource", true);
  const cleanPath = parsed.pathname.replace(/\/+$/, "");
  return `${parsed.origin}${cleanPath}`;
}

/**
 * Validates RFC 9728 metadata: its `resource` must name the expected resource (scheme, host,
 * port and path, trailing slashes ignored) and it must list at least one https authorization
 * server.
 * @param raw - the document as JSON text, UTF-8 bytes or an object
 * @param expectedResource - the resource the client is accessing
 * @returns the metadata
 * @throws {@link OAuthError} when the document breaks a rule
 */
export function validateProtectedResourceMetadata(
  raw: string | Uint8Array | Record<string, unknown>,
  expectedResource: string,
): ProtectedResourceMetadata {
  const doc = decodeMetadataObject(raw, "Protected Resource Metadata");
  if (typeof doc.resource !== "string" || doc.resource.trim() === "") {
    throw new OAuthError("Protected Resource Metadata is missing 'resource'");
  }
  if (canonicalResource(doc.resource) !== canonicalResource(expectedResource)) {
    throw new OAuthError(
      `Protected Resource Metadata resource mismatch: got "${doc.resource}", expected "${expectedResource}"`,
    );
  }
  const authServers = readStringList(doc, "authorization_servers");
  if (authServers.length === 0) {
    throw new OAuthError("Protected Resource Metadata requires at least one authorization_server");
  }
  for (const srv of authServers) {
    parseHttpsUrl(srv, "authorization_server");
  }
  return {
    resource: doc.resource,
    authorizationServers: authServers,
    scopesSupported: readStringList(doc, "scopes_supported"),
    bearerMethodsSupported: readStringList(doc, "bearer_methods_supported"),
  };
}

function requireNonEmptyEndpoint(
  doc: Record<string, unknown>,
  field: string,
  allowLoopbackHttp: boolean,
): string {
  const val = doc[field];
  if (typeof val !== "string" || val.trim() === "") {
    throw new OAuthError(`Authorization Server Metadata is missing '${field}'`);
  }
  parseHttpsUrl(val, field, allowLoopbackHttp);
  return val;
}

/**
 * Validates RFC 8414 metadata for OAuth 2.1: an issuer identical to the expected one (exact
 * string comparison), https authorization and token endpoints, and `S256` among the code
 * challenge methods.
 * @param raw - the document as JSON text, UTF-8 bytes or an object
 * @param expectedIssuer - the issuer the metadata was fetched for, if known
 * @returns the metadata
 * @throws {@link OAuthError} when the document breaks a rule
 */
export function validateAuthorizationServerMetadata(
  raw: string | Uint8Array | Record<string, unknown>,
  expectedIssuer?: string,
): AuthorizationServerMetadata {
  const doc = decodeMetadataObject(raw, "Authorization Server Metadata");
  const issuer = requireNonEmptyEndpoint(doc, "issuer", false);
  // RFC 8414 section 3.3: the issuer MUST be identical to the one the
  // metadata was requested for. Exact comparison: no trailing-slash
  // trimming, no case folding.
  if (expectedIssuer !== undefined && issuer !== expectedIssuer) {
    throw new OAuthError(`Issuer mismatch: got "${issuer}", expected "${expectedIssuer}"`);
  }
  const authorizationEndpoint = requireNonEmptyEndpoint(doc, "authorization_endpoint", true);
  const tokenEndpoint = requireNonEmptyEndpoint(doc, "token_endpoint", true);
  const methods = readStringList(doc, "code_challenge_methods_supported");
  if (!methods.includes("S256")) {
    throw new OAuthError("OAuth 2.1 requires 'S256' in code_challenge_methods_supported");
  }
  const reg = doc.registration_endpoint;
  if (reg !== undefined && typeof reg !== "string") {
    throw new OAuthError("registration_endpoint must be a string");
  }
  const issSupported = doc.authorization_response_iss_parameter_supported;
  if (issSupported !== undefined && typeof issSupported !== "boolean") {
    throw new OAuthError("authorization_response_iss_parameter_supported must be a boolean");
  }
  return {
    issuer,
    authorizationEndpoint,
    tokenEndpoint,
    codeChallengeMethodsSupported: methods,
    registrationEndpoint: reg ?? "",
    scopesSupported: readStringList(doc, "scopes_supported"),
    authorizationResponseIssParameterSupported: issSupported === true,
  };
}

/**
 * Applies RFC 9207 to the `iss` parameter of an authorization response. A present `iss` must
 * equal the issuer of the authorization server the request was sent to, by exact string
 * comparison (no trailing-slash trimming, no case folding); a missing one is refused when that
 * server advertised `authorization_response_iss_parameter_supported`.
 * @param iss - the response's `iss`, or null/undefined when absent
 * @param metadata - the authorization server's validated metadata
 * @throws {@link OAuthError} on a mismatch or a missing advertised `iss`
 */
export function validateAuthorizationResponseIssuer(
  iss: string | null | undefined,
  metadata: AuthorizationServerMetadata,
): void {
  if (iss === undefined || iss === null) {
    if (metadata.authorizationResponseIssParameterSupported) {
      throw new OAuthError(
        "Authorization response is missing 'iss', which the authorization server advertises (RFC 9207)",
      );
    }
    return;
  }
  if (iss !== metadata.issuer) {
    throw new OAuthError(
      `Authorization response issuer mismatch: got "${iss}", expected "${metadata.issuer}" (RFC 9207)`,
    );
  }
}
