import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  fromHex,
  generateKeyPair,
  randomBytes,
  signCollectorApproval,
  signCollectorBinding,
  signWitnessUpload,
  toHex,
  type CollectorBinding,
} from '@proofpath/protocol';
import { buildApp } from './app.js';
import { attachPassProofs } from './pass-proofs.js';
import { TripStore } from './store.js';

// The coordinator server's pass proof service: how PASS_PROOF_CHAIN picks it,
// and, with the compiled contract, a pass from guardian approval to ready
// through the server's own wiring on the local adapter.

const compiled = existsSync(resolve(import.meta.dirname, '../../../contracts/compact/managed/collector/contract/index.js'));
const KEYS = JSON.parse(readFileSync(resolve(import.meta.dirname, '../../../fixtures/keys.json'), 'utf8')) as {
  actors: { actorId: string; publicKeyHex: string; secretKeyHex: string }[];
};
const keyOf = (id: string) => KEYS.actors.find((a) => a.actorId === id)!;
const quiet = () => {};

describe('attaching the pass proof service', () => {
  it('stays off with PASS_PROOF_CHAIN=off and refuses an unknown mode', async () => {
    const store = new TripStore({});
    expect(await attachPassProofs(store, { PASS_PROOF_CHAIN: 'off' }, quiet)).toBeUndefined();
    await expect(attachPassProofs(store, { PASS_PROOF_CHAIN: 'mainnet' }, quiet)).rejects.toThrow(/local, live or off/);
  });

  it('starts without the service, and says why, when the compiled contract is missing', async () => {
    const lines: string[] = [];
    const missing = () => Promise.reject(new Error('Cannot find module'));
    expect(await attachPassProofs(new TripStore({}), {}, (l) => lines.push(l), missing)).toBeUndefined();
    expect(lines.join('\n')).toMatch(/compact:compile/);
  });

  it.skipIf(!compiled)('takes a pass from guardian approval to ready through the server wiring (local adapter)', async () => {
    const { newPass } = (await import(
      new URL('../../../contracts/compact/src/coordinator.ts', import.meta.url).href
    )) as { newPass(): { secret: Uint8Array; commitment: Uint8Array } };

    const store = new TripStore({});
    const proofs = (await attachPassProofs(store, { PASS_PROOF_WORKER_MS: '10' }, quiet))!;
    const app = buildApp({ store, passProofs: proofs.port });
    await proofs.ready;
    try {
      // guardian-1's child on the seeded trip.
      const headers = { 'x-actor-id': 'guardian-1' };
      const { trips } = (await app.inject({ method: 'GET', url: '/api/trips', headers })).json() as { trips: { id: string }[] };
      const tripId = trips[0]!.id;
      const { plans } = (await app.inject({ method: 'GET', url: `/api/trips/${tripId}/plans`, headers })).json() as {
        plans: { saltedRef: string; planVersion: number; schoolId: string }[];
      };
      const child = plans[0]!;

      const collector = generateKeyPair();
      const pass = newPass();
      const binding: CollectorBinding = {
        tripId,
        planVersion: child.planVersion + 1,
        stopId: `gate:${child.schoolId}`,
        childRefs: [child.saltedRef],
        collectorKey: toHex(collector.publicKey),
        passCommitment: toHex(pass.commitment),
      };
      const sign = (guardianId: string) => {
        const k = keyOf(guardianId);
        return {
          binding,
          collectorSignature: signCollectorBinding(binding, collector.secretKey),
          guardianKey: k.publicKeyHex,
          guardianSignature: signCollectorApproval(binding, fromHex(k.secretKeyHex)),
        };
      };
      const port = proofs.port as typeof proofs.port & {
        registerPass(input: ReturnType<typeof sign>): { ok: true; pass: { passId: string } } | { ok: false; error: string };
      };

      // Another family's guardian can't approve; guardian-1 can.
      expect(port.registerPass(sign('guardian-2'))).toMatchObject({ ok: false, error: 'guardian_not_authorized' });
      const reg = port.registerPass(sign('guardian-1'));
      if (!reg.ok) throw new Error(reg.error);
      const passId = reg.pass.passId;

      // The server's worker publishes the plan and confirms it on its own.
      const proofOf = async () => (await app.inject({ method: 'GET', url: `/api/passes/${passId}/proof` })).json() as { pass: { stage: string; status: string }; mode: string };
      for (let i = 0; i < 100 && (await proofOf()).pass.stage !== 'awaiting_witness'; i++) await new Promise((r) => setTimeout(r, 20));
      expect(await proofOf()).toMatchObject({ pass: { stage: 'awaiting_witness', status: 'pending' }, mode: 'local_adapter' });

      // The collector's phone sends its witness to the witness route.
      const auth = signWitnessUpload(passId, pass.secret, collector.secretKey, Date.now(), toHex(randomBytes(16)));
      const res = await app.inject({ method: 'POST', url: `/api/passes/${passId}/witness`, payload: { auth, secret: toHex(pass.secret) } });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ pass: { status: 'ready' }, mode: 'local_adapter' });
    } finally {
      await app.close();
      await proofs.stop();
    }
  });
});
