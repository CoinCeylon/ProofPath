![ProofPath: a school van drives along the P of the logo, and each of the day's four handovers turns from a QR code into a check](assets/proofpath-banner.gif)

# ProofPath

**Every handover of a child on the school run, confirmed by both adults and kept in a record nobody can quietly change.**

A UniHack 2026 project by team **404 Braincells**, Edith Cowan University Sri Lanka. Built on **Cardano** and **Midnight**, on test networks only, with made-up data.

## Demo video

<a href="https://www.youtube.com/watch?v=05F5SR11Kfs"><img src="assets/demo-video-thumbnail.jpg" alt="Watch the ProofPath demo video on YouTube: who has the child right now?" width="640"></a>

Click the picture to watch it on YouTube: <https://www.youtube.com/watch?v=05F5SR11Kfs>

## Contents

- [Project overview](#project-overview): the problem and our solution
- [Key features](#key-features)
- [Screenshots](#screenshots)
- [Who it's for](#who-its-for)
- [Technical overview](#technical-overview): [how Cardano and Midnight are used](#how-cardano-and-midnight-are-used), [technologies](#technologies)
- [What's built](#whats-built): [see it on chain](#see-it-on-chain)
- [Viability and sustainability](#viability-and-sustainability)
- [Set up and test it](#set-up-and-test-it): [install and start](#1-install-and-start), [run the tests](#5-run-the-automated-tests), [if something doesn't work](#if-something-doesnt-work)
- [What's in this repository](#whats-in-this-repository)
- [Documents](#documents)
- [What it doesn't do](#what-it-doesnt-do)
- [Team](#team) · [Licence](#licence)

## Project overview

### The problem

A Sri Lankan school child can change hands four times a day: parent → van driver → school → van driver → parent. Today that's confirmed by word of mouth, phone calls and WhatsApp.

GPS shows where the van is. It doesn't show **who has the child**. When something goes wrong, the driver, the school and the family each have their own story, and nobody has a record the others trust.

### Our solution

1. The adult **receiving** the child shows a QR code on their phone. It expires after 30 seconds.
2. The adult **handing over** scans it, checks the children's names and confirms.
3. Their phone shows a code back, and the first phone scans it.

Both phones have now signed the same handover, and each keeps its own copy. At the school gate, staff do this once for the whole van, and both sides tick the children they can see.

| Handover | From | To |
|---|---|---|
| Morning pickup | Parent | Driver |
| School arrival | Driver | Gate staff |
| Afternoon pickup | Gate staff | Driver |
| Home drop-off | Driver | Parent, or someone they've approved |

## Key features

- **Two-phone handovers.** Both adults sign with keys that never leave their phones. A code expires after 30 seconds, so they have to be together.
- **One check for the whole van.** At the gate, staff and driver each tick the children they can see. If the lists differ, the child stays with whoever had them and a case opens for the school's safeguarding lead.
- **Nobody left on the van.** The driver can't finish the route while a child is still on board.
- **One-time collector passes.** A parent can let someone else collect their child. A screenshot, a second use or an out-of-date pass is refused.
- **Works offline.** Handovers are signed without signal and sent later.
- **A record nobody can edit.** Each day is sealed on Cardano, and a parent's phone can check that their child's handovers are in it.
- **English and Sinhala**, in the phone's browser, with nothing to install.

## Screenshots

On a phone, with the made-up demo data.

<p>
  <img src="assets/screenshots/welcome.jpg" width="160" alt="Welcome screen: choose Families and Staff or Developer">
  <img src="assets/screenshots/parent.jpg" width="160" alt="Parent's page: where both children are right now and the day's steps">
  <img src="assets/screenshots/driver.jpg" width="160" alt="Driver's route: the first home stop and its two children">
  <img src="assets/screenshots/driver-code.jpg" width="160" alt="Driver's handover code for the parent to scan">
  <img src="assets/screenshots/parent-sinhala.jpg" width="160" alt="Parent's page in Sinhala">
</p>

## Who it's for

| Who | What they get |
|---|---|
| **Parents** | They know who has their child, and can let someone else collect them safely |
| **Van drivers and operators** | Protection from unfair blame, and a record that helps win customers |
| **School gate staff** | One quick check for a whole van instead of calls and paper lists |
| **School safeguarding leads** | A clear history when something goes wrong |

## Technical overview

### How Cardano and Midnight are used

A normal database could store these signatures. What it can't offer is an owner that the school, the van operator and the family all trust.

```mermaid
flowchart LR
  A["Phones<br/>sign each handover"] --> B["Coordinator<br/>live status, alarms, offline sync"]
  B -->|"one seal a day"| C["Cardano<br/>approved phones and daily outcome"]
  B -->|"one-time passes"| D["Midnight<br/>private proof of permission to collect"]
  C -->|"read back by the parent's phone"| A
```

- **Cardano (public)** holds the list of approved driver and gate phones, and one permanent seal per trip per day. The contract checks the phones' signatures itself and works out whether the day was `Complete`, `Incomplete` or had a `Discrepancy`. Our server can't choose the outcome.
- **Midnight (private)** lets a collector prove they're allowed to collect a child without revealing who they are. Each pass works once.
- **Neither is needed at the school gate.** Handovers are confirmed straight away by the coordinator, and the chains are used around them.

No names, children or home stops go on either chain. School gate times do, for now. See [known gaps](docs/threat-model.md#known-gaps-in-the-prototype).

### Technologies

| Part | Built with |
|---|---|
| App | React, TypeScript, Vite, as a web app that installs from the browser and works offline |
| Coordinator | Node.js, TypeScript, Fastify, with an encrypted store |
| Signing | Ed25519 keys made on each phone, encrypted with the user's PIN |
| Cardano | Aiken (Plutus V3) contracts, Lucid Evolution, on Preprod |
| Midnight | Compact contract, Midnight.js, zero-knowledge proofs, on Preprod |

## What's built

| Part | Status |
|---|---|
| App for parents, drivers, gate staff, collectors and safeguarding leads | ✅ Working |
| Two-phone handovers, school gate lists, offline sync | ✅ Working |
| Cases, end-of-route check, alarms inside the app | ✅ Working |
| Approved-phone registry and daily seals on Cardano | ✅ Live on Preprod |
| One-time collector passes on Midnight | ✅ Live on Preprod |
| SMS alerts and SMS code fallback | 🟡 Built, simulated by default. Not yet used with real messages |
| Push notifications | 🟡 The server can send them, but the app doesn't sign phones up yet |
| Automated phone calls for unanswered alarms | 🟡 Simulated |
| Operator safety-record proof, cross-chain attestation | ⬜ Designed, not built |

### See it on chain

| What | Where |
|---|---|
| A full day through the coordinator, sealed `Complete` | [Cardano transaction](https://preprod.cardanoscan.io/transaction/836ae250bfb6050e1300ac6d2d55d49d8e30eee7a88ddc3a14f8aed3e19cac88) |
| Three trips sealed together, one with each outcome | [Cardano transaction](https://preprod.cardanoscan.io/transaction/56450ae42331a57602c7b8d2bea444541ebe7f37fd849a8583762a5838d004ff) |
| Collector contract on Midnight Preprod | `a0d469a4e49bcebe806ff05a3e040d4a93dd40655316584d9b93a03112ac8ddb` |
| The five Midnight transactions, as its indexer reports them | [preprod-receipts.json](contracts/compact/preprod-receipts.json) |

## Viability and sustainability

- **Who pays:** van operators first, with a monthly fee per van, because a record parents can trust helps them win customers. Schools and optional parent extras come after. We still need to test this with real operators.
- **How it spreads:** start with one school and the vans that serve it. One van often serves several schools, so each van brings the next school closer.
- **What it costs:** our test day cost about 1.15 test ADA in fees per van, plus a deposit of about 2.9 that stays locked. Critical SMS costs less than LKR 1 each. Sharing one seal between several vans is the next step to bring the Cardano cost down.
- **After the hackathon:** finish the known gaps, then trial it with adult volunteers before any school uses it. The code is open source under Apache 2.0, so a school or operators' group could run it themselves.

More in the [business case](docs/business-case.md).

## Set up and test it

This takes about five minutes on **one computer**. You don't need a phone, a camera, a wallet or any keys. Everything uses made-up data.

### 1. Install and start

You need [Git](https://git-scm.com) and [Node.js](https://nodejs.org) 22 or later, on Windows, macOS or Linux.

```sh
git clone https://github.com/CoinCeylon/ProofPath.git
cd ProofPath
npm ci
npm run demo
```

Use **Chrome, Edge or Firefox**. The demo gives each person their own address, so every browser tab acts like a separate phone:

| Person | Address |
|---|---|
| Parent | <http://parent.localhost:5173> |
| Driver | <http://driver.localhost:5173> |
| School gate | <http://gate.localhost:5173> |
| Safeguarding | <http://safeguarding.localhost:5173> |
| Collector | <http://collector.localhost:5173> |

### 2. Set up the driver and the parent

**Driver tab:**

1. Choose **Developer** → **Switch Account** → **Test Driver 1**.
2. Open **Device**, type any 6-digit PIN twice and choose **Set PIN**.
3. Open **Issuer** and choose **Van Company Test Key** → **Use This Phone's Key** → **Sign and Issue**. This is the van company approving the driver's phone.
4. Go back to **Device** → **Link This Phone**, then choose **Role View**.

**Parent tab:**

1. Choose **Developer** → **Switch Account** → **Test Guardian 1**.
2. Open **Device**, set a PIN, then choose **Link This Phone**. Parents don't need approval.
3. Choose **Role View** → **Scan Their Code**. You can say no to the camera.

### 3. Hand over two children

With real phones, people scan each other's codes. Here you copy and paste them. The first code expires after 30 seconds, so have both tabs ready.

1. **Driver:** under **Home Stop 1**, choose **Show My Code** → **Copy Code**.
2. **Parent:** paste it into **Paste handover code** and choose **Paste Code**. Check the children's names and choose **Confirm Handover**.
3. **Parent:** choose **Copy Code** on the code that appears.
4. **Driver:** paste it and choose **Paste Code**.

The driver's page now says **2 On Van**, and the parent's page shows both children **On The Van**. If the code ran out, choose **New Code** and try again.

### 4. Try more

- **A one-time collector pass, using the Midnight contract.** Parent: **Collector Pass**, tick a child, enter a name, **Create Invite Link** → **Copy Link**. Open the link, changing `parent` to `collector` in the address. Set a PIN and accept. Back in the parent tab, refresh **Pickup Passes**, tick the box and choose **Approve**. In the collector tab, enter the PIN and choose **Finish Pass** when it asks. The pass turns **Ready** in under a minute.
- **A child missing at the school gate.**
  1. Set up **Gate Staff A** in the gate tab, the same way as the driver but with **School A Test Key**.
  2. **Driver:** open **School Gate · Demo Primary School A** and choose **Scan Their Codes**.
  3. **Gate:** refresh, then **Confirm Count And Show Code** → **Copy Both Codes**.
  4. **Driver:** paste them, choose **Paste Code**, untick one child and **Confirm Handover**. You'll see a warning that the lists differ.
  5. **Safeguarding:** sign in as **Safeguarding Reviewer** to see the case. The unticked child is still on the van, so the driver can't finish the route.
- **A full school day** with two real phones, offline mode and the Cardano seal: see the [walkthrough](docs/walkthrough.md).

In the demo, the Midnight contract runs in memory and SMS is simulated. The real contracts are live on both test networks, see [on chain](#see-it-on-chain).

### 5. Run the automated tests

```sh
npm run typecheck
npm test
```

The tests that build the Cardano contracts are skipped unless you also have [Aiken](https://aiken-lang.org) 1.1.24.

### If something doesn't work

| Problem | Fix |
|---|---|
| A port is already in use | Set `WEB_PORT` or `API_PORT` to another number before `npm run demo` |
| The `.localhost` addresses don't open | Use Chrome, Edge or Firefox. Safari may not support them |
| You want to start again | Stop it with Ctrl+C, run `npm run demo -- --fresh`, then link the accounts again |

## What's in this repository

| Folder | What's there |
|---|---|
| `apps/web` | The app (React) |
| `services/api` | The coordinator: live status, alarms, cases and offline sync (Fastify) |
| `packages/protocol` | What each phone signs, and the rules shared by every part |
| `contracts/aiken` | Cardano contracts: phone registry and daily seal (Aiken) |
| `contracts/compact` | Midnight contract: one-time collector passes (Compact) |
| `contracts/deploy` | Tools that deploy to Cardano and seal each day |
| `fixtures` | Made-up test accounts, keys and signed examples |
| `staging` | Hosting the demo on a fixed address |

## Documents

- [Who it's for and how it could last](docs/business-case.md): users, who pays, running costs
- [Threat model](docs/threat-model.md): what could go wrong, what we do about it, known gaps
- [Measurements](docs/metrics.md): real fees, test results, and what we haven't measured
- [Walkthrough](docs/walkthrough.md): run it yourself
- [Original proposal](docs/proofpath-proposal-draft-v1.0.pdf) and [use case diagram](docs/proofpath-uml.png): the full design from November, including parts that aren't built

## What it doesn't do

ProofPath proves **who confirmed** a handover. It doesn't prove a child is physically safe, and it can't stop two adults who agree to lie. It works alongside staff checks, safeguarding procedures and emergency services, and never replaces them.

This is a prototype. Please don't use it with real children's details.

## Team

**404 Braincells**, Edith Cowan University Sri Lanka

| | |
|---|---|
| **Hansaka Jayasuriya** (team leader) | Coordinator, alarms, cases and offline sync |
| **Janitha Illankoon** (lead developer) | Handover protocol, Cardano and Midnight contracts |
| **Danula Osanda** | App, offline mode, device testing and demo video |

## Licence

[Apache 2.0](LICENSE)
