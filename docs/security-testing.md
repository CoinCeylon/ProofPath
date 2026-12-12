# Security Testing Report (OWASP ZAP + Burp Suite)

**Scope:** Released single-origin ProofPath PWA (`apps/web/dist`) + Coordinator API (`services/api`) + Koios chain reader forward (`/chain/koios-preprod/*`)  
**Owner:** Hansaka Jayasuriya (Coordinator & Security Testing lane)  
**Tested Revision:** `86aee90` (`main`)  
**Date:** 12–13 Dec 2026  
**Target:** `http://127.0.0.1:8787` (`WEB_DIST=apps/web/dist`, `NODE_ENV=production`)  
**Tools:**
- **OWASP ZAP 2.17.1** (`ghcr.io/zaproxy/zaproxy:stable`, `zap-baseline.py -t http://host.docker.internal:8787`)
- **Burp Suite Community Edition 2026.3.3** (Proxy + Repeater manual security checks)
- **Automated regression suite:** `services/api/src/security.test.ts`

---

## 1. Executive Summary

- **High-risk vulnerabilities found:** **0**
- **Access control, privacy scoping, SSRF, path traversal, token hygiene, and malformed-input handling:** **All passed** in Burp Suite manual testing.
- **Findings fixed in this PR:**
  1. Added defense-in-depth HTTP security headers (`Content-Security-Policy`, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, `Cross-Origin-Opener-Policy`, `Cross-Origin-Resource-Policy`, `Cross-Origin-Embedder-Policy`, conditional `Strict-Transport-Security`) and `Cache-Control: no-store` on `/api/*` and error responses in `services/api/src/app.ts`.
  2. Fixed the coordinator `resolveCase` bug noted in `docs/walkthrough-29nov.md` (`trip-20261210-7`), where resolving a rider's case updated `rider.currentHolder` without updating/clearing `rider.lastHolderActorId`.

---

## 2. OWASP ZAP Baseline Scan Findings

Scan timestamp: `Sat, 12 Dec 2026 21:43:52` · Target: `http://host.docker.internal:8787`  
Initial summary: **0 High · 3 Medium · 6 Low · 3 Informational**

| Risk | Plugin ID | Alert | Instances | Status / Disposition |
|---|---|---|---|---|
| Medium | `10038` | Content Security Policy (CSP) Header Not Set | 1 | **Fixed** — strict CSP added in `services/api/src/app.ts` (`default-src 'self'`, `script-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`, Google Fonts allowlist, `style-src-attr 'unsafe-inline'` for React progress bar styling). |
| Medium | `10020` | Missing Anti-clickjacking Header | 1 | **Fixed** — added `X-Frame-Options: DENY` and CSP `frame-ancestors 'none'`. |
| Medium | `90003` | Sub Resource Integrity Attribute Missing (`https://fonts.googleapis.com/css2?...`) | 1 | **Accepted design note** — Google Fonts dynamically serves browser-specific `@font-face` CSS per User-Agent, so a static `integrity` hash breaks across browsers; CSP strictly restricts external stylesheets to `https://fonts.googleapis.com` and fonts to `https://fonts.gstatic.com`. |
| Low | `10021` | X-Content-Type-Options Header Missing | Systemic | **Fixed** — added `X-Content-Type-Options: nosniff` on all responses (including 4xx/5xx). |
| Low | `10063` | Permissions Policy Header Not Set | 2 | **Fixed** — added `Permissions-Policy: camera=(self), microphone=(), geolocation=()` (preserves `camera=(self)` for QR handover scanning). |
| Low | `90004` | Cross-Origin-Opener-Policy Header Missing or Invalid | 1 | **Fixed** — added `Cross-Origin-Opener-Policy: same-origin`. |
| Low | `90004` | Cross-Origin-Resource-Policy Header Missing or Invalid | Systemic | **Fixed** — added `Cross-Origin-Resource-Policy: same-origin`. |
| Low | `90004` | Cross-Origin-Embedder-Policy Header Missing or Invalid | 1 | **Fixed** — added `Cross-Origin-Embedder-Policy: credentialless` (preserves cross-origin Google Fonts stylesheet loading without credentials). |
| Low | `10096` | Timestamp Disclosure - Unix (`/assets/index-1aPl2yDl.js`) | 3 | **False positive (verified)** — the 3 matched integers (`1779033703` = `0x6A09E667`, `1541459225` = `0x5BE0CD19`, `1595750129` = `0x5F1D36F1`) are standard SHA-256 / SHA-512 initial hash constants inside `Uint32Array.from([...])` in the bundled crypto library, not Unix timestamps. |
| Info | `10109` | Modern Web Application | 1 | **Expected** — React/Vite SPA shell. |
| Info | `10049` | Storable and Cacheable Content (`/assets/*`, 404 `/robots.txt`, `/sitemap.xml`) | 4 | **Hardened / Expected** — content-hashed `/assets/*` bundles intentionally use `public, max-age=31536000, immutable`; `/api/*` and 4xx/5xx responses now explicitly send `Cache-Control: no-store`. |
| Info | `10049` | Storable but Non-Cacheable Content (`/`, icons, `manifest.webmanifest`) | 4 | **Expected** — PWA shell intentionally uses `Cache-Control: no-cache` so service worker / HTML updates are always revalidated. |

---

## 3. Burp Suite Community Manual Security Tests

All 6 targeted application security tests were executed via **Burp Suite Community Repeater** against `http://127.0.0.1:8787`:

| # | Security Test | Request Sent | Observed Response | Result |
|---|---|---|---|---|
| 1 | Role spoofing | `GET /api/trips/trip-demo-1/roster` with `x-actor-id: guardian-1`, `x-role: reviewer` | `403 Forbidden` — `{"error":"role_mismatch","message":"Claimed role does not match actor registration"}` | **PASS** |
| 2 | Cross-family privacy / IDOR | `GET /api/trips/trip-demo-1/roster` with `x-actor-id: guardian-1` | `200 OK` — scoped strictly to `school-a`, `child-1`, `child-2` (`child-3`, `child-4`, `school-b` excluded) | **PASS** |
| 3a | Koios proxy SSRF | `POST /chain/koios-preprod/tip` | `404 Not Found` — `{"error":"not_found","message":"Not a chain read the app makes"}` | **PASS** |
| 3b | Static file path traversal | `GET /..%2F..%2Fpackage.json` | `404 Not Found` — `{"error":"not_found","message":"No such file"}` | **PASS** |
| 4 | Alert / secret token hygiene | `GET /api/alerts?tripId=trip-demo-1` with `x-actor-id: reviewer-1` | `200 OK` — zero `ackToken` or `token=` secret material returned | **PASS** |
| 5 | Malformed handover crash check | `POST /api/handovers` as `driver-1` with `{"offer":{"children":[null],"event":"H1","tripId":"trip-demo-1"},"ret":{}}` | `400 Bad Request` — `{"error":"malformed",...}` (no `500` crash) | **PASS** |
| 6 | HTTP response headers check | `GET /` | Missing CSP, `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy`, `Permissions-Policy`, COOP/CORP/COEP | **FINDING -> FIXED** |

---

## 4. Related Coordinator Fix Included

- **Walkthrough finding (`docs/walkthrough-29nov.md`, `trip-20261210-7`):** After `POST /api/cases/:caseId/resolve` resolved a missing-rider case to `school`, `rider.currentHolder` updated to `'school'` while `rider.lastHolderActorId` remained `'driver-1'`, rendering `"school (driver-1)"` and `"With: driver-1"` on the guardian page.
- **Fix (`services/api/src/incidents.ts`):** Added `resolveActorIdForHolder(...)` in `resolveCase` so `rider.lastHolderActorId` updates to the matching school gate actor (`gate-b`), active driver, guardian, or authorized collector — and is cleared when resolved to `'released'` or when no matching actor exists.

---

## 5. Automated Verification & Prototype Boundaries

- **Regression tests:** `services/api/src/security.test.ts` verifies all HTTP security headers (HTML, immutable assets, API JSON, 404 responses, and HTTPS `X-Forwarded-Proto` HSTS), role spoofing, cross-family IDOR, Koios SSRF, path traversal, alert secret hygiene, malformed handover rejection, and `resolveCase` `lastHolderActorId` updates.
- **Documented testnet prototype boundaries:**
  - Read endpoints accept `x-actor-id` demo headers for local/staging role switching; all state-changing custody handovers, gate batches, plan edits, route closes, and case resolutions require verified **Ed25519** signatures from active enrolled keys (`fixtures/keys.json` / phone PIN-encrypted keys).
  - Public Cardano Preprod seal transactions carry only salted child commitments (`saltedRef`), Merkle roots, and gate batch timestamps — never child names, grades, or guardian contact details.
