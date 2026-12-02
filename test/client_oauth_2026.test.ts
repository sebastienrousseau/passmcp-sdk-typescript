// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import * as sdk from "@passmcp/sdk";
import {
  type JsonRpcRequest,
  McpClient,
  McpServer,
  OAuthError,
  REVISION_2026_07_28,
  StreamableHttpHandler,
  validateAuthorizationServerMetadata,
} from "@passmcp/sdk";

const PROTOCOL_VERSION = "io.modelcontextprotocol/protocolVersion";
const CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";

function demoServer(): McpServer {
  const srv = new McpServer({ name: "client-side", version: "1" });
  srv.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
  srv.registerResource({ uri: "docs://café", name: "cafe" }, () => "menu");
  return srv;
}

test("McpClient sends protocolVersion and clientCapabilities in every request _meta", async () => {
  const srv = demoServer();
  const seen: JsonRpcRequest[] = [];
  const client = new McpClient(async (req) => {
    seen.push(req);
    return srv.handleRequest(req);
  });
  const disc = await client.discover();
  assert.equal(disc.protocolVersion, REVISION_2026_07_28);
  await client.callTool("status");
  for (const req of seen) {
    const meta = req.params?._meta as Record<string, unknown> | undefined;
    assert.equal(meta?.[PROTOCOL_VERSION], REVISION_2026_07_28, req.method);
    assert.deepEqual(meta?.[CLIENT_CAPABILITIES], {}, req.method);
  }
});
