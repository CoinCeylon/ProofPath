# Cardano contracts (Aiken)

On-chain code for Cardano testnet. Owner: Janitha.

| Validator / policy | Plan day | Purpose |
|---|---|---|
| Credential registry (issuer mint, day credential, burn, school approval) | 26 Nov adapter, 28 Nov deploy | Driver and staff device keys, each checked against its own issuer. |
| Trip-seal validator | 27 Nov draft, 28 Nov deploy | Checks domain-separated gate roots from distinct driver and staff keys and records `Complete`, `Discrepancy` or `Incomplete`. |

### Credential registry (in progress)

| Piece | File | Status |
|---|---|---|
| Registry types and credential rules | `lib/proofpath/registry.ak` | Done |
| Credential minting policy, one per issuer | `validators/credential.ak` | Done (17 tests) |
| School approval tokens, under the same school policy | `validators/credential.ak` | Done (8 tests) |
| Registry address validator (credentials leave only by burning) | `validators/registry.ak` | Done (7 tests) |
| Read helper for the trip-seal validator | | Next |

The registry address is the `registry_address` validator's script address. It needs no parameters, so its hash is fixed by the code. A registry output can be spent only if none of its tokens reach any output of that transaction, which means they were burned. Changing a credential means burning it and minting a new one.

Apply `credential` to the issuer's key hash (`blake2b_224` of the same Ed25519 key that signs its registry actions), its kind (`Operator` or `School`) and the `registry_address` script hash to get that issuer's policy id. A credential is one token named by the device's 32-byte public key, locked at the registry address with a `CredentialDatum { role, device_key, expires_at }`. A school approves an operator with a token under the school's policy named by the operator's policy id, with an `ApprovalDatum { operator_policy }`; burning it removes the approval.

Two rules are kept off chain, by the coordinator and the registry adapter, because each policy only sees its own transaction and can't cheaply search the registry: a key holds only one credential across all issuers, and a school approves an operator only once.

## Setup

Pinned versions (also set in `aiken.toml`):

| Tool | Version |
|---|---|
| Aiken compiler | v1.1.24 |
| Aiken stdlib | v4.0.0 |
| Plutus | v3 |

Install the pinned compiler on Windows (PowerShell):

```powershell
powershell -ExecutionPolicy ByPass -c "irm https://github.com/aiken-lang/aiken/releases/download/v1.1.24/aiken-installer.ps1 | iex"
```

Open a new terminal afterwards so the updated PATH is picked up, then from this folder:

```sh
aiken --version   # aiken v1.1.24
aiken check       # type-check and run tests
aiken build       # writes plutus.json (git-ignored)
```


