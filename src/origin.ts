// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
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

export interface OriginGuardOptions {
  readonly allowMissingOrigin?: boolean;
}

export class OriginGuard {
  private readonly allowed: ReadonlySet<string>;
  private readonly allowMissing: boolean;

  constructor(allowedOrigins: Iterable<string> = [], options?: OriginGuardOptions) {
    const normalized = new Set<string>();
    for (const item of allowedOrigins) {
      normalized.add(normalizeOrigin(item));
    }
    this.allowed = normalized;
    this.allowMissing = options?.allowMissingOrigin ?? true;
  }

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

  check(origin: string | undefined | null): void {
    if (!this.isAllowed(origin)) {
      throw new Error(`Forbidden HTTP Origin: ${String(origin)}`);
    }
  }
}
