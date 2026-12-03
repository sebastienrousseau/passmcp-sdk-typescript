// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

function normalizeOrigin(origin: string): string {
  const trimmed = origin.trim();
  if (trimmed === "" || trimmed.toLowerCase() === "null") {
    throw new Error("Origin must be an explicit http(s) origin, not empty or 'null'");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(`Invalid HTTP Origin: ${origin}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(`Unsupported HTTP Origin protocol: ${origin}`);
  }
  if ((parsed.pathname !== "" && parsed.pathname !== "/") || parsed.search || parsed.hash) {
    throw new Error(`Origin must not carry path, query, or hash: ${origin}`);
  }
  return parsed.origin;
}

/**
 * Options for {@link OriginGuard}: `allowMissingOrigin` (default true) accepts a request
 * without an `Origin` header, as non-browser clients send.
 */
export interface OriginGuardOptions {
  readonly allowMissingOrigin?: boolean;
}

/**
 * An allowlist of HTTP origins, the defence Streamable HTTP servers MUST apply against DNS
 * rebinding. Origins are normalised (scheme, host, port) before comparison; `null`, paths,
 * queries and fragments are refused.
 */
export class OriginGuard {
  private readonly allowed: ReadonlySet<string>;
  private readonly allowMissing: boolean;

  /**
   * @param allowedOrigins - explicit http(s) origins, for example
   * `https://app.example.com:8443`
   * @param options - whether a missing Origin is accepted
   * @throws Error when an allowed origin is not an explicit http(s) origin
   */
  constructor(allowedOrigins: Iterable<string> = [], options?: OriginGuardOptions) {
    const normalized = new Set<string>();
    for (const item of allowedOrigins) {
      normalized.add(normalizeOrigin(item));
    }
    this.allowed = normalized;
    this.allowMissing = options?.allowMissingOrigin ?? true;
  }

  /**
   * @param origin - the request's Origin header, or undefined/null when absent
   * @returns whether the request may proceed
   */
  isAllowed(origin: string | undefined | null): boolean {
    if (origin === undefined || origin === null) {
      return this.allowMissing;
    }
    try {
      return this.allowed.has(normalizeOrigin(origin));
    } catch {
      return false;
    }
  }

  /**
   * Like {@link OriginGuard.isAllowed}, but throws.
   * @throws Error when the origin is refused
   */
  check(origin: string | undefined | null): void {
    if (!this.isAllowed(origin)) {
      throw new Error(`Forbidden HTTP Origin: ${String(origin)}`);
    }
  }
}

// loopbackOriginOrAbsent is the Origin rule applied when no OriginGuard is
// configured. Streamable HTTP servers MUST validate Origin against DNS
// rebinding; a rebinding page's Origin (and Host) is the attacker's own
// name, so comparing Origin with Host would not stop it. Without an explicit
// allowlist a present Origin is accepted only when it names a loopback host;
// an absent one (a non-browser client) is accepted.
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The Origin rule a server applies when no {@link OriginGuard} is configured: an absent Origin
 * is accepted, and a present one only when it names `localhost`, `127.0.0.1` or `[::1]`.
 * @returns whether the request may proceed
 */
export function loopbackOriginOrAbsent(origin: string | undefined | null): boolean {
  if (origin === undefined || origin === null) {
    return true;
  }
  try {
    return LOOPBACK_HOSTS.has(new URL(normalizeOrigin(origin)).hostname);
  } catch {
    return false;
  }
}
