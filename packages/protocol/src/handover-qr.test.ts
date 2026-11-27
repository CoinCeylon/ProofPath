import { describe, expect, it } from 'vitest';
import { toHex, utf8 } from './bytes.js';
import {
  CLOCK_SKEW_MS,
  checkGatePair,
  checkOfferWindow,
  checkStopPair,
  decodeHandoverQr,
  encodeHandoverQr,
  fromBase45,
  gateReturnFor,
  newNonce,
  offerWindow,
  QR_PREFIX,
  QrError,
  stopReturnFor,
  toBase45,
} from './handover-qr.js';
import {
  childRef,
  observedSet,
  parentMap,
  signGateOffer,
  signGateReturn,
  signStopOffer,
  signStopReturn,
  stopReceipt,
  stopOfferDigest,
  stopReturnDigest,
  type GateOffer,
  type StopOffer,
} from './evidence.js';
import { generateKeyPair } from './signing.js';

const salt = '11'.repeat(32);
const [c1, c2, c3] = ['child-1', 'child-2', 'child-3'].map((id) => childRef(salt, id)) as [string, string, string];
const driver = generateKeyPair();
const guardian = generateKeyPair();
const gate = generateKeyPair();
const T0 = 1_795_654_800_000;

function h1Offer(now = T0): StopOffer {
  return {
    event: 'H1',
    attestation: 'two_device',
    tripId: 'trip-demo-1',
    stopId: 'home:family-1',
    planVersion: 1,
    giverRole: 'guardian',
    receiverRole: 'driver',
    receiverKey: toHex(driver.publicKey),
    children: [
      { childRef: c1, priorReceipt: null },
      { childRef: c2, priorReceipt: null },
    ],
    nonce: newNonce(),
    ...offerWindow(now),
  };
}

function h2Offer(observed: string[], now = T0): GateOffer {
  return {
    scope: { tripId: 'trip-demo-1', schoolId: 'school-a', phase: 'H2', batchId: 'b1', planVersion: 1 },
    giverRole: 'driver',
    receiverRole: 'gate_staff',
    receiverKey: toHex(gate.publicKey),
    ...observedSet([c1, c2, c3], observed),
    nonce: newNonce(),
    ...offerWindow(now),
  };
}

describe('base45 (RFC 9285 examples)', () => {
  it('encodes and decodes the RFC vectors', () => {
    expect(toBase45(utf8('AB'))).toBe('BB8');
    expect(toBase45(utf8('Hello!!'))).toBe('%69 VD92EX0');
    expect(toBase45(utf8('base-45'))).toBe('UJCLQE7W581');
    expect(new TextDecoder().decode(fromBase45('QED8WEX0'))).toBe('ietf!');
  });

  it('rejects bad input', () => {
    expect(() => fromBase45('GGW')).toThrow(); // 65535 + 1
    expect(() => fromBase45('A')).toThrow();
    expect(() => fromBase45('ab')).toThrow();
  });

  it('round-trips random bytes', () => {
    for (let n = 0; n < 40; n++) {
      const bytes = crypto.getRandomValues(new Uint8Array(n));
      expect(fromBase45(toBase45(bytes))).toEqual(bytes);
    }
  });
});

describe('stop handover QR', () => {
  it('round-trips the offer and the return, and the pair gives the stop receipt', () => {
    const offer = h1Offer();
    const offerText = encodeHandoverQr({ kind: 'stop-offer', offer, signature: signStopOffer(offer, driver.secretKey) });
    expect(offerText.startsWith(QR_PREFIX)).toBe(true);
    expect(/^[0-9A-Z $%*+\-./:]+$/.test(offerText)).toBe(true); // QR alphanumeric mode

    const scanned = decodeHandoverQr(offerText);
    if (scanned.kind !== 'stop-offer') throw new Error('wrong kind');
    expect(scanned.offer).toEqual({ ...offer, children: scanned.offer.children });
    expect(new Set(scanned.offer.children.map((c) => c.childRef))).toEqual(new Set([c1, c2]));

    const ret = stopReturnFor(scanned.offer, toHex(guardian.publicKey), T0 + 4_000);
    const retText = encodeHandoverQr({ kind: 'stop-return', ret, signature: signStopReturn(ret, guardian.secretKey) });
    const back = decodeHandoverQr(retText);
    if (back.kind !== 'stop-return') throw new Error('wrong kind');

    const verdict = checkStopPair(offer, scanned.signature, back.ret, back.signature);
    expect(verdict).toEqual({ ok: true, errors: [], receipt: stopReceipt(stopOfferDigest(offer), stopReturnDigest(ret)) });
  });

  it('fits a family of four in a phone-sized code', () => {
    const offer = { ...h1Offer(), children: [c1, c2, c3, childRef(salt, 'child-4')].map((r) => ({ childRef: r, priorReceipt: 'ab'.repeat(32) })) };
    const text = encodeHandoverQr({ kind: 'stop-offer', offer: { ...offer, event: 'H4', giverRole: 'driver', receiverRole: 'guardian' }, signature: '00'.repeat(64) });
    expect(text.length).toBeLessThan(700);
  });

  it('rejects a tampered code, a foreign code and a non-canonical body', () => {
    const offer = h1Offer();
    const text = encodeHandoverQr({ kind: 'stop-offer', offer, signature: signStopOffer(offer, driver.secretKey) });
    const code = (t: string) => {
      try {
        decodeHandoverQr(t);
        return 'ok';
      } catch (e) {
        return (e as QrError).code;
      }
    };
    expect(code('https://example.com')).toBe('not_proofpath');
    expect(code(`${QR_PREFIX}abc`)).toBe('bad_encoding');
    // Flip one base45 character inside the signed body.
    const i = 40;
    const flipped = text.slice(0, i) + (text[i] === '0' ? '1' : '0') + text.slice(i + 1);
    expect(['signature_invalid', 'malformed', 'bad_encoding']).toContain(code(flipped));
    // A signature by a key other than the one in the offer.
    const forged = encodeHandoverQr({ kind: 'stop-offer', offer, signature: signStopOffer(offer, guardian.secretKey) });
    expect(code(forged)).toBe('signature_invalid');
  });

  it('flags a return for a different offer', () => {
    const offer = h1Offer();
    const other = h1Offer();
    const ret = stopReturnFor(other, toHex(guardian.publicKey), T0 + 1_000);
    const v = checkStopPair(offer, signStopOffer(offer, driver.secretKey), ret, signStopReturn(ret, guardian.secretKey));
    expect(v.ok).toBe(false);
    expect(v.errors).toContain('offer_digest_mismatch');
  });
});

describe('offer window when scanning', () => {
  const offer = h1Offer();
  it('accepts inside the window and a slightly fast receiver clock', () => {
    expect(checkOfferWindow(offer, T0 + 10_000)).toBeNull();
    expect(checkOfferWindow(offer, T0 - CLOCK_SKEW_MS)).toBeNull();
  });
  it('rejects after expiry or far before issue', () => {
    expect(checkOfferWindow(offer, T0 + 30_001)).toBe('offer_expired');
    expect(checkOfferWindow(offer, T0 - CLOCK_SKEW_MS - 1)).toBe('offer_not_yet_valid');
    expect(checkOfferWindow({ issuedAt: T0, expiresAt: T0 + 60_000 }, T0)).toBe('offer_ttl_too_long');
  });
  it('moves a slow giver clock up to the issue time so the pair verifies', () => {
    const ret = stopReturnFor(offer, toHex(guardian.publicKey), T0 - 2_000);
    expect(ret.capturedAt).toBe(T0);
    const v = checkStopPair(offer, signStopOffer(offer, driver.secretKey), ret, signStopReturn(ret, guardian.secretKey));
    expect(v.ok).toBe(true);
  });
});

describe('gate batch QR', () => {
  const parents = (refs: string[]) => parentMap(refs.map((r) => ({ childRef: r, parentReceipt: 'cd'.repeat(32) })));

  it('round-trips and reports equal observed sets', () => {
    const offer = h2Offer([c1, c2, c3]);
    const offerQr = decodeHandoverQr(encodeHandoverQr({ kind: 'gate-offer', offer, signature: signGateOffer(offer, gate.secretKey) }));
    if (offerQr.kind !== 'gate-offer') throw new Error('wrong kind');
    expect(offerQr.offer).toEqual(offer);

    const ret = gateReturnFor(offer, toHex(driver.publicKey), observedSet([c1, c2, c3], [c1, c2, c3]), parents([c1, c2, c3]), T0 + 3_000);
    const retQr = decodeHandoverQr(encodeHandoverQr({ kind: 'gate-return', ret, signature: signGateReturn(ret, driver.secretKey) }));
    if (retQr.kind !== 'gate-return') throw new Error('wrong kind');
    expect(retQr.ret).toEqual(ret);

    const v = checkGatePair(offer, offerQr.signature, retQr.ret, retQr.signature);
    expect(v.ok).toBe(true);
    expect(v.sameSet).toBe(true);
    expect(v.receipt).toMatch(/^[0-9a-f]{64}$/);
  });

  it('still gives a valid pair when one rider is unticked, but flags the sets as different', () => {
    const offer = h2Offer([c1, c3]); // gate staff missed child-2
    const ret = gateReturnFor(offer, toHex(driver.publicKey), observedSet([c1, c2, c3], [c1, c2, c3]), parents([c1, c2, c3]), T0 + 3_000);
    const v = checkGatePair(offer, signGateOffer(offer, gate.secretKey), ret, signGateReturn(ret, driver.secretKey));
    expect(v.ok).toBe(true);
    expect(v.sameSet).toBe(false);
  });

  it('rejects a giver signing with the receiver key', () => {
    const offer = h2Offer([c1]);
    const ret = gateReturnFor(offer, toHex(gate.publicKey), observedSet([c1, c2, c3], [c1]), parents([c1]), T0 + 1_000);
    const v = checkGatePair(offer, signGateOffer(offer, gate.secretKey), ret, signGateReturn(ret, gate.secretKey));
    expect(v.errors).toContain('same_key_both_sides');
  });
});
