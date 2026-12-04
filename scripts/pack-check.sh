#!/usr/bin/env bash
# SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
# SPDX-License-Identifier: Apache-2.0
#
# pack-check unpacks the tarball `npm publish` would upload into a scratch
# consumer project's node_modules, as npm install would (the package has
# no dependencies, so nothing else is fetched), then imports it under
# Node.js and type-checks a file against its declarations. It catches a package that only works from the
# repository: Node.js will not strip types under node_modules, so the
# published entry point must be built JavaScript.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
root="$(pwd)"
work="$(mktemp -d)"
trap 'rm -rf "${work}"' EXIT

npm pack --silent --pack-destination "${work}" > "${work}/name"
tarball="${work}/$(tail -n 1 "${work}/name")"
mkdir -p "${work}/consumer"
cd "${work}/consumer"
printf '{"name":"consumer","private":true,"type":"module"}\n' > package.json
mkdir -p node_modules/@passmcp/sdk
tar -xzf "${tarball}" -C node_modules/@passmcp/sdk --strip-components=1
node -e 'const d=require("./node_modules/@passmcp/sdk/package.json");if(Object.keys(d.dependencies??{}).length)throw new Error("pack-check assumes a package without dependencies")'

node --input-type=module -e '
import * as sdk from "@passmcp/sdk";
const srv = new sdk.McpServer({ name: "pack", version: "1" });
srv.registerTool({ name: "status", readOnlyHint: true }, () => "ok");
const out = await srv.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list",
  params: { _meta: { [sdk.META_PROTOCOL_VERSION]: sdk.REVISION_2026_07_28,
    [sdk.META_CLIENT_CAPABILITIES]: {} } } });
if (out?.result?.tools?.[0]?.name !== "status") throw new Error("packed SDK did not serve tools/list");
'

cat > consumer.ts <<'TS'
import { McpServer, type JsonRpcResponse, type Tool } from "@passmcp/sdk";
const tool: Tool = { name: "status", readOnlyHint: true };
const srv: McpServer = new McpServer({ name: "pack", version: "1" });
srv.registerTool(tool, () => "ok");
const pending: Promise<JsonRpcResponse | null> = srv.handleRequest({});
void pending;
TS
# A Node.js consumer has the Node.js types; borrow the repository's.
cat > tsconfig.json <<JSON
{
  "compilerOptions": {
    "target": "ES2023",
    "module": "NodeNext",
    "moduleResolution": "NodeNext",
    "strict": true,
    "noEmit": true,
    "types": ["node"],
    "typeRoots": ["${root}/node_modules/@types"]
  },
  "files": ["consumer.ts"]
}
JSON
"${root}/node_modules/.bin/tsc" --project tsconfig.json
echo "pack-check: $(basename "${tarball}") installs, loads and type-checks in a consumer"
