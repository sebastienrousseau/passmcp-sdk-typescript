// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

// Era selection on a dual-era server (2026-07-28 versioning, Backward
// Compatibility): only an initialize opens a handshake-era conversation;
// any other request must carry the stateless _meta, and on Streamable HTTP
// the MCP-Protocol-Version header must be present, supported and agree
// with _meta.

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HEADER_MISMATCH,
  INVALID_PARAMS,
  McpClient,
  McpServer,
  REVISION_2025_11_25,
  REVISION_2026_07_28,
  StreamableHttpHandler,
  UNSUPPORTED_PROTOCOL_VERSION,
} from "@passmcp/sdk";

const PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const STATELESS_META = { [PROTOCOL_VERSION]: REVISION_2026_07_28, [CLIENT_CAPABILITIES]: {} };
const ENDPOINT = "https://mcp.example.com/mcp";
const INIT_PARAMS = {
  protocolVersion: REVISION_2025_11_25,
  capabilities: {},
  clientInfo: { name: "legacy", version: "1" },
};

function buildServer(): McpServer {
  const srv = new McpServer({ name: "era", version: "0.0.11" });
  srv.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
  return srv;
}

function rpc(id: number, method: string, params?: Record<string, unknown>): string {
  return JSON.stringify({ jsonrpc: "2.0", id, method, ...(params ? { params } : {}) });
}

function post(headers: Record<string, string>, body: string): Request {
  return new Request(ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...headers },
    body,
  });
}

async function errorOf(resp: Response): Promise<{ code?: number; data?: unknown }> {
  return ((await resp.json()) as { error?: { code: number; data?: unknown } }).error ?? {};
}

test("a bare request before initialize is not served as handshake-era", async () => {
  const srv = buildServer();
  const bare = JSON.parse((await srv.handleJson(rpc(1, "tools/list"))) ?? "{}");
  assert.equal(bare.error?.code, INVALID_PARAMS);

  const init = JSON.parse((await srv.handleJson(rpc(2, "initialize", INIT_PARAMS))) ?? "{}");
  assert.equal(init.result?.protocolVersion, REVISION_2025_11_25);
  const after = JSON.parse((await srv.handleJson(rpc(3, "tools/list"))) ?? "{}");
  assert.equal(Array.isArray(after.result?.tools), true);
  assert.equal(after.result?.resultType, undefined);
});

test("an unsupported _meta protocol version is refused with -32022", async () => {
  const srv = buildServer();
  const resp = await srv.handleRequest({
    jsonrpc: "2.0",
    id: 1,
    method: "tools/list",
    params: { _meta: { ...STATELESS_META, [PROTOCOL_VERSION]: "1999-01-01" } },
  });
  assert.equal(resp?.error?.code, UNSUPPORTED_PROTOCOL_VERSION);
  assert.deepEqual(resp?.error?.data, {
    supported: [...srv.supportedVersions],
    requested: "1999-01-01",
  });
});

test("Streamable HTTP requires MCP-Protocol-Version except on initialize", async () => {
  const handler = new StreamableHttpHandler(buildServer());
  const missing = await handler.fetch(post({}, rpc(1, "tools/list", { _meta: STATELESS_META })));
  assert.equal(missing.status, 400);
  assert.equal((await errorOf(missing)).code, HEADER_MISMATCH);

  const init = await handler.fetch(post({}, rpc(2, "initialize", INIT_PARAMS)));
  assert.equal(init.status, 200);

  const legacy = await handler.fetch(
    post({ "MCP-Protocol-Version": REVISION_2025_11_25 }, rpc(3, "tools/list")),
  );
  assert.equal(legacy.status, 200);
  const legacyBody = (await legacy.json()) as { result?: Record<string, unknown> };
  assert.equal(Array.isArray(legacyBody.result?.tools), true);
});

test("Streamable HTTP refuses an unsupported MCP-Protocol-Version with -32022", async () => {
  const srv = buildServer();
  const handler = new StreamableHttpHandler(srv);
  const resp = await handler.fetch(
    post({ "MCP-Protocol-Version": "1999-01-01" }, rpc(1, "tools/list")),
  );
  assert.equal(resp.status, 400);
  assert.deepEqual(await errorOf(resp), {
    code: UNSUPPORTED_PROTOCOL_VERSION,
    message: "Unsupported protocol version",
    data: { supported: [...srv.supportedVersions], requested: "1999-01-01" },
  });
});

test("Streamable HTTP refuses a header that disagrees with _meta", async () => {
  const handler = new StreamableHttpHandler(buildServer());
  const resp = await handler.fetch(
    post(
      { "MCP-Protocol-Version": REVISION_2025_11_25 },
      rpc(1, "tools/list", { _meta: STATELESS_META }),
    ),
  );
  assert.equal(resp.status, 400);
  assert.equal((await errorOf(resp)).code, HEADER_MISMATCH);
});

test("McpServer.handleHttp applies the same version-header rules", async () => {
  const srv = buildServer();
  const missing = await srv.handleHttp(rpc(1, "tools/list", { _meta: STATELESS_META }));
  assert.equal(missing.status, 400);
  assert.equal(JSON.parse(missing.body ?? "{}").error?.code, HEADER_MISMATCH);

  const ok = await srv.handleHttp(rpc(2, "tools/list", { _meta: STATELESS_META }), {
    protocolVersion: REVISION_2026_07_28,
  });
  assert.equal(ok.status, 200);

  const legacyBare = await srv.handleHttp(rpc(3, "tools/list"), {
    protocolVersion: REVISION_2025_11_25,
  });
  assert.equal(legacyBare.status, 200);
});

test("the HTTP client speaks the revision initialize negotiated", async () => {
  const legacyOnly = new McpServer({ name: "old", version: "1", revision: REVISION_2025_11_25 });
  legacyOnly.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
  const handler = new StreamableHttpHandler(legacyOnly);
  const sent: Array<{ version: string | null; method: string | null; body: string }> = [];
  const client = McpClient.fromHttp(ENDPOINT, {
    fetchFn: async (input, init) => {
      const req = new Request(input, init);
      sent.push({
        version: req.headers.get("MCP-Protocol-Version"),
        method: req.headers.get("MCP-Method"),
        body: await req.clone().text(),
      });
      return handler.fetch(req);
    },
  });
  await client.discover();
  assert.equal((await client.listTools()).length, 1);
  const last = sent[sent.length - 1];
  assert.equal(last.version, REVISION_2025_11_25);
  assert.equal(last.method, null);
  assert.equal(last.body.includes(PROTOCOL_VERSION), false);
});
