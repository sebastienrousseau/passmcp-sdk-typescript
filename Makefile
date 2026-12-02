# SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
# SPDX-License-Identifier: Apache-2.0

NODE ?= node
REUSE ?= reuse

.PHONY: check build typecheck docs-check test fuzz lint reuse family lockstep example
FUZZ_RUNS ?= 20000

check: build lint typecheck docs-check reuse test example

build:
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

test: node_modules/.package-lock.json
	$(NODE) --test test/*.test.ts

# A longer run of the fast-check properties in test/fuzz.test.ts.
fuzz: node_modules/.package-lock.json
	FUZZ_RUNS=$(FUZZ_RUNS) $(NODE) --test test/fuzz.test.ts

lint:
	$(NODE) scripts/lint.mjs

reuse:
	$(REUSE) lint

family:
	./scripts/family.sh

lockstep:
	./scripts/lockstep.sh

example:
	$(NODE) examples/quickstart.ts
