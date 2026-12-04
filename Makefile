# SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastienrousseau@users.noreply.github.com>
# SPDX-License-Identifier: Apache-2.0

NODE ?= node
REUSE ?= reuse

.PHONY: check build typecheck docs-check pack-check test fuzz lint reuse family lockstep example
FUZZ_RUNS ?= 20000

check: build lint typecheck docs-check reuse test example pack-check

# dist/: the ESM modules and type declarations the npm package ships.
build: node_modules/.package-lock.json
	$(NODE) --no-warnings=ExperimentalWarning scripts/build.mjs

# The only packages are development ones (fast-check, TypeScript and the
# Node.js types), installed exactly as package-lock.json records them,
# with install scripts off.
node_modules/.package-lock.json: package-lock.json
	npm ci --ignore-scripts

# Strict type check of src, test and examples (tsconfig.json), no output.
typecheck: node_modules/.package-lock.json
	npx --no-install tsc --project tsconfig.json

# Every public symbol in src/ carries a TSDoc comment.
docs-check:
	$(NODE) scripts/docs-check.mjs

# Tests and examples import the package by name; the "source" export
# condition points that at src/ instead of the built dist/.
test: node_modules/.package-lock.json
	$(NODE) --conditions=source --test test/*.test.ts

# A longer run of the fast-check properties in test/fuzz.test.ts.
fuzz: node_modules/.package-lock.json
	FUZZ_RUNS=$(FUZZ_RUNS) $(NODE) --conditions=source --test test/fuzz.test.ts

lint:
	$(NODE) scripts/lint.mjs

reuse:
	$(REUSE) lint

family:
	./scripts/family.sh

lockstep:
	./scripts/lockstep.sh

example:
	$(NODE) --conditions=source examples/quickstart.ts

# The tarball npm would publish installs, loads and type-checks in a
# scratch consumer project.
pack-check: build
	./scripts/pack-check.sh
