import { describe, expect, it } from 'vitest';
import { randomBytes, toHex } from './bytes.js';
import {
  checkCollectorBinding,
  collectorBindingDigest,
  collectorFingerprint,
  encodeCollectorBinding,
  signCollectorApproval,
  signCollectorBinding,
  signWitnessUpload,
  verifyWitnessUpload,
  type CollectorBinding,
} from './collector-pass.js';
import { generateKeyPair } from './signing.js';

const collector = generateKeyPair();
const guardian = generateKeyPair();
const childA = toHex(randomBytes(32));
const childB = toHex(randomBytes(32));

const binding: CollectorBinding = {
  tripId: 'trip-demo-1',
  planVersion: 2,
  stopId: 'gate:school-b',
  childRefs: [childB, childA],
  collectorKey: toHex(collector.publicKey),
  passCommitment: toHex(randomBytes(32)),
};

const signed = () => ({
  collectorSignature: signCollectorBinding(binding, collector.secretKey),
  guardianSignature: signCollectorApproval(binding, guardian.secretKey),
});

describe('collector binding', () => {
  it('accepts a binding signed by the collector and approved by the guardian', () => {
    const s = signed();
    expect(checkCollectorBinding(binding, s.collectorSignature, toHex(guardian.publicKey), s.guardianSignature)).toEqual([]);
  });

  it('encodes the same children in any order to the same bytes', () => {
    const swapped = { ...binding, childRefs: [childA, childB] };
    expect(toHex(encodeCollectorBinding(swapped))).toBe(toHex(encodeCollectorBinding(binding)));
    expect(collectorBindingDigest(swapped)).toBe(collectorBindingDigest(binding));
  });

  it('rejects the approval when any bound field changes', () => {
    const s = signed();
    const changes: Partial<CollectorBinding>[] = [
      { planVersion: 3 },
      { stopId: 'gate:school-a' },
      { childRefs: [childA] },
      { tripId: 'trip-demo-2' },
      { passCommitment: toHex(randomBytes(32)) },
    ];
    for (const change of changes) {
      const errors = checkCollectorBinding({ ...binding, ...change }, s.collectorSignature, toHex(guardian.publicKey), s.guardianSignature);
      expect(errors).toEqual(['collector_signature_invalid', 'guardian_signature_invalid']);
    }
  });

  it('does not accept the collector signature as the guardian approval', () => {
    const s = signed();
    expect(checkCollectorBinding(binding, s.collectorSignature, binding.collectorKey, s.collectorSignature)).toEqual([
      'guardian_signature_invalid',
    ]);
  });

  it('rejects a binding with no children, a repeated child or a bad stop', () => {
    const s = signed();
    for (const bad of [{ childRefs: [] }, { childRefs: [childA, childA] }, { stopId: 'school-b' }]) {
      expect(checkCollectorBinding({ ...binding, ...bad }, s.collectorSignature, toHex(guardian.publicKey), s.guardianSignature)).toEqual([
        'malformed_binding',
      ]);
    }
  });

  it('changes the fingerprint when the key or the commitment changes', () => {
    const fp = collectorFingerprint(binding.collectorKey, binding.passCommitment);
    expect(fp).toMatch(/^[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}-[0-9A-F]{4}$/);
    expect(collectorFingerprint(toHex(generateKeyPair().publicKey), binding.passCommitment)).not.toBe(fp);
    expect(collectorFingerprint(binding.collectorKey, toHex(randomBytes(32)))).not.toBe(fp);
  });
});

describe('witness upload', () => {
  const secret = randomBytes(32);
  const digest = collectorBindingDigest(binding);
  const nonce = toHex(randomBytes(16));

  it('verifies against the bound collector key and the same secret', () => {
    const auth = signWitnessUpload(digest, secret, collector.secretKey, 1_000, nonce);
    expect(verifyWitnessUpload(auth, secret, binding.collectorKey)).toBe(true);
  });

  it('fails for another secret, another key or a changed time', () => {
    const auth = signWitnessUpload(digest, secret, collector.secretKey, 1_000, nonce);
    expect(verifyWitnessUpload(auth, randomBytes(32), binding.collectorKey)).toBe(false);
    expect(verifyWitnessUpload(auth, secret, toHex(guardian.publicKey))).toBe(false);
    expect(verifyWitnessUpload({ ...auth, issuedAt: 2_000 }, secret, binding.collectorKey)).toBe(false);
  });
});
