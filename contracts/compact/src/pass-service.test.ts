import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { describeCompiled } from './compiled.js';
import {
  generateKeyPair,
  randomBytes,
  signCollectorApproval,
  signCollectorBinding,
  signWitnessUpload,
  toHex,
  type CollectorBinding,
  type KeyPair,
} from '@proofpath/protocol';

// The pass proof service on the local chain (the compiled contract in memory).
// Needs `npm run compact:compile -- --skip-zk` first (the output is git-ignored).

const examples = JSON.parse(readFileSync(new URL('../../../fixtures/examples.json', import.meta.url), 'utf8')) as {
  tripId: string;
  children: Record<string, string>;
};
const TRIP = examples.tripId;
const CHILD_1 = examples.children['child-1'] as string;
const CHILD_3 = examples.children['child-3'] as string;
const CHILD_4 = examples.children['child-4'] as string;
const COORDINATOR = new Uint8Array(32).fill(0xc0);
const RECEIPT = 'ab'.repeat(32);

describeCompiled('pass proof service', async () => {
  const { LocalCollectorChain } = await import('./chain.js');
  const { PassProofService } = await import('./pass-service.js');
  const { newPass, passStatus, planScope } = await import('./coordinator.js');
  type ReadyNotice = import('./pass-service.js').ReadyNotice;

  const guardian = generateKeyPair();

  /** A collector's phone: device key and pass secret, both made on the phone. */
  function collectorPhone() {
    return { key: generateKeyPair(), pass: newPass() };
  }

  function bind(phone: { key: KeyPair; pass: { commitment: Uint8Array } }, over: Partial<CollectorBinding> = {}): CollectorBinding {
    return {
      tripId: TRIP,
      planVersion: 2,
      stopId: 'gate:school-b',
      childRefs: [CHILD_3],
      collectorKey: toHex(phone.key.publicKey),
      passCommitment: toHex(phone.pass.commitment),
      ...over,
    };
  }

  function signed(phone: { key: KeyPair }, binding: CollectorBinding, approver: KeyPair = guardian) {
    return {
      binding,
      collectorSignature: signCollectorBinding(binding, phone.key.secretKey),
      guardianKey: toHex(approver.publicKey),
      guardianSignature: signCollectorApproval(binding, approver.secretKey),
    };
  }

  async function setup(opts: { now?: () => number } = {}) {
    const chain = await LocalCollectorChain.create(COORDINATOR);
    const ready: ReadyNotice[] = [];
    const service = new PassProofService({
      chain,
      isGuardianOf: (key) => key === toHex(guardian.publicKey),
      onReady: (n) => ready.push(n),
      now: opts.now,
    });
    /** One worker pass and one block. */
    const settle = async () => {
      await service.runConfirmations();
      await chain.mine();
      return service.runConfirmations();
    };
    return { chain, service, ready, settle };
  }

  function upload(phone: { key: KeyPair; pass: { secret: Uint8Array } }, passId: string, issuedAt = Date.now()) {
    const auth = signWitnessUpload(passId, phone.pass.secret, phone.key.secretKey, issuedAt, toHex(randomBytes(16)));
    return { auth, secret: phone.pass.secret.slice() };
  }

  it('keeps a pass pending until its plan confirms, makes it ready without spending the tag, and spends only after pickup', async () => {
    const { chain, service, ready, settle } = await setup();
    const aunt = collectorPhone();
    const reg = service.registerPass(signed(aunt, bind(aunt)));
    expect(reg.ok).toBe(true);
    if (!reg.ok) return;
    const passId = reg.pass.passId;
    expect(reg.pass.status).toBe('pending');

    // Submitted but not yet in a block: still pending, and the witness is refused.
    const first = await service.runConfirmations();
    expect(first.plansSubmitted).toHaveLength(1);
    expect(service.status(passId)?.stage).toBe('plan_submitted');
    const early = upload(aunt, passId);
    expect(await service.acceptWitness(passId, early.auth, early.secret)).toMatchObject({ ok: false, error: 'pass_pending' });

    await chain.mine();
    const confirmed = await service.runConfirmations();
    expect(confirmed.plansConfirmed).toHaveLength(1);
    expect(service.status(passId)).toMatchObject({ status: 'pending', stage: 'awaiting_witness' });

    // The collector's phone sends the witness once; the secret is wiped after proving.
    const w = upload(aunt, passId);
    const prepared = await service.acceptWitness(passId, w.auth, w.secret);
    expect(prepared).toMatchObject({ ok: true, pass: { status: 'ready', mode: 'local_adapter' } });
    expect(w.secret.every((b) => b === 0)).toBe(true);
    expect(ready).toHaveLength(1);
    expect(ready[0]!.passId).toBe(passId);

    // Ready leaves the tag unused on chain.
    const tag = service.status(passId)!.tag!;
    const scope = planScope(TRIP, [CHILD_3]);
    const tagBytes = Uint8Array.from(Buffer.from(tag, 'hex'));
    expect(passStatus((await chain.readLedger())!, scope, 2, tagBytes)).toBe('unused');

    // The signed pickup releases the spend; a retry returns the same spend.
    const pickup = { tripId: TRIP, planVersion: 2, stopId: 'gate:school-b', childRefs: [CHILD_3], collectorKey: toHex(aunt.key.publicKey), tag, pickupReceipt: RECEIPT };
    const spent = await service.submitSpend(pickup);
    expect(spent).toMatchObject({ ok: true, pass: { stage: 'spend_submitted' } });
    expect(await service.submitSpend(pickup)).toMatchObject({ ok: true, idempotencyKey: spent.ok ? spent.idempotencyKey : '' });
    expect(service.status(passId)!.spendTxIds).toHaveLength(1);

    await chain.mine();
    const after = await service.runConfirmations();
    expect(after.spendsConfirmed).toEqual([passId]);
    expect(service.status(passId)).toMatchObject({ status: 'used', stage: 'used' });
    expect(passStatus((await chain.readLedger())!, scope, 2, tagBytes)).toBe('used');

    // The same pass can't be spent for another pickup.
    expect(await service.submitSpend({ ...pickup, pickupReceipt: 'cd'.repeat(32) })).toMatchObject({ ok: false, error: 'pass_used' });
  });

  it('only submits a spend for the exact trip, version, location, children, tag and collector key', async () => {
    const { service, settle } = await setup();
    const aunt = collectorPhone();
    const reg = service.registerPass(signed(aunt, bind(aunt)));
    if (!reg.ok) throw new Error(reg.message);
    await settle();
    const w = upload(aunt, reg.pass.passId);
    await service.acceptWitness(reg.pass.passId, w.auth, w.secret);
    const tag = service.status(reg.pass.passId)!.tag!;
    const pickup = { tripId: TRIP, planVersion: 2, stopId: 'gate:school-b', childRefs: [CHILD_3], collectorKey: toHex(aunt.key.publicKey), tag, pickupReceipt: RECEIPT };

    for (const wrong of [
      { stopId: 'gate:school-a' },
      { planVersion: 3 },
      { childRefs: [CHILD_3, CHILD_4] },
      { collectorKey: toHex(generateKeyPair().publicKey) },
      { tag: 'ee'.repeat(32) },
    ]) {
      expect(await service.submitSpend({ ...pickup, ...wrong })).toMatchObject({ ok: false, error: 'no_ready_pass' });
    }
    expect(service.status(reg.pass.passId)!.status).toBe('ready');
  });

  it('refuses bindings the guardian did not approve', async () => {
    const { service } = await setup();
    const aunt = collectorPhone();
    const binding = bind(aunt);
    const stranger = generateKeyPair();
    expect(service.registerPass(signed(aunt, binding, stranger))).toMatchObject({ ok: false, error: 'guardian_not_authorized' });

    const forged = signed(aunt, binding);
    expect(service.registerPass({ ...forged, guardianSignature: forged.collectorSignature })).toMatchObject({ ok: false, statusCode: 401 });
    expect(service.registerPass({ ...forged, binding: { ...binding, stopId: 'gate:school-a' } })).toMatchObject({ ok: false, statusCode: 401 });
  });

  it('accepts a witness only from the bound collector key, once, with the right secret and a fresh time', async () => {
    let clock = Date.now();
    const { service, settle } = await setup({ now: () => clock });
    const aunt = collectorPhone();
    const reg = service.registerPass(signed(aunt, bind(aunt)));
    if (!reg.ok) throw new Error(reg.message);
    const passId = reg.pass.passId;
    await settle();

    // Another phone's key.
    const thief = { key: generateKeyPair(), pass: aunt.pass };
    const t = upload(thief, passId, clock);
    expect(await service.acceptWitness(passId, t.auth, t.secret)).toMatchObject({ ok: false, error: 'upload_signature_invalid' });

    // The right key with another secret.
    const other = { key: aunt.key, pass: newPass() };
    const o = upload(other, passId, clock);
    expect(await service.acceptWitness(passId, o.auth, o.secret)).toMatchObject({ ok: false, error: 'wrong_secret' });

    // Too old.
    const old = upload(aunt, passId, clock - 10 * 60_000);
    expect(await service.acceptWitness(passId, old.auth, old.secret)).toMatchObject({ ok: false, error: 'stale_upload' });

    // The real upload, then the same request again.
    const w = upload(aunt, passId, clock);
    const replay = { auth: w.auth, secret: w.secret.slice() };
    expect(await service.acceptWitness(passId, w.auth, w.secret)).toMatchObject({ ok: true });
    clock += 1_000;
    expect(await service.acceptWitness(passId, replay.auth, replay.secret)).toMatchObject({ ok: false, error: 'upload_replayed' });
  });

  it('refuses an upload signed for another of the same collector\'s passes, and one dated too far ahead', async () => {
    let clock = Date.now();
    const { service, settle } = await setup({ now: () => clock });
    const aunt = collectorPhone();
    const second = { key: aunt.key, pass: newPass() };
    const forChild3 = service.registerPass(signed(aunt, bind(aunt)));
    const forChild4 = service.registerPass(signed(second, bind(second, { childRefs: [CHILD_4] })));
    if (!forChild3.ok || !forChild4.ok) throw new Error('register failed');
    await settle();

    // Signed by the bound key, but for child-3's pass: child-4's pass refuses it.
    const crossed = upload(second, forChild3.pass.passId, clock);
    expect(await service.acceptWitness(forChild4.pass.passId, crossed.auth, crossed.secret)).toMatchObject({ ok: false, error: 'binding_mismatch' });

    // A phone clock five minutes fast.
    const ahead = upload(aunt, forChild3.pass.passId, clock + 5 * 60_000);
    expect(await service.acceptWitness(forChild3.pass.passId, ahead.auth, ahead.secret)).toMatchObject({ ok: false, error: 'stale_upload' });

    // Neither refusal used up the pass.
    const w = upload(aunt, forChild3.pass.passId, clock);
    expect(await service.acceptWitness(forChild3.pass.passId, w.auth, w.secret)).toMatchObject({ ok: true, pass: { status: 'ready' } });
  });

  it('never spends a ready pass on its own: the tag stays unused across worker runs until a signed pickup, and a second witness changes nothing', async () => {
    const { chain, service, settle } = await setup();
    const aunt = collectorPhone();
    const reg = service.registerPass(signed(aunt, bind(aunt)));
    if (!reg.ok) throw new Error(reg.message);
    const passId = reg.pass.passId;
    await settle();

    // No witness yet: there is no proof to spend.
    const noProof = { tripId: TRIP, planVersion: 2, stopId: 'gate:school-b', childRefs: [CHILD_3], collectorKey: toHex(aunt.key.publicKey), tag: 'ee'.repeat(32), pickupReceipt: RECEIPT };
    expect(await service.submitSpend(noProof)).toMatchObject({ ok: false, error: 'no_ready_pass' });

    const w = upload(aunt, passId);
    expect(await service.acceptWitness(passId, w.auth, w.secret)).toMatchObject({ ok: true });
    const tag = service.status(passId)!.tag!;

    // Two more worker runs and blocks: still ready, no spend sent, tag unused on chain.
    await settle();
    await settle();
    expect(service.status(passId)).toMatchObject({ status: 'ready', spendTxIds: [] });
    const tagBytes = Uint8Array.from(Buffer.from(tag, 'hex'));
    expect(passStatus((await chain.readLedger())!, planScope(TRIP, [CHILD_3]), 2, tagBytes)).toBe('unused');

    // A second fresh, correctly signed witness is refused and leaves the same tag.
    const again = upload(aunt, passId);
    expect(await service.acceptWitness(passId, again.auth, again.secret)).toMatchObject({ ok: false, error: 'pass_ready' });
    expect(service.status(passId)!.tag).toBe(tag);

    // While the spend is in flight, another pickup receipt is refused.
    const pickup = { ...noProof, tag };
    expect(await service.submitSpend(pickup)).toMatchObject({ ok: true, pass: { stage: 'spend_submitted' } });
    expect(await service.submitSpend({ ...pickup, pickupReceipt: 'cd'.repeat(32) })).toMatchObject({ ok: false, error: 'pass_used' });
    expect(service.status(passId)!.spendTxIds).toHaveLength(1);
  });

  it('makes a pass stale when the same children get a new plan version, and leaves other families alone', async () => {
    const { service, settle } = await setup();
    const aunt = collectorPhone();
    const neighbour = collectorPhone();
    const grandad = collectorPhone();

    const auntPass = service.registerPass(signed(aunt, bind(aunt)));
    const neighbourPass = service.registerPass(signed(neighbour, bind(neighbour, { childRefs: [CHILD_1], stopId: 'home:family-1', planVersion: 1 })));
    if (!auntPass.ok || !neighbourPass.ok) throw new Error('register failed');
    await settle();
    for (const [phone, id] of [[aunt, auntPass.pass.passId], [neighbour, neighbourPass.pass.passId]] as const) {
      const w = upload(phone, id);
      expect(await service.acceptWitness(id, w.auth, w.secret)).toMatchObject({ ok: true });
    }

    // The guardian replaces the aunt with the grandad in plan v3 for child-3.
    const grandadPass = service.registerPass(signed(grandad, bind(grandad, { planVersion: 3 })));
    if (!grandadPass.ok) throw new Error(grandadPass.message);
    expect(service.status(auntPass.pass.passId)!.status).toBe('stale');
    await settle();

    // A new pass for the old version is refused, and the aunt's witness no longer proves.
    const late = collectorPhone();
    expect(service.registerPass(signed(late, bind(late)))).toMatchObject({ ok: false, error: 'stale_plan_version' });
    const a = upload(aunt, auntPass.pass.passId);
    expect(await service.acceptWitness(auntPass.pass.passId, a.auth, a.secret)).toMatchObject({ ok: false, error: 'pass_stale' });
    const w = upload(grandad, grandadPass.pass.passId);
    expect(await service.acceptWitness(grandadPass.pass.passId, w.auth, w.secret)).toMatchObject({ ok: true, pass: { status: 'ready' } });

    // The neighbour's pass for another family is untouched.
    expect(service.status(neighbourPass.pass.passId)!.status).toBe('ready');
  });

  it('retries a refused or lost plan submission and confirms from the ledger', async () => {
    let clock = Date.now();
    const { chain, service } = await setup({ now: () => clock });
    const aunt = collectorPhone();
    const reg = service.registerPass(signed(aunt, bind(aunt)));
    if (!reg.ok) throw new Error(reg.message);

    // The node refuses the first submission; the next worker pass submits again.
    chain.refuseSubmissions = 1;
    const refused = await service.runConfirmations();
    expect(refused.errors.join()).toMatch(/refused/);
    expect(service.status(reg.pass.passId)!.planTxIds).toHaveLength(0);
    const submitted = await service.runConfirmations();
    expect(submitted.plansSubmitted).toHaveLength(1);

    // Still pending long after: the worker submits the same plan again and keeps both ids.
    clock += 11 * 60_000;
    await service.runConfirmations();
    expect(service.status(reg.pass.passId)!.planTxIds).toHaveLength(2);

    // Both land; the second fails on chain ("version must increase") but the ledger holds the plan.
    await chain.mine();
    const report = await service.runConfirmations();
    expect(report.plansConfirmed).toHaveLength(1);
    expect(service.status(reg.pass.passId)!.stage).toBe('awaiting_witness');
  });
});
