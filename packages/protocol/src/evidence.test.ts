import { describe, expect, it } from 'vitest';
import { toHex } from './bytes.js';
import {
  childRef,
  encodeStopOffer,
  gateOfferDigest,
  observedSet,
  parentMap,
  saltedOrder,
  signGateOffer,
  signGateReturn,
  signRelease,
  signStopOffer,
  signStopReturn,
  stopOfferDigest,
  verifyGateEvidence,
  verifyReleaseEvidence,
  verifyStopEvidence,
  type GateEvidence,
  type GateOffer,
  type GateReturn,
  type ParentLink,
  type StopEvidence,
  type StopOffer,
} from './evidence.js';
import { keyPairFromSeed, type KeyPair } from './signing.js';

const key = (n: number): KeyPair => keyPairFromSeed(new Uint8Array(32).fill(n));
const pub = (k: KeyPair) => toHex(k.publicKey);

const guardian = key(1);
const driver = key(2);
const gate = key(3);
const driver2 = key(4);

const SALT = 'aa'.repeat(32);
const NONCE = '0f'.repeat(16);
const T0 = Date.UTC(2026, 10, 26, 6, 0, 0);
const kids = ['child-1', 'child-2', 'child-3', 'child-4'].map((id) => childRef(SALT, id));
const [c1, c2, c3, c4] = kids as [string, string, string, string];

function stop(overrides: Partial<StopOffer> = {}, capturedAt = T0 + 5_000, giverKey = guardian): StopEvidence {
  const offer: StopOffer = {
    event: 'H1',
    attestation: 'two_device',
    tripId: 'trip-demo-1',
    stopId: 'home:family-1',
    planVersion: 1,
    giverRole: 'guardian',
    receiverRole: 'driver',
    receiverKey: pub(driver),
    children: [
      { childRef: c1, priorReceipt: null },
      { childRef: c2, priorReceipt: null },
    ],
    nonce: NONCE,
    issuedAt: T0,
    expiresAt: T0 + 30_000,
    ...overrides,
  };
  const receiverSecret = overrides.receiverKey === pub(guardian) ? guardian.secretKey : driver.secretKey;
  const ret = { offerDigest: stopOfferDigest(offer), giverKey: pub(giverKey), capturedAt };
  return {
    offer,
    receiverSignature: signStopOffer(offer, receiverSecret),
    ret,
    giverSignature: signStopReturn(ret, giverKey.secretKey),
  };
}

describe('child refs and salted order', () => {
  it('is deterministic per trip salt and unlinkable across trips', () => {
    expect(childRef(SALT, 'child-1')).toBe(c1);
    expect(childRef('bb'.repeat(32), 'child-1')).not.toBe(c1);
    expect(c1).toMatch(/^[0-9a-f]{64}$/);
  });

  it('sorts by bytes and rejects duplicates', () => {
    const order = saltedOrder([c4, c2, c1, c3]);
    expect(order).toEqual([...kids].sort());
    expect(() => saltedOrder([c1, c1])).toThrow(/duplicate/);
  });
});

describe('stop handovers', () => {
  it('accepts a valid H1 and yields a receipt', () => {
    const v = verifyStopEvidence(stop());
    expect(v).toMatchObject({ ok: true, errors: [] });
    expect(v.receipt).toMatch(/^[0-9a-f]{64}$/);
  });

  it('encodes children in salted order regardless of input order', () => {
    const a = stop().offer;
    const b = { ...a, children: [...a.children].reverse() };
    expect(toHex(encodeStopOffer(a))).toBe(toHex(encodeStopOffer(b)));
  });

  it('pins the stop-offer layout (changing it must bump the domain version)', () => {
    expect(stopOfferDigest(stop().offer)).toBe(GOLDEN_STOP_OFFER_DIGEST);
  });

  it('rejects an offer changed after signing', () => {
    const e = stop();
    const v = verifyStopEvidence({ ...e, offer: { ...e.offer, planVersion: 2 } });
    expect(v.ok).toBe(false);
    expect(v.errors).toEqual(expect.arrayContaining(['offer_digest_mismatch', 'receiver_signature_invalid']));
  });

  it('rejects swapped signatures', () => {
    const e = stop();
    const v = verifyStopEvidence({ ...e, receiverSignature: e.giverSignature, giverSignature: e.receiverSignature });
    expect(v.errors).toEqual(['receiver_signature_invalid', 'giver_signature_invalid']);
  });

  it('enforces signer roles from the event table', () => {
    expect(verifyStopEvidence(stop({ giverRole: 'collector' })).errors).toContain('giver_role_not_allowed');
    expect(verifyStopEvidence(stop({ receiverRole: 'gate_staff' })).errors).toContain('receiver_role_not_allowed');
  });

  it('requires two distinct keys', () => {
    const v = verifyStopEvidence(stop({}, T0 + 5_000, driver));
    expect(v.errors).toContain('same_key_both_sides');
  });

  it('enforces the 30-second offer window', () => {
    expect(verifyStopEvidence(stop({ expiresAt: T0 + 30_001 })).errors).toContain('offer_ttl_too_long');
    expect(verifyStopEvidence(stop({}, T0 + 31_000)).errors).toContain('capture_outside_offer_window');
    expect(verifyStopEvidence(stop({}, T0 - 1)).errors).toContain('capture_outside_offer_window');
  });

  it('applies the parent rule shape', () => {
    expect(verifyStopEvidence(stop({ children: [{ childRef: c1, priorReceipt: 'cc'.repeat(32) }] })).errors).toContain(
      'prior_receipt_unexpected',
    );
    const h4 = stop({
      event: 'H4',
      giverRole: 'driver',
      receiverRole: 'guardian',
      receiverKey: pub(guardian),
      children: [{ childRef: c1, priorReceipt: null }],
    }, T0 + 5_000, driver);
    expect(verifyStopEvidence(h4).errors).toEqual(['prior_receipt_missing']);
  });

  it('accepts a driver transfer between two different drivers', () => {
    const e = stop(
      {
        event: 'driver_transfer',
        giverRole: 'driver',
        receiverRole: 'driver',
        receiverKey: pub(driver2),
        children: [{ childRef: c1, priorReceipt: 'cc'.repeat(32) }],
      },
      T0 + 5_000,
      driver,
    );
    const offer = e.offer;
    const ok = { ...e, receiverSignature: signStopOffer(offer, driver2.secretKey) };
    expect(verifyStopEvidence(ok)).toMatchObject({ ok: true });
  });

  it('does not yet accept SMS fallback evidence', () => {
    expect(verifyStopEvidence(stop({ attestation: 'sms_otp' })).errors).toContain('attestation_not_supported');
  });

  it('reports gate events as the wrong shape', () => {
    const e = stop();
    expect(verifyStopEvidence({ ...e, offer: { ...e.offer, event: 'H2' } }).errors).toEqual(['wrong_shape']);
  });
});

function gateBatch(opts: { receiverObserved?: string[]; giverObserved?: string[]; parents?: ParentLink[] } = {}) {
  const roster = [c1, c2, c3, c4];
  const receiverObserved = opts.receiverObserved ?? roster;
  const giverObserved = opts.giverObserved ?? roster;
  const parents = opts.parents ?? giverObserved.map((r) => ({ childRef: r, parentReceipt: 'dd'.repeat(32) }));

  const offer: GateOffer = {
    scope: { tripId: 'trip-demo-1', schoolId: 'school-a', phase: 'H2', batchId: 'batch-1', planVersion: 1 },
    giverRole: 'driver',
    receiverRole: 'gate_staff',
    receiverKey: pub(gate),
    ...observedSet(roster, receiverObserved),
    nonce: NONCE,
    issuedAt: T0,
    expiresAt: T0 + 30_000,
  };
  const ret: GateReturn = {
    offerDigest: gateOfferDigest(offer),
    giverKey: pub(driver),
    capturedAt: T0 + 8_000,
    ...observedSet(roster, giverObserved),
    ...parentMap(parents),
  };
  const evidence: GateEvidence = {
    offer,
    receiverSignature: signGateOffer(offer, gate.secretKey),
    ret,
    giverSignature: signGateReturn(ret, driver.secretKey),
    roster,
    receiverObserved,
    giverObserved,
    parents,
  };
  return evidence;
}

describe('gate batches', () => {
  it('moves every child when both sides observed the same set', () => {
    const e = gateBatch();
    expect(e.offer.observedRoot).toBe(e.ret.observedRoot);
    const v = verifyGateEvidence(e);
    expect(v.ok).toBe(true);
    expect(v.matched).toEqual(saltedOrder(kids));
    expect(Object.keys(v.riderReceipts)).toHaveLength(4);
    expect(new Set(Object.values(v.riderReceipts)).size).toBe(4);
  });

  it('keeps an unticked child with its holder', () => {
    const e = gateBatch({ receiverObserved: [c1, c2, c3] });
    expect(e.offer.observedRoot).not.toBe(e.ret.observedRoot);
    const v = verifyGateEvidence(e);
    expect(v.ok).toBe(true);
    expect(v.matched).not.toContain(c4);
    expect(v.giverOnly).toEqual([c4]);
    expect(v.receiverOnly).toEqual([]);
    expect(v.riderReceipts[c4]).toBeUndefined();
  });

  it('rejects a submitted set that differs from the signed root', () => {
    const e = gateBatch();
    const v = verifyGateEvidence({ ...e, giverObserved: [c1, c2], parents: e.parents.slice(0, 2) });
    expect(v.errors).toEqual(expect.arrayContaining(['giver_set_mismatch', 'parent_map_mismatch']));
  });

  it('requires a parent receipt for exactly the children the giver hands over', () => {
    const e = gateBatch({ parents: [c1, c2, c3].map((r) => ({ childRef: r, parentReceipt: 'dd'.repeat(32) })) });
    expect(verifyGateEvidence(e).errors).toContain('parent_map_not_observed_set');
  });

  it('rejects an observed child that is not on the roster', () => {
    const e = gateBatch();
    const stranger = childRef(SALT, 'child-99');
    expect(verifyGateEvidence({ ...e, receiverObserved: [...e.receiverObserved, stranger] }).errors).toEqual(['malformed']);
  });

  it('rejects the driver signing both sides', () => {
    const e = gateBatch();
    const offer = { ...e.offer, receiverKey: pub(driver) };
    const ret = { ...e.ret, offerDigest: gateOfferDigest(offer) };
    const v = verifyGateEvidence({
      ...e,
      offer,
      ret,
      receiverSignature: signGateOffer(offer, driver.secretKey),
      giverSignature: signGateReturn(ret, driver.secretKey),
    });
    expect(v.errors).toEqual(['same_key_both_sides']);
  });

  it('enforces gate roles for H3', () => {
    const e = gateBatch();
    const offer = { ...e.offer, scope: { ...e.offer.scope, phase: 'H3' as const } };
    expect(verifyGateEvidence({ ...e, offer }).errors).toEqual(
      expect.arrayContaining(['giver_role_not_allowed', 'receiver_role_not_allowed']),
    );
  });
});

describe('self-release', () => {
  const statement = {
    tripId: 'trip-demo-1',
    stopId: 'home:family-2',
    planVersion: 2,
    driverKey: pub(driver),
    children: [{ childRef: c3, priorReceipt: 'ee'.repeat(32) }],
    capturedAt: T0,
  };

  it('accepts a signed release with a prior receipt', () => {
    const v = verifyReleaseEvidence(statement, signRelease(statement, driver.secretKey));
    expect(v.ok).toBe(true);
  });

  it('rejects a release with no prior receipt or a wrong signer', () => {
    const noPrior = { ...statement, children: [{ childRef: c3, priorReceipt: null }] };
    expect(verifyReleaseEvidence(noPrior, signRelease(noPrior, driver.secretKey)).errors).toEqual(['prior_receipt_missing']);
    expect(verifyReleaseEvidence(statement, signRelease(statement, gate.secretKey)).errors).toEqual(['giver_signature_invalid']);
  });
});

describe('a full custody chain', () => {
  it('links H1 → H2 by the exact parent receipt', () => {
    const h1 = verifyStopEvidence(stop());
    expect(h1.ok).toBe(true);
    const parents = [c1, c2].map((r) => ({ childRef: r, parentReceipt: h1.receipt as string }));
    const e = gateBatch({ receiverObserved: [c1, c2], giverObserved: [c1, c2], parents });
    const h2 = verifyGateEvidence(e);
    expect(h2.ok).toBe(true);
    expect(h2.matched).toEqual(saltedOrder([c1, c2]));
  });
});

// Recompute only when the stop-offer layout intentionally changes, together with a new domain version.
const GOLDEN_STOP_OFFER_DIGEST = '268e224faadb2cb5eba673d5680e323cb2797d62ceb40e305368cdfdded5fd8a';
