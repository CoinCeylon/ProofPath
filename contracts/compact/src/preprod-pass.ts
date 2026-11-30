import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  generateKeyPair,
  randomBytes,
  signCollectorApproval,
  signCollectorBinding,
  signWitnessUpload,
  toHex,
  type CollectorBinding,
} from '@proofpath/protocol';
import { MidnightCollectorChain } from './midnight-chain.js';
import { newPass, passStatus, planScope, tripKey } from './coordinator.js';
import { PassProofService, type ReadyNotice } from './pass-service.js';
import { RUN_FILE } from './preprod.js';

// The 27 Nov pass proof service against Midnight Preprod, end to end:
//
//   npm run preprod:pass -w @proofpath/collector
//
// A test collector binds a fresh device key and pass to child-3 at school B's
// gate; a test guardian approves it. The worker publishes the plan and waits
// for it on chain, the collector's witness is proved with the local proof
// server, the pass goes ready with its tag still unused, then a pickup
// releases the spend and the worker waits until the tag is used on chain.
// Writes `passService` into preprod-run.json. Same .env and proof server as
// `npm run preprod`; the wallet syncs from scratch first (about an hour).

const TRIP = 'trip-demo-1';
const CHILD_3 = '770ce3962cf7d52e5e057bd9461a6bda5ccb8ab2147e8bf19f5b2b118ee935f3';
const STOP = 'gate:school-b';
const POLL_MS = 20_000;
const WAIT_MS = 30 * 60_000;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().slice(11, 19);

async function run(): Promise<void> {
  const chain = await MidnightCollectorChain.connect();
  try {
    // The collector's phone and the guardian's phone (test keys made for this run only).
    const collectorKey = generateKeyPair();
    const pass = newPass();
    const guardian = generateKeyPair();

    const scope = planScope(TRIP, [CHILD_3]);
    const ledger = await chain.readLedger();
    const key = tripKey(scope);
    const version = ledger?.plans.member(key) ? Number(ledger.plans.lookup(key).version) + 1 : 1;
    console.log(`[${stamp()}] plan scope ${scope}, version ${version}`);

    const ready: ReadyNotice[] = [];
    const service = new PassProofService({
      chain,
      isGuardianOf: (k) => k === toHex(guardian.publicKey),
      onReady: (n) => ready.push(n),
    });

    const binding: CollectorBinding = {
      tripId: TRIP,
      planVersion: version,
      stopId: STOP,
      childRefs: [CHILD_3],
      collectorKey: toHex(collectorKey.publicKey),
      passCommitment: toHex(pass.commitment),
    };
    const reg = service.registerPass({
      binding,
      collectorSignature: signCollectorBinding(binding, collectorKey.secretKey),
      guardianKey: toHex(guardian.publicKey),
      guardianSignature: signCollectorApproval(binding, guardian.secretKey),
    });
    if (!reg.ok) throw new Error(`registerPass: ${reg.error}: ${reg.message}`);
    const passId = reg.pass.passId;
    console.log(`[${stamp()}] pass ${passId.slice(0, 16)}… registered, fingerprint ${reg.pass.fingerprint}`);

    // Confirmation worker: publish the plan, then wait for it on chain.
    const until = async (want: (stage: string) => boolean, label: string) => {
      const deadline = Date.now() + WAIT_MS;
      for (;;) {
        const report = await service.runConfirmations();
        for (const e of report.errors) console.log(`[${stamp()}]   worker: ${e}`);
        if (report.plansSubmitted.length) console.log(`[${stamp()}]   plan submitted: ${service.status(passId)!.planTxIds.at(-1)}`);
        const stage = service.status(passId)!.stage;
        if (want(stage)) return stage;
        if (stage === 'stale') throw new Error(`pass went stale while waiting for ${label}`);
        if (Date.now() > deadline) throw new Error(`timed out waiting for ${label} (stage ${stage})`);
        await sleep(POLL_MS);
      }
    };
    await until((s) => s === 'awaiting_witness', 'the plan to confirm');
    console.log(`[${stamp()}] plan confirmed on chain; pass is pending the collector's witness`);

    // Proof preparation: the collector's phone signs and sends its secret once.
    const now = Date.now();
    const auth = signWitnessUpload(passId, pass.secret, collectorKey.secretKey, now, toHex(randomBytes(16)));
    console.log(`[${stamp()}] proving the pickup with the proof server…`);
    const proved = await service.acceptWitness(passId, auth, pass.secret.slice());
    if (!proved.ok) throw new Error(`acceptWitness: ${proved.error}: ${proved.message}`);
    const view = service.status(passId)!;
    const tag = view.tag!;
    const afterReady = await chain.readLedger();
    const unusedWhenReady = afterReady ? passStatus(afterReady, scope, version, Uint8Array.from(Buffer.from(tag, 'hex'))) === 'unused' : false;
    console.log(`[${stamp()}] pass ready, tag ${tag.slice(0, 16)}…, unused on chain: ${unusedWhenReady}, onReady sent: ${ready.length === 1}`);

    // A second upload of the same witness is refused.
    const replay = await service.acceptWitness(passId, auth, pass.secret.slice());
    const replayRefused = !replay.ok;
    console.log(`[${stamp()}] same witness again: ${replay.ok ? 'ACCEPTED (unexpected)' : replay.error}`);

    // The signed pickup releases the spend. (No coordinator here, so the receipt is a stand-in.)
    const pickup = {
      tripId: TRIP,
      planVersion: version,
      stopId: STOP,
      childRefs: [CHILD_3],
      collectorKey: binding.collectorKey,
      tag,
      pickupReceipt: toHex(randomBytes(32)),
    };
    const spent = await service.submitSpend(pickup);
    if (!spent.ok) throw new Error(`submitSpend: ${spent.error}: ${spent.message}`);
    console.log(`[${stamp()}] spend ${spent.pass.stage}${spent.pass.spendTxIds.length ? `: ${spent.pass.spendTxIds.at(-1)}` : ''}`);
    await until((s) => s === 'used', 'the spend to confirm');
    const final = service.status(passId)!;
    console.log(`[${stamp()}] tag used on chain; pass is ${final.status}`);

    const record = existsSync(RUN_FILE) ? (JSON.parse(readFileSync(RUN_FILE, 'utf8')) as Record<string, unknown>) : { network: 'preprod' };
    record.passService = {
      trip: TRIP,
      scope,
      version,
      passId,
      planTxIds: final.planTxIds,
      tag,
      proofDigest: final.proofDigest,
      spendTxIds: final.spendTxIds,
      unusedWhenReady,
      replayRefused,
      ranAt: new Date().toISOString(),
    };
    writeFileSync(RUN_FILE, `${JSON.stringify(record, null, 2)}\n`, 'utf8');
    console.log('wrote passService into contracts/compact/preprod-run.json');
  } finally {
    await chain.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(import.meta.filename)) {
  run()
    .then(() => process.exit(0))
    .catch((e: unknown) => {
      console.error(e instanceof Error ? e.message : e);
      process.exit(1);
    });
}
