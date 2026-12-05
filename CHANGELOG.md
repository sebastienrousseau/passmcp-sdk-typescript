<!-- SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com> -->
<!-- SPDX-License-Identifier: Apache-2.0 -->

# Changelog

All notable changes to passmcp-sdk-typescript are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and versions are
[Semantic Versioning](https://semver.org/) shaped.

**This repository carries passmcp's version.** It is in lockstep with
[passmcp](https://github.com/sebastienrousseau/passmcp) ([ADR 0013](https://github.com/sebastienrousseau/passmcp/blob/main/docs/adr/0013-language-sdks-are-apache-satellites.md)):
it starts at `Status: Unreleased` on `feat/v0.0.10` and joins the family
release stream with its first signed tag.

## [Unreleased]

### Changed

- **Jazzer.js is withdrawn.** ADR 0002 records that the maintainer withdrew
  the 2026-12-02 approval of `@jazzer.js/core` on 2026-12-05: it would add
  105 lockfile entries, a `tar` under a high-severity advisory and a native
  addon built with CMake. `fast-check` properties stay the SDK's fuzzing.

## [0.0.11] - 2026-12-03

### Added

- **RFC 9207 authorization-response issuer check**:
  `validateAuthorizationResponseIssuer(iss, metadata)` compares `iss` with
  the authorization server's issuer by exact string comparison and refuses a
  missing `iss` when the server advertised
  `authorization_response_iss_parameter_supported`, which
  `AuthorizationServerMetadata` now exposes as
  `authorizationResponseIssParameterSupported`.
- **Approved dependencies recorded**: ADR 0002 records the approval of
  `typescript`, `@types/node`, `@jazzer.js/core` and npm publishing, with
  each one's pin, what it pulls in and why it is not built in-house. It also
  explains why Jazzer.js is not installed yet: every `tar` its build tool
  can resolve is under a published advisory until a seven-day-old patched
  release exists.
- **npm publishing**: a `v*` tag on `main` publishes `@passmcp/sdk` to npm
  after the GitHub release, from the `npm` job in
  `.github/workflows/release.yml` (Node.js 24, `npm publish --provenance
  --access public`), with npm trusted publishing (OIDC) or, until one is
  configured, the `NPM_TOKEN` secret. A manual run is a dry run; pull
  requests never trigger it. `scripts/verify-release-versions.sh` now also
  requires `package.json` to carry the tag's version.
- **Release provenance**: each GitHub release attaches the source archive
  and its SLSA build provenance bundle (`*.tar.gz.intoto.jsonl`); verify
  with `gh attestation verify <archive> --owner sebastienrousseau`. The
  release page's checksums now cover every attached asset.

- **Property-based fuzzing with fast-check** (`test/fuzz.test.ts`, run by
  `make test` and at length by `make fuzz` and CI): JSON-RPC framing,
  Streamable HTTP header and request validation, the Bearer challenge
  round trip and the exact issuer comparisons. fast-check is a development
  dependency, installed from `package-lock.json`; the package still has no
  runtime dependencies.

- **Strict type check in the gate**: `make typecheck` runs `tsc` (TypeScript
  `7.0.2`, strict, no emit) over `src`, `test` and `examples` against the
  Node.js 22 types (`@types/node` `22.20.7`, the oldest supported runtime);
  `make check` and CI run it unconditionally. It reported no errors once
  the Node.js types were declared in `tsconfig.json`.

- **API reference in TSDoc**: every exported symbol in `src/` and every
  public member of an exported class carries a TSDoc comment stating what
  it does, its parameters, what it returns and what it throws. `make
  docs-check` (`scripts/docs-check.mjs`, no dependency) fails on a public
  symbol without one, and `make check` and CI run it. To stay within the
  500-line file ceiling the attestation predicate types moved to
  `attestation_types.ts`, `HttpClientTransport` to `http_client.ts`, the
  shared header helpers and the `node:http` adapter to `http_shared.ts`, and
  the server's handler and option types to `server_types.ts`; the package
  exports are unchanged.

### Changed

- **Stateless requests must carry their `_meta`** (MCP `2026-07-28`): a request
  without `io.modelcontextprotocol/protocolVersion` and
  `io.modelcontextprotocol/clientCapabilities` is refused with `-32602` (HTTP
  `400`), and one naming a version the server does not implement with
  `-32022` (`UNSUPPORTED_PROTOCOL_VERSION`, `data.supported` and
  `data.requested`). While the server declares an older revision in
  `supportedVersions`, a request without `_meta` is served as handshake-era
  only after the client opened with `initialize`: on stdio, once that
  connection's `initialize` succeeded; on Streamable HTTP, when the
  `MCP-Protocol-Version` header names a handshake-era revision.
  `McpClient` sends both keys on every request until it falls back to
  `initialize`, and falls back on `-32022` as well as `-32601`.
- **Breaking: Streamable HTTP requires `MCP-Protocol-Version`** on every
  POST except a handshake-era `initialize`. `StreamableHttpHandler` and
  `McpServer.handleHttp` (new `protocolVersion` option, set by
  `createHttpServer`) answer a missing header with `-32020`, an unsupported
  version with `-32022` and a header that disagrees with `_meta` with
  `-32020`, all HTTP `400`. `HttpClientTransport` sends no header on
  `initialize` and names the negotiated revision afterwards
  (`negotiatedVersion`), without `MCP-Method` or `Mcp-Name` on a
  handshake-era revision.
- **Every stateless result carries `resultType: "complete"`** and
  `io.modelcontextprotocol/serverInfo` in `_meta`; `server/discover` no longer
  returns the undefined `resultType: "discover"`.
- **Removed methods answer `-32601`** (`initialize`, `ping`,
  `logging/setLevel`, `resources/subscribe`, `resources/unsubscribe`) on a
  `2026-07-28` server whose `supportedVersions` lists no handshake-era revision.
- **SEP-2549 cache hints on `server/discover` and `resources/read`**, and a
  default of `ttlMs: 0`, `cacheScope: "private"` when no `CacheHints` are
  configured.
- **`registerTool` refuses tool names** outside 1-128 characters of
  `A-Z a-z 0-9 _ - .`.
- **Streamable HTTP header validation**: on `2026-07-28` requests,
  `StreamableHttpHandler` requires `MCP-Method`, and `Mcp-Name` for
  `tools/call`, `prompts/get` and `resources/read`, compares them with the body
  (decoding the `=?base64?...?=` sentinel) and answers a mismatch with `-32020`
  (HTTP `400`). `HttpClientTransport` now sends `Mcp-Name`.
- **Origin is validated by default**: without an `OriginGuard`, a request whose
  `Origin` does not name a loopback host is refused with `403`.

### Fixed

- **The npm package loads**: `package.json` exported `./src/index.ts`, and
  Node.js refuses to strip types under `node_modules`
  (`ERR_UNSUPPORTED_NODE_MODULES_TYPE_STRIPPING`), so an installed package
  could not be imported. The package now ships `dist/` (ESM JavaScript and
  `.d.ts` declarations from `tsc`, built by `make build`) and exports it,
  with a `source` condition that tests and examples use to run `src/`.
  `make pack-check` installs the packed tarball into a scratch project,
  imports it and type-checks against it; `make check` and CI run it.
- **`parseBearerChallenge` reads quoted-pairs** (RFC 9110 quoted-string): a
  `\"` or `\\` inside a quoted auth-param value is unescaped instead of
  ending the value early, so it reads back every value `buildBearerChallenge`
  writes.
- **`parseBearerChallenge` runs in linear time**: the auth-param regex took
  time quadratic in a header made of a long run of token characters (about
  7 s at 40 000 characters; CodeQL `js/polynomial-redos`). A one-pass
  tokenizer reads the same parameters.
- **Authorization Server Metadata issuer comparison is exact** (RFC 8414
  section 3.3): `validateAuthorizationServerMetadata` no longer trims trailing
  slashes before comparing with the expected issuer.

## [0.0.10] - 2026-11-13

### Added

- **Initial TypeScript MCP client and server core (`@passmcp/sdk`)** covering MCP
  revisions `2025-06-18`, `2025-11-25`, and `2026-07-28`: capability-gated
  JSON-RPC 2.0 dispatch (`initialize`, `ping`, stateless `server/discover`,
  `tools/list`, `tools/call`, `resources/list`, `resources/templates/list`,
  `resources/read`, `prompts/list`, `prompts/get`), JSON Schema `inputSchema`
  validation with `structuredContent` support, SEP-2164 unknown-resource errors
  (`-32602` with `error.data.uri` on `2026-07-28`), SEP-2549 list cache hints
  (`ttlMs`, `cacheScope`, and `_meta`), strict HTTP `Origin` validation, and
  read-only-by-default client tool execution policy (`readOnlyHint: true`).
- **Stdio and Streamable HTTP transports** (`serveStdio`, `StdioTransport`,
  `StreamableHttpHandler`, Web `fetch` & `node:http` adapters, and
  `HttpClientTransport`) supporting child-process pipes, `2026-07-28` mirrored
  header validation (`-32020`), `404` unknown-method framing, Bearer token
  challenges, and `Mcp-Session-Id` lifecycle on handshake revisions, plus a
  runnable `examples/stdio-server.mjs` clearing `passmcp check --stdio` at
  `100/100` (`A`, `0` failures, `0` warnings).
- **OAuth 2.1 + S256 PKCE and metadata discovery** (`generatePkceVerifier`,
  `computeS256Challenge`, `verifyS256`, `WWW-Authenticate` Bearer challenge
  builder/parser, RFC 9728 Protected Resource Metadata URL derivation and
  resource-binding validation, and RFC 8414 Authorization Server Metadata
  validation).
- **Offline `passmcp` attestation verifier** for `https://in-toto.io/Statement/v1`
  statements carrying `https://satellion.com/attestation/mcp-evaluation/v1`,
  recomputing SHA-256 and SHA-512 over the canonical target descriptor
  (`transport + "\n" + trim(endpoint)`) and verifying verdict counts, rubric
  presence, `covers(transport, endpoint)`, and `verdictFor(checkId)` against
  `passmcp-reporting`'s fixture.
