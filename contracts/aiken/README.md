# Cardano contracts (Aiken)

On-chain code for Cardano testnet. Owner: Janitha.

| Validator / policy | Plan day | Purpose |
|---|---|---|
| Credential registry (issuer mint, day credential, burn, school approval) | 26 Nov adapter, 28 Nov deploy | Driver and staff device keys, each checked against its own issuer. |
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

`validators/placeholder.ak` is the generated starter and is replaced by the registry and trip-seal validators.
