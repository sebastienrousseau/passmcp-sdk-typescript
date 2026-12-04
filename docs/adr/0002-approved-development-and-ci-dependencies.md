<!-- SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com> -->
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
| `@jazzer.js/core` | npm, development only | Not installed yet (see below) | 4.0.0: `@jazzer.js/fuzzer`, `instrumentor`, `hooking`, `bug-detectors`, Babel, Istanbul, `cmake-js`, `tar`, `yargs`, `tmp` (105 lockfile entries); Apache-2.0 at the top, published by Code Intelligence | Coverage-guided fuzzing needs libFuzzer bindings and source instrumentation. |
| npm publishing | Registry and release workflow job | `actions/setup-node` `v7.1.0`, by commit SHA | `@passmcp/sdk` on npmjs.com, with npm provenance | Publishing is the registry's. |

The lockfile went from 2 packages to 25, 20 of which are the optional
per-platform TypeScript compilers; an install fetches one.

Every one of these is installed only for development and CI (`npm ci
--ignore-scripts`), never shipped: `package.json` lists them under
`devDependencies`, and the published package keeps zero runtime
dependencies.

### Jazzer.js is approved but not installed

`@jazzer.js/core` 4.0.0 depends on `@jazzer.js/fuzzer`, which depends on
`cmake-js` 8.0.0 (`tar ^7.5.6`). On 2026-12-02 every `tar` below 8.0.2 is
under a published advisory (eighteen of them, seventeen high, among them
GHSA-mhqm-9wj8-w7r4 and GHSA-7c32-79xj-j3jp), so installing it puts a
high-severity advisory in the lockfile, which the hygiene rule forbids. A
`tar` override to 8.0.2 or later clears them, and the fuzzer never runs
`cmake-js` (it ships prebuilt binaries and is installed with
`--ignore-scripts`). But 8.0.2 was published on 2026-11-28, and the
maintainer's npm configuration refuses releases younger than seven days
(`min-release-age = 7`). Bypassing that supply-chain cooldown is the
maintainer's decision, not an agent's, so the dependency waits. On
2026-12-05, 8.0.2 clears the cooldown and the override can be added.

A local trial on 2026-12-02 ran Jazzer.js 4.0.0 on macOS arm64 against the
built `dist/` modules, with `McpServer.handleJson` as the target:
653,814 runs in 21 seconds, no crash.

ClusterFuzzLite does not list JavaScript as a supported language, so the
plan is a native Jazzer.js fuzz job in CI, with a committed corpus that
`make check` replays.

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
