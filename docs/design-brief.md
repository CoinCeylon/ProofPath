# ProofPath: Design Brief for the Mobile Web App

## 1. What ProofPath is

ProofPath keeps a trusted record of **who has a child right now** during the school run.

In Sri Lanka a school child changes hands up to four times a day:

> Parent → Van Driver → School → Van Driver → Parent

Today those handovers are verbal, coordinated over phone calls and WhatsApp. GPS shows where the van is, not who has the child. ProofPath makes every handover a two-phone confirmation: one person shows a QR code, the other scans it, and both phones confirm. The result is a shared history that nobody can quietly change later. Behind the scenes the day's record is locked into a public blockchain, but **end users never see or need to know that**.

It is a mobile web app (PWA). It must look and work the same on a phone and on a desktop browser.

## 2. Who uses it

| User | Who they are | What they need from the app |
|---|---|---|
| **Parent (Guardian)** | Busy parent, any tech level | See where their child is right now. Confirm when they hand the child to the van driver, or collect the child. Let someone else collect the child once. |
| **Van Driver** | Drives a school van, often older, low tech confidence, uses the phone standing at a gate or roadside, possibly in bright sun | A list of stops and children. At each stop: show or scan a code with the parent. At school: hand over the whole group to gate staff. Check the van is empty at the end. |
| **School Gate Staff** | School staff at the gate in the morning and afternoon | Tick the children they can see, then swap codes with the driver to confirm the whole group in one go. Mark children absent. |
| **Collector** | A relative or friend collecting a child once, using an invite link from the parent | Accept the invite, set a PIN, then show a code at pickup. |
| **Safeguarding Officer** | School staff who handles problems | See cases (for example the two phones counted different children, or a child was left on the van), decide who has the child, close the case. See whether each trip was fully recorded. |
| **Developer** | The team building and testing the app | Phone self-tests, demo account switching, a log of events, credential tools. Technical detail is fine here. |

**Design priority:** the Parent, Driver and Gate screens matter most. They must be understandable in a few seconds by a non-technical person, one-handed, outdoors.

## 3. Words to use (and avoid)

End users must never see: blockchain, Cardano, seal, chain, receipt, key, signature, fingerprint, offer, sync, outbox, custody, holder, batch, coordinator, plan version, H1 to H4.

| Use | Meaning |
|---|---|
| **Enter Your PIN / Unlock** | The phone must be unlocked with the user's PIN before it can confirm handovers |
| **My Phone** | Phone setup: set a PIN, link the phone to the account |
| **Show My Code / Scan Their Code** | The two halves of a handover |
| **Handed Over** | A handover is confirmed |
| **History** | Past handovers on this phone |
| **Waiting To Send / Sent** | A handover saved offline that has not reached the server yet |
| **Match Code** | A short code two people compare by eye (collector passes) |
| **Being Checked** | The safeguarding team is looking at a problem |

Short labels such as "Morning Pickup", "School Arrival", "Afternoon Pickup" and "Home Drop-Off" describe the four daily handovers.

## 4. The core interaction: a two-phone handover

Every handover follows the same pattern. Design it once and reuse it everywhere.

1. **Giver taps "Show My Code".** A large QR code appears with a countdown (about 60 seconds) and the names of the children being handed over.
2. **Receiver taps "Scan Their Code"** and points the camera at it.
3. The receiver sees the child names and taps **"Confirm Handover"**.
4. The receiver's phone now shows a code back. The giver scans it.
5. Both phones show **"Handed Over"**.

States to design: code showing with countdown, code expired, scanning (camera view), wrong code scanned, child names to check, saving, success, no connection (saved, will send later), error with a plain next step.

Backup when scanning does not work: **"Can't Scan? Use A Text Code"**. The parent receives a text message and reads the code out to the driver, who types it in.

The school gate uses a group version: both people tick the children they can see, then swap two codes. If the ticks differ, the app shows who was ticked on one phone only, and those children are sent to safeguarding.

## 5. Navigation map

```
Start: Choose Your Workspace
├── Families & Staff
│   └── Choose Your Role
│       ├── Guardian ──┐
│       ├── Driver     │  pick an account (demo), then:
│       ├── School Gate│  Home · History · My Phone (bottom tab bar)
│       ├── Collector ─┘  (Collector opens Pickup Passes)
│       └── Safeguarding
└── Developer
    └── Checks · Issuer · Log · Device · QR Test (tab bar)
```

- The **first screen** a user sees is the workspace choice.
- Tapping the **logo** goes back to the start (and signs out).
- After signing in, a **bottom tab bar** on phones (top bar on desktop): Home, History, My Phone.
- A **signed-in card** under the top bar shows the role icon, the person's name, a lock button (amber when locked, green when unlocked) and a Switch button.
- An **Alerts strip** sits under it (for example "No Active Alerts" plus "Enable Alarm").

## 6. Screens

### 6.1 Start: Choose Your Workspace
Two large choices that fill the screen: **Families & Staff** ("Track And Confirm Every Handover") and **Developer** ("Test Devices And Inspect Records"). A **?** in the top bar explains ProofPath in two sentences.

### 6.2 Choose Your Role
Five tiles: Guardian ("Track & Confirm Pickup"), Driver ("Route, Stops & Gate"), School Gate ("Arrival & Boarding"), Collector ("One-Time Pickup Pass"), Safeguarding ("Check Problems & Trips"). Back button. Then a short list of accounts to pick (demo only).

### 6.3 Guardian: Home
- Title: "Today · Van 01", date, refresh button.
- **Status block (the hero):** "Right Now" with a big status, one of: Not Started, On The Van, In School, On The Way Home, Home Safe. A progress track with four steps (Boarded, At School, Ride Home, Home), with an animated van marker at the current step. Turns green when the day is complete.
- **Children list:** each child with a status chip (At Home, On Van, In School, Picked Up, With Collector). A **?** shows grade and school. Optional expandable timeline of today's handovers with times.
- **Locked prompt** if the PIN is not entered: "Enter Your PIN" plus an Unlock button.
- **Action card** when a handover is due, for example "Morning Pickup · Scan The Driver's Code" or "Home Pickup · Show Your Code To The Driver" (see section 4).
- **Three secondary tabs:**
  - *Collector Pass*: invite someone else to collect (tick children, choose school gate or home stop, enter their name, then share a link or QR). Then approve their pass after comparing the match code.
  - *Change Plan*: I Will Take Them To School, Can Walk Home Alone, Not Going Today, with an optional note and Save Change.
  - *History*: per-child "Sent / Waiting" list, and "Is Today's Record Safe?" with a Check Now button giving All Safe or Something Is Missing.

### 6.4 Driver: Home
- Title: "Van 01", date, how many children are on the van.
- **Shift card:** Off Shift / On Shift, Start Shift. When on shift the screen stays awake and an alarm can sound.
- Locked prompt (as above).
- **Stops list:** Home Stop 1, 2, and so on. Each lists its children with status chips, plus the handover card for that stop ("Morning Pickup · Show Your Code To The Parent", "Home Drop-Off · Scan The Parent's Code") and the text-code backup.
- **School gate card:** group handover with gate staff (tick children, swap two codes).
- **Collapsed extras:** Empty Van Check ("Van Empty" or "2 Still On Van", then Finish Route), Swap Driver (hand children to another driver), Sending status.

### 6.5 School Gate: Home
- Today's list for the school.
- Locked prompt.
- **Group handover cards:** "School Arrival · Tick Children, Show Your Code" in the morning and "Afternoon Pickup · Scan The Driver's Code" in the afternoon. A tick list "Children I Can See Now (8 of 10)".
- **Parent Drop-Off** cards (a parent brings the child to the gate directly) and Gate Pickup by a collector.
- **Collapsed extras:** Mark Absent, Change Today's Plan, Sending.

### 6.6 Collector: Pickup Passes
- Empty state: "No pickup passes yet. Open the invite link a parent sent you."
- **Invite screen:** "[Name], you have been asked to collect 2 children at the school gate." Choose a PIN, then Accept.
- **Pass card:** Pickup · 2 Children · School Gate, with a status chip (Waiting For Parent, Getting Ready, Ready, Used, Out Of Date). Shows the match code to read to the parent. At pickup: enter the PIN, then show the code to the driver or gate staff.

### 6.7 Safeguarding: Home
- Title "Safeguarding" with a **?**.
- **Open Cases / Resolved** toggle.
- **Case card:** type (Gate Count Does Not Match, Records Do Not Match, Handover Disputed, Child Left On Van), a summary, and "Who Was Involved" (handing over and receiving). To resolve: "Who Has The Child Now?" (Parent, Driver, School, Collector, Walked Home Alone), "What Happened", Close Case.
- **Trip Records:** pick a trip. A summary card ("Trip Record · date · Van", with All Good, Problem Found or Something Missing). Sections: Missing Handovers, Problems, Gate Lists (a table comparing what each phone ticked), and Text Code Handovers.

### 6.8 History (all roles)
A list of handovers confirmed on this phone. Each shows type, time, children, and a Sent / Waiting / Not Sent Yet / Needs Checking chip. Details are behind a **?**, with a Send Again button for failed ones.

### 6.9 My Phone (all roles)
Numbered steps:
1. **Phone Lock:** set a 6 to 12 digit PIN; afterwards Unlock or Lock.
2. **Link To Your Account:** phone name, then Link This Phone. Staff also see "Approved By Van Company / School" and a Phone Code to give them.
3. **Change PIN.**
4. **Forgot Your PIN?** Start over with a new PIN.

### 6.10 Waiting To Send bar
Appears only when handovers are saved offline: "2 handovers saved on this phone, waiting to send", with Send Now and History buttons.

### 6.11 Alert link page
Opened from a text message link: Acknowledge Alert.

### 6.12 Developer workspace (lower priority, can be denser)
- Status tiles: Server Online/Offline, Protocol version, Signed-in account.
- Buttons: Role View, Switch Account (demo accounts by role).
- Tabs: **Checks** (phone self-tests: Camera, Signing, Device Key, Offline Support, Push Alerts, Audio Alarm, Screen Wake Lock; each row has a status icon block, a ?, and a test button), **Issuer** (approve staff phones), **Log** (walkthrough event log), **Device** (same as My Phone), **QR Test**.
- "Exit Developer Mode".

## 7. Global states to cover

Loading, empty, error with Retry, no connection banner ("No Connection. Handovers Are Saved And Will Send Later."), server unreachable, new version available, locked (PIN needed), and success.

## 8. Design direction from the product owner

These rules came directly from the owner and still apply:

- **Colour palette (keep):**
  - Navy `#182633`: text and dark surfaces
  - Blue `#245D86`: primary
  - Sky `#84BFF0`: accent (from the logo)
  - Green `#16724F`: done or safe
  - Amber `#805716`: waiting or locked
  - Red `#9D342E`: problem
  - Light wash `#E9F4FC`, light grey `#EEF2F5`, white
- **Flat and sharp:** square corners only, no outlines or borders around buttons or containers, no shadows.
- **Clickable things must stand out** from the background as solid fills. They must never blend in.
- **Use the full screen.** Do not wrap the page in an inset box with content inside it.
- **Separate content with flat cards and chips**, not lines.
- **Buttons have a fixed height and one line of text.** Text must never wrap to a second line inside a button.
- **Main text in Title Case.**
- **Hide long explanations** behind a **?** that opens a bottom sheet, on both the end-user and developer sides.
- **Show status visually** (colour blocks, icons, chips, progress), not as "Text (Status: Idle) [Button]".
- **End-user screens:** simple, calm and obvious, with animated progress (for example the van moving along the day's track).
- **The first screen is the workspace choice** (End User or Developer).

## 9. What is not working yet

The current build follows the rules above but still "doesn't feel right":

- Type was far too heavy (black weight). It is now semibold, and still feels off.
- Screens feel crowded: many stacked cards, chips and grey blocks of similar weight, with no clear focal point.
- The guardian hero block works. Driver and gate screens are long lists that lack hierarchy.
- The hard-edged style risks looking harsh rather than calm and trustworthy.

## 10. What to design

1. A refined visual system: type scale and weights, spacing, card and chip styles, button styles (primary, secondary, danger, locked), the status colour language, and icon style. It must stay inside the palette and the flat, square rules.
2. Phone screens (390 × 844) for: Start, Choose Your Role, Guardian Home (morning and day-complete states), the two-phone handover flow (show code, scan, confirm, success), Driver Home (with a stop expanded), School Gate group handover, Collector pass, Safeguarding case, My Phone, History.
3. One desktop layout (1280 wide) showing how the same design stretches. For example the Guardian screen with the status block on the left and the list on the right.
4. Motion notes: progress animation, success moment, code countdown.
