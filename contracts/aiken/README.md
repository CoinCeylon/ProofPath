# Cardano contracts (Aiken)

On-chain code for Cardano testnet. Owner: Janitha.

| Validator / policy | Plan day | Purpose |
|---|---|---|
| Credential registry (issuer mint, day credential, burn, school approval) | 26 Nov adapter, 28 Nov deploy | Driver and staff device keys, each checked against its own issuer. |

### Credential registry (in progress)

| Piece | File | Status |
|---|---|---|
| Registry types and credential rules | `lib/proofpath/registry.ak` | Done |
| Credential minting policy, one per issuer | `validators/credential.ak` | Done (17 tests) |
| School approval tokens | | Next |
| Registry address validator (credentials leave only by burning) | | Planned |
| Read helper for the trip-seal validator | | Planned |

Apply `credential` to the issuer's key hash (`blake2b_224` of the same Ed25519 key that signs its registry actions), its kind (`Operator` or `School`) and the registry script hash to get that issuer's policy id. A credential is one token named by the device's 32-byte public key, locked at the registry address with a `CredentialDatum { role, device_key, expires_at }`.

One rule is kept off chain, by the coordinator and the registry adapter: a key holds only one credential across all issuers. Each policy only sees its own tokens, so the chain can't check that cheaply.
| Trip-seal validator | 27 Nov draft, 28 Nov deploy | Checks domain-separated gate roots from distinct driver and staff keys and records `Complete`, `Discrepancy` or `Incomplete`. |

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


