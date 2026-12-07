# Staging on this PC (Cloudflare Tunnel)

The staging origin for the 29 Nov release: the coordinator runs on this PC and serves the app, `/api` and the chain reader (`/chain/koios-preprod`) on one port. A Cloudflare Tunnel gives it a stable HTTPS address on a subdomain, so phones get a secure origin for the service worker, push and the camera. The portfolio on the main domain stays on GitHub Pages.

Staging is only up while this PC is on and awake. Set Windows power settings so it doesn't sleep while plugged in.

## Once: the domain on Cloudflare (done 8 Dec)

`janithaillankoon.dev` is a zone on Cloudflare's free plan. Its records were copied from Name.com and checked identical on both nameservers: the four GitHub Pages `A` records and `www` → `janithaillankoon.github.io`, all **DNS only** (grey cloud, so GitHub's HTTPS for the portfolio keeps working), and the Google site verification `TXT` record. The domain becomes active once the nameservers at Name.com are `millie.ns.cloudflare.com` and `peter.ns.cloudflare.com`. Then check the portfolio still loads over HTTPS.

## Once: the tunnel (done 8 Dec)

The tunnel `proofpath-staging` is managed from Cloudflare (Zero Trust → Networks → Tunnels), not from a local config file. Its one route sends `proofpath.janithaillankoon.dev` to `http://127.0.0.1:8787` and refuses every other hostname with 404. The proxied `proofpath` CNAME points at the tunnel. Its run token is in `%USERPROFILE%\.cloudflared\proofpath-staging.token`, readable only by this Windows user; keep it out of the repo. If it leaks, rotate it in the dashboard.

Install `cloudflared` once (2025.4.0 or later, for `--token-file`):

```powershell
winget install --id Cloudflare.cloudflared
```

Then run the tunnel in a terminal and leave it open while staging is up:

```powershell
cloudflared tunnel run --token-file $env:USERPROFILE\.cloudflared\proofpath-staging.token
```

To start it with the PC instead, install it as a Windows service from an administrator PowerShell with `cloudflared service install <token>`; the service stores the token itself.

## Once: `.env`

| Setting | For staging |
|---|---|
| `PUBLIC_ORIGIN` | `https://proofpath.janithaillankoon.dev` |
| `HOST` | `127.0.0.1`: only the tunnel reaches the coordinator, which speaks plain HTTP |
| `STORE_SECRET` | a random 32-byte hex secret |
| `PASS_PROOF_CHAIN` | `live` for real Midnight pass proofs (needs the proof server in Docker and a funded wallet, see `contracts/compact/README.md`); leave it unset for the labelled local adapter |
| `VAPID_*`, `SMS_*` | real push and SMS; the Phone Checks page lists what's still missing |

## Each time: start staging

```powershell
.\staging\start.ps1
```

It refuses uncommitted changes (staging runs a named revision), checks `.env` without printing values, starts the proof server if `PASS_PROOF_CHAIN=live`, runs the tests, builds the app, starts the coordinator in the background and waits for `/api/health` locally and at `PUBLIC_ORIGIN`. The log is `staging/coordinator.log`. With `PASS_PROOF_CHAIN=live` the wallet syncs for about an hour before pass proofs answer.

```powershell
.\staging\start.ps1 -Stop
```

stops the coordinator it started.
