<!-- SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com> -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# 0002 - Approved development and CI dependencies

**Status:** Accepted · **Date:** 2026-12-02 · **Amended:** 2026-12-05 (Jazzer.js withdrawn)

## Context

The SDK has no runtime dependency, and the house rule is that no new
dependency of any kind (runtime, development, test or CI action) is added
without the maintainer approving it by name, with the decision recorded in
the repository. Two capabilities needed one: fuzzing, which OpenSSF
Scorecard's Fuzzing check looks for and which the code that parses
untrusted input needs, and signed build provenance for release archives.

ClusterFuzzLite, the maintainer's preferred fuzzing service, lists C, C++,
Go, Rust, Python, JVM languages and Swift. It does not list JavaScript.
OSS-Fuzz fuzzes JavaScript with Jazzer.js (`@jazzer.js/core`).

A second round followed the same day: a strict type check needs the
TypeScript compiler and the Node.js type definitions, the package had never
been published to npm, and Jazzer.js was approved for coverage-guided
fuzzing.

## Decision

The maintainer approved these on 2026-12-02:

| Dependency | Kind | Pinned at | What it brings | Why not in-house |
|---|---|---|---|---|
| `fast-check` | npm, development only | `4.11.0`, exact, in `package-lock.json` | `pure-rand` `8.4.2`; both MIT | A property-based generator and shrinker is a library-sized project; the properties themselves are ours (`test/fuzz.test.ts`). |
| `actions/attest-build-provenance` | GitHub Action, release workflow | `v4.2.2`, by commit SHA | Sigstore-signed SLSA provenance for the release archive | Signing and the Sigstore client are cryptography and protocol code we do not write ourselves. |
| `typescript` | npm, development only | `7.0.2`, exact | One native compiler package for the platform, chosen from 20 optional `@typescript/typescript-<os>-<arch>` packages; Apache-2.0, published by Microsoft | Type checking is the compiler; `tsc` also emits the `.d.ts` declarations the npm package ships. |
| `@types/node` | npm, development only | `22.20.7`, exact (the oldest supported runtime) | `undici-types` `6.21.0`; both MIT, from DefinitelyTyped | The Node.js API types are maintained upstream; writing our own would drift. |
| `@jazzer.js/core` | npm, development only | Withdrawn on 2026-12-05, never installed (see below) | 4.0.0: `@jazzer.js/fuzzer`, `instrumentor`, `hooking`, `bug-detectors`, Babel, Istanbul, `cmake-js`, `tar`, `yargs`, `tmp` (105 lockfile entries); Apache-2.0 at the top, published by Code Intelligence | Coverage-guided fuzzing needs libFuzzer bindings and source instrumentation. |
| npm publishing | Registry and release workflow job | `actions/setup-node` `v7.1.0`, by commit SHA | `@passmcp/sdk` on npmjs.com, with npm provenance | Publishing is the registry's. |

The lockfile went from 2 packages to 25, 20 of which are the optional
per-platform TypeScript compilers; an install fetches one.

Every one of these is installed only for development and CI (`npm ci
--ignore-scripts`), never shipped: `package.json` lists them under
`devDependencies`, and the published package keeps zero runtime
dependencies.

### Jazzer.js: approval withdrawn on 2026-12-05

Jazzer.js was approved on 2026-12-02 but never installed: its build tool,
`cmake-js` 8.0.0 (`tar ^7.5.6`), put a high-severity `tar` advisory in the
lockfile, and the patched `tar` 8.0.2 was younger than the maintainer's
seven-day npm cooldown. A local trial on 2026-12-02 ran Jazzer.js 4.0.0 on
macOS arm64 against the built `dist/` modules, with `McpServer.handleJson`
as the target: 653,814 runs in 21 seconds, no crash.

On 2026-12-05 the maintainer withdrew the approval. Resolved for 4.0.0,
`@jazzer.js/core` adds 105 lockfile entries to the 25 the repository has;
without an override its `tar` still carries a high-severity advisory
(eight GHSAs in that day's `npm audit`); and its fuzzer is a native addon
built with CMake. The SDK already fuzzes every parser of untrusted input
with `fast-check` properties (`test/fuzz.test.ts`), which `make check` runs
on every pull request and `make fuzz` runs for 20,000 cases. That is the
portfolio's fallback where ClusterFuzzLite cannot build the language, and
it stays the SDK's fuzzing. Adopting Jazzer.js again needs a new approval.

## Consequences

- Dependabot watches the npm ecosystem; updates to all of them arrive as
  grouped pull requests.
- `make typecheck` runs `tsc` strictly in `make check` and CI, and
  `make build` uses it to emit the declarations the package ships.
- The `npm` job in `.github/workflows/release.yml` publishes on a `v*` tag
  that the release job verified on `main`. It authenticates with npm
  trusted publishing (OIDC) once a trusted publisher is configured for the
  package, and with the `NPM_TOKEN` secret until then. A trusted publisher
  can only be added to a package that already exists, so the first publish
  needs the token.
