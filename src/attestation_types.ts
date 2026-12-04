// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// The shape of a passmcp evaluation, the predicate of a passmcp in-toto
// statement. parseStatement in attestation.ts reads and validates it.

/** An in-toto subject: the evaluated endpoint and the digest of its target descriptor. */
export interface Subject {
  readonly name: string;
  readonly digest: Readonly<Record<string, string>>;
}

/** The server the evaluation reached, as it described itself. */
export interface ServerIdentity {
  readonly name: string;
  readonly version: string;
  readonly protocolVersion: string;
}

/**
 * What was evaluated: the transport (`http` or `stdio`), the endpoint, and the server's
 * identity when known.
 */
export interface Target {
  readonly transport: string;
  readonly endpoint: string;
  readonly server?: ServerIdentity;
}

/**
 * What the target was judged against: the MCP revision, the rubric version and the check
 * inventory.
 */
export interface Basis {
  readonly specRevision: string;
  readonly rubric: string;
  readonly checkInventory: string;
}

/** The tool that produced the evaluation and its report schema version. */
export interface Instrument {
  readonly name: string;
  readonly version: string;
  readonly reportSchemaVersion: number;
}

/** One check's outcome: `status` is pass, warn, fail, skip or info, with the evidence cited. */
export interface Verdict {
  readonly id: string;
  readonly phase: string;
  readonly status: string;
  readonly severity: string;
  readonly evidence: readonly string[];
  readonly doc: string;
}

/** How many verdicts have each status. */
export interface Counts {
  readonly pass: number;
  readonly warn: number;
  readonly fail: number;
  readonly skip: number;
  readonly info: number;
}

/** The rubric score (0 to 100), its grade and how many categories were assessed. */
export interface Score {
  readonly total: number;
  readonly grade: string;
  readonly categoriesAssessed: number;
  readonly categoriesTotal: number;
}

/** The predicate of a passmcp statement: one evaluation of one target at one moment. */
export interface Evaluation {
  readonly subjectKind: string;
  readonly target: Target;
  readonly judgedAgainst: Basis;
  readonly instrument: Instrument;
  readonly ranAt: string;
  readonly took: string;
  readonly verdicts: readonly Verdict[];
  readonly counts: Counts;
  readonly score?: Score;
  readonly blocked: string;
  readonly traceId: string;
}
