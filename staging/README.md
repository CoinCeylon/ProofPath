# Hosting ProofPath on a fixed address

Runs the coordinator on one Windows PC and puts it behind a Cloudflare Tunnel. The coordinator serves the app, `/api` and the chain reader (`/chain/koios-preprod`) on one port, and the tunnel gives it a stable `https://` address, which phones need for the camera, the signing key, offline mode and push.

To try ProofPath without any of this, use the quick setup in [docs/walkthrough.md](../docs/walkthrough.md).

> [!WARNING]
> This is for demos with the made-up test accounts only. The API identifies an account by the id the app sends, and the demo issuer keys are public in `fixtures/keys.json`, so anyone who knows the address can read the demo data and approve devices. Never put real people's data on it.

## Once: the tunnel

1. Add a domain to Cloudflare.
2. In Cloudflare, go to Zero Trust → Networks → Tunnels and create a tunnel. Give it one public hostname (for example `proofpath.example.com`) that points to `http://127.0.0.1:8787`.
3. Save its run token outside the repo, for example in `%USERPROFILE%\.cloudflared\proofpath.token`, readable only by your Windows user. If it leaks, rotate it in the dashboard.
4. Install `cloudflared` (2025.4.0 or later, for `--token-file`): `winget install --id Cloudflare.cloudflared`.

Then run the tunnel in its own terminal and leave it open:

```powershell
cloudflared tunnel run --token-file $env:USERPROFILE\.cloudflared\proofpath.token
```

## Once: `.env`

Copy `.env.example` to `.env` and fill in:

| Setting | Value |
|---|---|
| `PUBLIC_ORIGIN` | The tunnel's `https://` address |
| `HOST` | `127.0.0.1`: only the tunnel reaches the coordinator, which speaks plain HTTP |
| `STORE_SECRET` | A random 32-byte hex secret. It encrypts the trip store |
| `PASS_PROOF_CHAIN` | `live` for real Midnight proofs (needs the proof server in Docker and a funded wallet, see `contracts/compact/README.md`). Leave it out to use the compiled contract in memory |
| `VAPID_*`, `SMS_*` | Real push and SMS. The **Checks** tab in Developer mode lists what's still missing |
| `RESET_CODE` | Optional. A code of 12 characters or more that turns on **Reset Server** in Developer mode. Leave it out to keep it off |

## Each time: start it

Make a fresh trip with `node --import tsx staging/dated-seed.ts` and put the two lines it prints in `.env`. Then:

```powershell
.\staging\start.ps1
```

It refuses uncommitted changes, checks `.env` without printing any values, starts the proof server if `PASS_PROOF_CHAIN=live`, runs the tests, builds the app, starts the coordinator in the background, and waits until it answers locally and at `PUBLIC_ORIGIN`. The log is `staging/coordinator.log`. With real Midnight proofs, the wallet syncs for about an hour before collector passes work; everything else works straight away.

To run the same trip again, open Developer mode, choose **Reset Server** and type the `RESET_CODE`: every handover, case and linked phone is cleared, with no restart. Then **Reset This Phone** on each phone. Once the trip has a collector pass or a seal, it can't be run again on chain, so the reset refuses: make a new trip instead.

To stop it:

```powershell
.\staging\start.ps1 -Stop
```

The site is only up while the PC is on and awake. Accounts and handovers are kept in the store file, so they survive a restart with the same `.env`.
