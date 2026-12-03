// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CacheHints,
  HEADER_MISMATCH,
  INVALID_PARAMS,
  type JsonRpcResponse,
  META_SERVER_INFO,
  METHOD_NOT_FOUND,
  McpServer,
  REVISION_2025_11_25,
  REVISION_2026_07_28,
  StreamableHttpHandler,
} from "@passmcp/sdk";

const PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const STATELESS_META = { [PROTOCOL_VERSION]: REVISION_2026_07_28, [CLIENT_CAPABILITIES]: {} };
const ENDPOINT = "https://mcp.example.com/mcp";

function buildServer(supportedVersions?: readonly (typeof REVISION_2026_07_28)[]): McpServer {
  const srv = new McpServer({
    name: "conformance",
    version: "0.0.11",
    ...(supportedVersions ? { supportedVersions } : {}),
  });
  srv.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
  srv.registerResource({ uri: "docs://readme", name: "readme" }, () => "hello");
  srv.registerPrompt({ name: "greet" }, () => "hi");
  return srv;
}

function call(
  srv: McpServer,
  method: string,
  params?: Record<string, unknown>,
): Promise<JsonRpcResponse | null> {
  return srv.handleRequest({ jsonrpc: "2.0", id: 1, method, ...(params ? { params } : {}) });
}

test("a stateless request missing clientCapabilities is refused with -32602", async () => {
  const srv = buildServer();
  const partial = await call(srv, "tools/list", {
    _meta: { [PROTOCOL_VERSION]: REVISION_2026_07_28 },
  });
  assert.equal(partial?.error?.code, INVALID_PARAMS);
  const noVersion = await call(srv, "tools/list", { _meta: { [CLIENT_CAPABILITIES]: {} } });
  assert.equal(noVersion?.error?.code, INVALID_PARAMS);
  const bareDiscover = await call(srv, "server/discover");
  assert.equal(bareDiscover?.error?.code, INVALID_PARAMS);
  const ok = await call(srv, "tools/list", { _meta: STATELESS_META });
  assert.equal(ok?.error, undefined);
});

test("handshake-era requests still work while older revisions are declared", async () => {
  const srv = buildServer();
  const init = await call(srv, "initialize", {
    protocolVersion: REVISION_2025_11_25,
    capabilities: {},
    clientInfo: { name: "legacy", version: "1" },
  });
  assert.equal(init?.result?.protocolVersion, REVISION_2025_11_25);
  const list = await call(srv, "tools/list");
  assert.equal(Array.isArray(list?.result?.tools), true);
});

test("a 2026-07-28-only server requires _meta on every request", async () => {
  const srv = buildServer([REVISION_2026_07_28]);
  const bare = await call(srv, "tools/list");
  assert.equal(bare?.error?.code, INVALID_PARAMS);
});

test("removed methods answer -32601 unless older revisions are declared", async () => {
  const only2026 = buildServer([REVISION_2026_07_28]);
  for (const method of ["initialize", "ping", "logging/setLevel", "resources/subscribe"]) {
    const resp = await call(only2026, method, { _meta: STATELESS_META });
    assert.equal(resp?.error?.code, METHOD_NOT_FOUND, method);
  }
  const both = buildServer();
  const ping = await call(both, "ping", { _meta: STATELESS_META });
  assert.equal(ping?.error, undefined);
});

test("every stateless result carries resultType complete and serverInfo", async () => {
  const srv = buildServer();
  for (const [method, params] of [
    ["server/discover", {}],
    ["tools/list", {}],
    ["tools/call", { name: "status", arguments: {} }],
    ["resources/read", { uri: "docs://readme" }],
    ["prompts/get", { name: "greet" }],
  ] as const) {
    const resp = await call(srv, method, { ...params, _meta: STATELESS_META });
    assert.equal(resp?.result?.resultType, "complete", method);
    const meta = resp?.result?._meta as Record<string, unknown>;
    assert.deepEqual(meta[META_SERVER_INFO], { name: "conformance", version: "0.0.11" }, method);
  }
});

test("discover, resources/read and lists carry cache hints, defaulting to 0/private", async () => {
  const srv = buildServer();
  for (const [method, params] of [
    ["server/discover", {}],
    ["tools/list", {}],
    ["resources/list", {}],
    ["resources/templates/list", {}],
    ["prompts/list", {}],
    ["resources/read", { uri: "docs://readme" }],
  ] as const) {
    const resp = await call(srv, method, { ...params, _meta: STATELESS_META });
    assert.equal(resp?.result?.ttlMs, 0, method);
    assert.equal(resp?.result?.cacheScope, "private", method);
  }
  const hinted = new McpServer({
    name: "hinted",
    version: "1",
    cacheHints: new CacheHints(60_000, "public"),
  });
  hinted.registerResource({ uri: "docs://a", name: "a" }, () => "a");
  const read = await call(hinted, "resources/read", { uri: "docs://a", _meta: STATELESS_META });
  assert.equal(read?.result?.ttlMs, 60_000);
  assert.equal(read?.result?.cacheScope, "public");
});

test("registerTool refuses names outside 1-128 chars of [A-Za-z0-9_.-]", () => {
  const srv = new McpServer({ name: "names", version: "1" });
  for (const bad of ["has space", "slash/name", "é", "x".repeat(129)]) {
    assert.throws(() => srv.registerTool({ name: bad }, () => "x"), Error, bad);
  }
  srv.registerTool({ name: "ok.name-1_A", readOnlyHint: true }, () => "x");
  srv.registerTool({ name: "y".repeat(128), readOnlyHint: true }, () => "y");
});

function post(headers: Record<string, string>, body: unknown): Request {
  return new Request(ENDPOINT, { method: "POST", headers, body: JSON.stringify(body) });
}

const HDR_2026 = { "MCP-Protocol-Version": REVISION_2026_07_28 };

async function errorCode(resp: Response): Promise<number | undefined> {
  return ((await resp.json()) as { error?: { code: number } }).error?.code;
}

test("Streamable HTTP refuses a missing _meta field with 400 and -32602", async () => {
  const handler = new StreamableHttpHandler(buildServer());
  const resp = await handler.fetch(
    post(
      { ...HDR_2026, "Mcp-Method": "tools/list" },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/list",
        params: { _meta: { [PROTOCOL_VERSION]: REVISION_2026_07_28 } },
      },
    ),
  );
  assert.equal(resp.status, 400);
  assert.equal(await errorCode(resp), INVALID_PARAMS);

  const viaServer = await buildServer().handleHttp(
    JSON.stringify({ jsonrpc: "2.0", id: 2, method: "server/discover" }),
  );
  assert.equal(viaServer.status, 400);
});

test("Streamable HTTP validates Mcp-Method and Mcp-Name with -32020", async () => {
  const handler = new StreamableHttpHandler(buildServer());
  const callBody = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/call",
    params: { name: "status", arguments: {}, _meta: STATELESS_META },
  };
  const cases: Array<[string, Record<string, string>]> = [
    ["missing Mcp-Method", { ...HDR_2026, "Mcp-Name": "status" }],
    ["missing Mcp-Name", { ...HDR_2026, "Mcp-Method": "tools/call" }],
    ["Mcp-Name mismatch", { ...HDR_2026, "Mcp-Method": "tools/call", "Mcp-Name": "other" }],
    [
      "undecodable Mcp-Name",
      { ...HDR_2026, "Mcp-Method": "tools/call", "Mcp-Name": "=?base64?***?=" },
    ],
  ];
  for (const [label, headers] of cases) {
    const resp = await handler.fetch(post(headers, callBody));
    assert.equal(resp.status, 400, label);
    assert.equal(await errorCode(resp), HEADER_MISMATCH, label);
  }
  const ok = await handler.fetch(
    post({ ...HDR_2026, "Mcp-Method": "tools/call", "Mcp-Name": "status" }, callBody),
  );
  assert.equal(ok.status, 200);
});

test("Streamable HTTP decodes a base64 sentinel Mcp-Name before comparing", async () => {
  const srv = new McpServer({ name: "uris", version: "1" });
  const uri = "docs://café";
  srv.registerResource({ uri, name: "cafe" }, () => "menu");
  const handler = new StreamableHttpHandler(srv);
  const encoded = `=?base64?${Buffer.from(uri, "utf8").toString("base64")}?=`;
  const resp = await handler.fetch(
    post(
      { ...HDR_2026, "Mcp-Method": "resources/read", "Mcp-Name": encoded },
      {
        jsonrpc: "2.0",
        id: 1,
        method: "resources/read",
        params: { uri, _meta: STATELESS_META },
      },
    ),
  );
  assert.equal(resp.status, 200);
});

test("without an OriginGuard only a loopback Origin is accepted", async () => {
  const handler = new StreamableHttpHandler(buildServer());
  const listBody = {
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: { _meta: STATELESS_META },
  };
  const hdrs = { ...HDR_2026, "Mcp-Method": "tools/list" };
  const cases: Array<[string | undefined, number]> = [
    ["https://passmcp-origin-probe.invalid", 403],
    // A DNS-rebinding page shares its name with the Host header.
    ["https://mcp.example.com", 403],
    ["null", 403],
    ["http://localhost:5173", 200],
    ["http://127.0.0.1:8080", 200],
    [undefined, 200],
  ];
  const srv = buildServer();
  const raw = JSON.stringify(listBody);
  for (const [origin, want] of cases) {
    const headers = origin === undefined ? hdrs : { ...hdrs, Origin: origin };
    assert.equal((await handler.fetch(post(headers, listBody))).status, want, origin);
    const viaServer = await srv.handleHttp(raw, { origin, protocolVersion: REVISION_2026_07_28 });
    assert.equal(viaServer.status, want, origin);
  }
});
