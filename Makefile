LEO_FLAGS := --offline --disable-update-check --network testnet
V1 := shield_shares_test_v1 shield_stake_a_test_v1 shield_stake_b_test_v1 shield_vault_test_v1 vault_reader_test_v1
V2 := shield_shares_test_v2 shield_stake_a_test_v2 shield_stake_b_test_v2 shield_stake_c_test_v2 shield_stake_d_test_v2 shield_vault_test_v2 vault_reader_test_v2
PROGRAMS := $(V1) $(V2)
.PHONY: check build contracts test-contracts test-v2 test-web ledger ledger-v2 demo install dev

install:
	npm --prefix web ci

dev:
	npm --prefix web run dev

contracts:
	node scripts/generate-staking.mjs --check
	leo build --path contracts/vault_types $(LEO_FLAGS)
	@set -e; for program in $(PROGRAMS); do \
		leo build --path contracts/$$program $(LEO_FLAGS); \
	done

test-v2: PROGRAMS = $(V2)
test-contracts test-v2:
	node scripts/generate-staking.mjs --check
	@set -e; for program in $(PROGRAMS); do \
		leo test --path contracts/$$program $(LEO_FLAGS); \
	done

test-web:
	npm --prefix web test

ledger:
	node scripts/local-ledger.mjs --web

ledger-v2:
	node scripts/local-ledger.mjs --v2

demo:
	npm --prefix web run demo

build: contracts
	npm --prefix web run build
	npm --prefix web run demo

check: test-contracts test-web ledger ledger-v2
