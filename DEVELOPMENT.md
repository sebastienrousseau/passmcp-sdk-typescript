<!-- SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com> -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# Development

Local equivalents of every CI gate for `passmcp-sdk-typescript` (Node.js 22+ / TypeScript 5+).

## Gates

| Gate | Command |
|---|---|
| Full check suite | `make check` |
| Unit, conformance & property tests | `make test` |
| Fuzzing (fast-check, 20 000 runs per property) | `make fuzz` |
| Linter / static analysis | `make lint` |
| Strict type check (`tsc`) | `make typecheck` |
| TSDoc on every public symbol | `make docs-check` |
| REUSE / SPDX compliance | `reuse lint` |
| Ecosystem manifest check | `make family` |
| Lockstep version check | `make lockstep` |
| Runnable example | `make example` |
| Published package loads and type-checks | `make pack-check` |
