<!-- SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com> -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# 0002 - Approved development and CI dependencies

**Status:** Accepted · **Date:** 2026-12-02

## Context

The SDK has no runtime dependency, and the house rule is that no new
dependency of any kind (runtime, development, test or CI action) is added
without the maintainer approving it by name, with the decision recorded in
the repository. Two capabilities needed one: fuzzing, which OpenSSF
Scorecard's Fuzzing check looks for and which the code that parses
untrusted input needs, and signed build provenance for release archives.

ClusterFuzzLite, the maintainer's preferred fuzzing service, lists C, C++,
Go, Rust, Python, JVM languages and Swift. It does not list JavaScript.
OSS-Fuzz fuzzes JavaScript with Jazzer.js (`@jazzer.js/core`), which has
not been approved.

## Decision

The maintainer approved these on 2026-12-02:

| Dependency | Kind | Pinned at | What it brings | Why not in-house |
|---|---|---|---|---|
| `fast-check` | npm, development only | `4.11.0`, exact, in `package-lock.json` | `pure-rand` `8.4.2`; both MIT | A property-based generator and shrinker is a library-sized project; the properties themselves are ours (`test/fuzz.test.ts`). |
| `actions/attest-build-provenance` | GitHub Action, release workflow | `v4.2.2`, by commit SHA | Sigstore-signed SLSA provenance for the release archive | Signing and the Sigstore client are cryptography and protocol code we do not write ourselves. |

fast-check is installed only for tests (`npm ci --ignore-scripts`), never
shipped: `package.json` lists it under `devDependencies`, and the package
keeps zero runtime dependencies.

## Consequences

- Dependabot watches the npm ecosystem; updates to either dependency arrive
  as grouped pull requests.
- Adding Jazzer.js, or wiring ClusterFuzzLite for JavaScript, is a separate
  decision that needs its own approval.
