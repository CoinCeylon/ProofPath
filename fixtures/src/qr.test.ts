import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  checkGatePair,
  checkStopPair,
  decodeHandoverQr,
  encodeHandoverQr,
  type GateEvidence,
  type HandoverQr,
  type StopEvidence,
} from '@proofpath/protocol';

// Every signed example survives the trip through a QR code unchanged, and a
// phone checking the scanned pair agrees with the expected outcome.

interface Example {
  name: string;
  kind: 'stop' | 'gate' | 'release';
  evidence: StopEvidence | GateEvidence;
  expected: { ok: boolean; receipt?: string | null };
}

const examples: Example[] = JSON.parse(readFileSync(new URL('../examples.json', import.meta.url), 'utf8')).examples;

function roundTrip(qr: HandoverQr): HandoverQr {
  return decodeHandoverQr(encodeHandoverQr(qr));
}

describe('fixture examples through QR codes', () => {
  for (const ex of examples.filter((e) => e.kind === 'stop')) {
    it(`${ex.name}: stop offer and return`, () => {
      const e = ex.evidence as StopEvidence;
      expect(roundTrip({ kind: 'stop-offer', offer: e.offer, signature: e.receiverSignature })).toEqual({
        kind: 'stop-offer',
        offer: { ...e.offer, children: expect.arrayContaining(e.offer.children) },
        signature: e.receiverSignature,
      });
      expect(roundTrip({ kind: 'stop-return', ret: e.ret, signature: e.giverSignature })).toEqual({
        kind: 'stop-return',
        ret: e.ret,
        signature: e.giverSignature,
      });
      const v = checkStopPair(e.offer, e.receiverSignature, e.ret, e.giverSignature);
      expect(v.ok).toBe(ex.expected.ok);
      if (ex.expected.ok) expect(v.receipt).toBe(ex.expected.receipt);
    });
  }

  for (const ex of examples.filter((e) => e.kind === 'gate')) {
    it(`${ex.name}: gate offer and return`, () => {
      const e = ex.evidence as GateEvidence;
      expect(roundTrip({ kind: 'gate-offer', offer: e.offer, signature: e.receiverSignature })).toEqual({
        kind: 'gate-offer',
        offer: e.offer,
        signature: e.receiverSignature,
      });
      expect(roundTrip({ kind: 'gate-return', ret: e.ret, signature: e.giverSignature })).toEqual({
        kind: 'gate-return',
        ret: e.ret,
        signature: e.giverSignature,
      });
      const v = checkGatePair(e.offer, e.receiverSignature, e.ret, e.giverSignature);
      expect(v.ok).toBe(true);
      if (ex.expected.ok) expect(v.receipt).toBe(ex.expected.receipt);
      expect(v.sameSet).toBe(e.offer.observedRoot === e.ret.observedRoot);
    });
  }
});
