# Staging on this PC (Cloudflare Tunnel)

The staging origin for the 29 Nov release: the coordinator runs on this PC and serves the app, `/api` and the chain reader (`/chain/koios-preprod`) on one port. A Cloudflare Tunnel gives it a stable HTTPS address on a subdomain, so phones get a secure origin for the service worker, push and the camera. The portfolio on the main domain stays on GitHub Pages.

Staging is only up while this PC is on and awake. Set Windows power settings so it doesn't sleep while plugged in.

## Once: the domain on Cloudflare

1. Sign up at Cloudflare (free plan) and add the domain. Cloudflare scans the existing DNS records.
2. Before changing anything at the registrar, check the GitHub Pages records are there and set to **DNS only** (grey cloud, not proxied), or GitHub's HTTPS for the portfolio can break:
   - `A` on the main domain to `185.199.108.153`, `185.199.109.153`, `185.199.110.153` and `185.199.111.153`
   - `CNAME` `www` to `<username>.github.io`
   - anything else the domain uses (mail records, verification TXT records)
3. At the registrar, switch the nameservers to the two Cloudflare gives you. Wait until Cloudflare shows the domain as active, then check the portfolio still loads over HTTPS.

## Once: the tunnel

```powershell
winget install --id Cloudflare.cloudflared
cloudflared tunnel login
cloudflared tunnel create proofpath-staging
cloudflared tunnel route dns proofpath-staging proofpath.yourdomain.com
```

`login` opens the browser to pick the domain. `create` writes the tunnel's credentials to `%USERPROFILE%\.cloudflared\<tunnel id>.json`; keep that file private and out of the repo. `route dns` adds the `proofpath` record on Cloudflare.

Copy `staging/cloudflared.example.yml` to `%USERPROFILE%\.cloudflared\config.yml` and fill in the credentials path and the hostname. Then either run the tunnel in a terminal:

```powershell
cloudflared tunnel run proofpath-staging
```

or install it as a Windows service once, from an administrator PowerShell, so it starts with the PC:

```powershell
cloudflared service install
```

## Once: `.env`

| Setting | For staging |
|---|---|
| `PUBLIC_ORIGIN` | `https://proofpath.yourdomain.com` |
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
