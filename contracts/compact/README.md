# Midnight contract (Compact)

The one-time collector credential on Midnight Preprod. Owner: Janitha.

The collector proves: "I know the secret for a credential committed in the authorised-collector set of this trip's current plan version, and the one-time tag derived from my secret, this trip and this plan version has not been used."

| Piece | Plan day |
|---|---|
| Plan and pass commitments, one-time tag circuit, deploy to Preprod | 26 Nov |
| Confirmation worker, proof preparation, ready pass | 27 Nov |

## Setup

Pinned to Midnight's Preprod support matrix (ledger 9, checked 25 Nov 2026):

| Tool | Version |
|---|---|
| Compact devtools (`compact`) | 0.5.3 |
| Compact toolchain (`compact compile`) | 0.36.1 |
| Proof server image | `midnightntwrk/proof-server:9.0.2` |
| Network | Preprod |

Compact supports Linux and macOS only, so on Windows run it in WSL:

```sh
curl --proto '=https' --tlsv1.2 -LsSf https://github.com/midnightntwrk/compact/releases/latest/download/compact-installer.sh | sh
source ~/.bashrc
compact update 0.36.1        # pin the toolchain; a bare `compact update` may pick a version Preprod doesn't run
compact compile --version    # 0.36.1
```

The proof server runs in Docker next to the coordinator and needs several GB of RAM. It has no authentication, so bind it to localhost only:

```powershell
docker run -d --name proof-server -p 127.0.0.1:6300:6300 midnightntwrk/proof-server:9.0.2
curl.exe http://localhost:6300/version   # 9.0.2
```

After a reboot, start it again with `docker start proof-server`.

Contract address (Preprod): _not yet deployed_
