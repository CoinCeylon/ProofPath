![ProofPath: a school van drives along the P of the logo, and each of the day's four handovers turns from a QR code into a check](assets/proofpath-banner.gif)

# ProofPath

**Every handover of a child on the school run, confirmed by both adults and kept in a record nobody can quietly change.**

A UniHack 2026 project by team **404 Braincells**, Edith Cowan University Sri Lanka. Built on **Cardano** and **Midnight**, on test networks only, with made-up data.

<!-- Demo video: add the link here -->

## The problem

A Sri Lankan school child can change hands four times a day: parent → van driver → school → van driver → parent. Today that's confirmed by word of mouth, phone calls and WhatsApp.

GPS shows where the van is. It doesn't show **who has the child**. When something goes wrong, the driver, the school and the family each have their own story, and nobody has a record the others trust.

## How it works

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

**When things go wrong:**

- **The lists don't match:** if gate staff tick two children and the driver ticks one, the second child stays with the driver and a case opens for the school's safeguarding lead.
- **A child is still on the van:** the driver can't finish the route.
- **Someone else is collecting:** the parent sends a one-time pass. A screenshot, a second use or an out-of-date pass is refused.
- **There's no signal:** handovers are signed offline and sent later.

The app works in **English and Sinhala** and runs in the phone's browser, so there's nothing to install.

## Why Cardano and Midnight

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

## Try it

You need [Node.js](https://nodejs.org) 22 or later.

```sh
npm ci
npm run build
npm run start -w @proofpath/api
```

Open <http://localhost:8787>, choose **Developer**, and pick an account to look around.

A handover needs two devices scanning each other. The [walkthrough](docs/walkthrough.md) shows how to set that up and takes you through a full school day, a disputed handover and an offline one.

To run the tests:

```sh
npm run typecheck
npm test
```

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
