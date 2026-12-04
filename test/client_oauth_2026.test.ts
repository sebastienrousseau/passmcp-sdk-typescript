// SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
// SPDX-License-Identifier: Apache-2.0

import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type JsonRpcRequest,
  McpClient,
  McpServer,
  OAuthError,
  REVISION_2026_07_28,
  StreamableHttpHandler,
  validateAuthorizationResponseIssuer as check,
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

test("HttpClientTransport mirrors Mcp-Name, base64-encoding unsafe values", async () => {
  const handler = new StreamableHttpHandler(demoServer());
  const names: Array<string | null> = [];
  const client = McpClient.fromHttp("https://mcp.example.com/mcp", {
    protocolVersion: REVISION_2026_07_28,
    fetchFn: async (input, init) => {
      const req = input instanceof Request ? input : new Request(input, init);
      names.push(req.headers.get("Mcp-Name"));
      return handler.fetch(req);
    },
  });
  const out = await client.callTool("status");
  assert.equal(out.resultType, "complete");
  const read = await client.readResource("docs://café");
  assert.equal(Array.isArray(read.contents), true);
  const encoded = `=?base64?${Buffer.from("docs://café", "utf8").toString("base64")}?=`;
  assert.deepEqual(names.slice(-2), ["status", encoded]);
});

const AS_DOC = {
  issuer: "https://auth.example.com/tenant",
  authorization_endpoint: "https://auth.example.com/tenant/authorize",
  token_endpoint: "https://auth.example.com/tenant/token",
  code_challenge_methods_supported: ["S256"],
};

test("Authorization Server Metadata issuer is compared exactly (RFC 8414 3.3)", () => {
  validateAuthorizationServerMetadata(AS_DOC, "https://auth.example.com/tenant");
  for (const expected of ["https://auth.example.com/tenant/", "https://AUTH.example.com/tenant"]) {
    assert.throws(() => validateAuthorizationServerMetadata(AS_DOC, expected), OAuthError);
  }
  assert.throws(
    () =>
      validateAuthorizationServerMetadata(
        { ...AS_DOC, issuer: "https://auth.example.com/tenant/" },
        "https://auth.example.com/tenant",
      ),
    OAuthError,
  );
});

test("RFC 9207 iss in the authorization response is checked exactly", () => {
  const advertised = validateAuthorizationServerMetadata({
    ...AS_DOC,
    authorization_response_iss_parameter_supported: true,
  });
  assert.equal(advertised.authorizationResponseIssParameterSupported, true);
  check("https://auth.example.com/tenant", advertised);
  for (const bad of ["https://auth.example.com/tenant/", "https://Auth.example.com/tenant"]) {
    assert.throws(() => check(bad, advertised), OAuthError, bad);
  }
  assert.throws(() => check(undefined, advertised), OAuthError);
  assert.throws(() => check(null, advertised), OAuthError);

  const silent = validateAuthorizationServerMetadata(AS_DOC);
  assert.equal(silent.authorizationResponseIssParameterSupported, false);
  check(undefined, silent);
  assert.throws(() => check("https://evil.example.com", silent), OAuthError);
});
