# SPDX-FileCopyrightText: 2026 Sebastien Rousseau <sebastian.rousseau@gmail.com>
# SPDX-License-Identifier: Apache-2.0

NODE ?= node
REUSE ?= reuse

.PHONY: check build test fuzz lint reuse family lockstep example
FUZZ_RUNS ?= 20000

check: build lint reuse test example

build:
	$(NODE) --no-warnings=ExperimentalWarning scripts/build.mjs

# The only packages are development ones (fast-check and what it pulls
# in), installed exactly as package-lock.json records them, with install
# scripts off.
node_modules/.package-lock.json: package-lock.json
	npm ci --ignore-scripts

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
