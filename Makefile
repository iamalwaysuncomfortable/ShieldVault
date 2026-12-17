LEO_FLAGS := --offline --disable-update-check --network testnet
PROGRAMS := shield_shares_test_v1 shield_stake_a_test_v1 shield_stake_b_test_v1 shield_vault_test_v1 vault_reader_test_v1
.PHONY: check build contracts test-contracts test-web ledger demo install dev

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

test-contracts:
	node scripts/generate-staking.mjs --check
	@set -e; for program in $(PROGRAMS); do \
		leo test --path contracts/$$program $(LEO_FLAGS); \
	done

test-web:
	npm --prefix web test

ledger:
	node scripts/local-ledger.mjs --web

demo:
	npm --prefix web run demo

build: contracts
	npm --prefix web run build
	npm --prefix web run demo

check: test-contracts test-web ledger
