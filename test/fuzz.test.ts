// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// Property-based fuzzing with fast-check of the code that reads untrusted
// input: JSON-RPC framing, request and header validation on Streamable
// HTTP, the WWW-Authenticate Bearer challenge, and the exact issuer
// comparisons of RFC 8414 and RFC 9207. FUZZ_RUNS raises the run count
// (default 200 per property) for a longer local campaign.

import assert from "node:assert/strict";
import { test } from "node:test";
import * as fc from "fast-check";
import {
  buildBearerChallenge,
  HEADER_MISMATCH,
  McpServer,
  OAuthError,
  parseBearerChallenge,
  REVISION_2025_11_25,
  REVISION_2026_07_28,
  StreamableHttpHandler,
  validateAuthorizationResponseIssuer,
  validateAuthorizationServerMetadata,
} from "@passmcp/sdk";

const RUNS = { numRuns: Number(process.env.FUZZ_RUNS ?? 200) };
const ENDPOINT = "https://mcp.example.com/mcp";
const METHODS = [
  "initialize",
  "ping",
  "server/discover",
  "tools/list",
  "tools/call",
  "resources/read",
  "prompts/get",
  "notifications/initialized",
];
const PRINTABLE = fc.string({
  unit: fc.integer({ min: 0x20, max: 0x7e }).map((c) => String.fromCharCode(c)),
  maxLength: 40,
});

function buildServer(): McpServer {
  const srv = new McpServer({ name: "fuzz", version: "0.0.11" });
  srv.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
  srv.registerResource({ uri: "docs://readme", name: "readme" }, () => "hello");
  srv.registerPrompt({ name: "greet" }, () => "hi");
  return srv;
}

// assertEnvelope checks a JSON-RPC 2.0 response: a result object or an
// error with an integer code, never both.
function assertEnvelope(resp: unknown): void {
  assert.equal(typeof resp, "object");
  const r = resp as Record<string, unknown>;
  assert.equal(r.jsonrpc, "2.0");
  assert.notEqual("result" in r, "error" in r);
  if ("error" in r) {
    assert.equal(Number.isInteger((r.error as { code: unknown }).code), true);
  }
}

const requestShape = fc.record(
  {
    jsonrpc: fc.oneof(fc.constant("2.0"), fc.jsonValue()),
    id: fc.oneof(fc.integer(), fc.string(), fc.constant(null)),
    method: fc.oneof(fc.constantFrom(...METHODS), fc.string()),
    params: fc.oneof(
      fc.dictionary(fc.string(), fc.jsonValue()),
      fc.record({
        name: fc.constantFrom("status", "greet", "missing"),
        uri: fc.constantFrom("docs://readme", "docs://missing"),
        arguments: fc.dictionary(fc.string(), fc.jsonValue()),
        _meta: fc.dictionary(
          fc.constantFrom(
            "io.modelcontextprotocol/protocolVersion",
            "io.modelcontextprotocol/clientCapabilities",
          ),
          fc.oneof(fc.constantFrom(REVISION_2026_07_28, REVISION_2025_11_25), fc.jsonValue()),
        ),
      }),
      fc.jsonValue(),
    ),
  },
  { requiredKeys: [] },
);

test("fuzz: every JSON-RPC text gets a well-formed answer or none", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.oneof(fc.string(), requestShape.map((r) => JSON.stringify(r))),
      async (text) => {
        const out = await buildServer().handleJson(text);
        if (out !== null) {
          assertEnvelope(JSON.parse(out));
        }
      },
    ),
    RUNS,
  );
});

test("fuzz: a request before initialize without _meta never gets a result", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...METHODS.filter((m) => m !== "initialize" && !m.startsWith("notif"))),
      fc.dictionary(fc.string().filter((k) => k !== "_meta"), fc.jsonValue()),
      async (method, params) => {
        const resp = await buildServer().handleRequest({ jsonrpc: "2.0", id: 1, method, params });
        assert.notEqual(resp?.error, undefined);
      },
    ),
    RUNS,
  );
});

const headerValue = fc.option(
  fc.oneof(fc.constantFrom(REVISION_2026_07_28, REVISION_2025_11_25, ...METHODS), PRINTABLE),
  { nil: undefined },
);

test("fuzz: Streamable HTTP answers any request with a bounded status", async () => {
  const allowed = new Set([200, 202, 400, 404]);
  await fc.assert(
    fc.asyncProperty(
      fc.record({ version: headerValue, method: headerValue, name: headerValue }),
      fc.oneof(fc.string(), requestShape.map((r) => JSON.stringify(r))),
      async (hdr, body) => {
        const headers: Record<string, string> = { "Content-Type": "application/json" };
        if (hdr.version !== undefined) headers["MCP-Protocol-Version"] = hdr.version;
        if (hdr.method !== undefined) headers["MCP-Method"] = hdr.method;
        if (hdr.name !== undefined) headers["Mcp-Name"] = hdr.name;
        const handler = new StreamableHttpHandler(buildServer());
        const resp = await handler.fetch(new Request(ENDPOINT, { method: "POST", headers, body }));
        assert.equal(allowed.has(resp.status), true, `status ${resp.status}`);
        const text = await resp.text();
        if (resp.status !== 202) {
          assertEnvelope(JSON.parse(text));
        }
      },
    ),
    RUNS,
  );
});

test("fuzz: a POST without MCP-Protocol-Version is refused unless initialize", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...METHODS.filter((m) => m !== "initialize")),
      async (method) => {
        const handler = new StreamableHttpHandler(buildServer());
        const body = JSON.stringify({ jsonrpc: "2.0", id: 1, method, params: {} });
        const resp = await handler.fetch(new Request(ENDPOINT, { method: "POST", body }));
        assert.equal(resp.status, 400);
        const err = ((await resp.json()) as { error: { code: number } }).error;
        assert.equal(err.code, HEADER_MISMATCH);
      },
    ),
    RUNS,
  );
});

test("fuzz: parseBearerChallenge reads back what buildBearerChallenge wrote", () => {
  fc.assert(
    fc.property(
      fc.record({
        resourceMetadata: PRINTABLE,
        scope: PRINTABLE,
        error: PRINTABLE,
        errorDescription: PRINTABLE,
      }),
      (init) => {
        assert.deepEqual(parseBearerChallenge(buildBearerChallenge(init)), { ...init });
      },
    ),
    RUNS,
  );
});

test("fuzz: parseBearerChallenge fails only with OAuthError", () => {
  fc.assert(
    fc.property(fc.oneof(fc.string(), PRINTABLE.map((s) => `Bearer ${s}`)), (header) => {
      try {
        parseBearerChallenge(header);
      } catch (err) {
        assert.equal(err instanceof OAuthError, true, String(err));
      }
    }),
    RUNS,
  );
});

test("fuzz: issuers are compared exactly (RFC 8414, RFC 9207)", () => {
  const issuer = fc.webUrl({ validSchemes: ["https"] });
  fc.assert(
    fc.property(issuer, fc.oneof(issuer, issuer.map((u) => `${u}/`)), (actual, expected) => {
      const doc = {
        issuer: actual,
        authorization_endpoint: "https://as.example.com/authorize",
        token_endpoint: "https://as.example.com/token",
        code_challenge_methods_supported: ["S256"],
      };
      const same = actual === expected;
      assert.equal(throwsOAuth(() => validateAuthorizationServerMetadata(doc, expected)), !same);
      const metadata = validateAuthorizationServerMetadata(doc);
      assert.equal(throwsOAuth(() => validateAuthorizationResponseIssuer(expected, metadata)), !same);
    }),
    RUNS,
  );
});

function throwsOAuth(fn: () => unknown): boolean {
  try {
    fn();
    return false;
  } catch (err) {
    assert.equal(err instanceof OAuthError, true, String(err));
    return true;
  }
}
