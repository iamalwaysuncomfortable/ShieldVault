LEO_FLAGS := --offline --disable-update-check --network testnet
PROGRAMS := shield_shares stake_a stake_b shield_vault vault_reader
.PHONY: check build contracts test-contracts ledger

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

ledger:
	node scripts/local-ledger.mjs

build: contracts

check: test-contracts ledger
