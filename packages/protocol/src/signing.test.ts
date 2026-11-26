import { describe, expect, it } from 'vitest';
import { fromHex, toHex } from './bytes.js';
import { generateKeyPair, sign, verify } from './signing.js';
import { PHASE_RULES } from './custody.js';

const msg = new TextEncoder().encode('trip-1|H1|child-7');

describe('signing', () => {
  it('verifies a signature made in the same domain', () => {
    const k = generateKeyPair();
    const sig = sign('proofpath/stop-handover/v0', msg, k.secretKey);
    expect(verify('proofpath/stop-handover/v0', msg, sig, k.publicKey)).toBe(true);
  });

  it('rejects the same signature in another domain', () => {
    const k = generateKeyPair();
    const sig = sign('proofpath/stop-handover/v0', msg, k.secretKey);
    expect(verify('proofpath/gate-root/v0', msg, sig, k.publicKey)).toBe(false);
  });

  it('rejects a tampered message or the wrong key', () => {
    const k = generateKeyPair();
    const other = generateKeyPair();
    const sig = sign('proofpath/stop-handover/v0', msg, k.secretKey);
    const tampered = msg.slice();
    tampered[0] = (tampered[0] ?? 0) ^ 1;
    expect(verify('proofpath/stop-handover/v0', tampered, sig, k.publicKey)).toBe(false);
    expect(verify('proofpath/stop-handover/v0', msg, sig, other.publicKey)).toBe(false);
  });

  it('rejects malformed domains', () => {
    const k = generateKeyPair();
    expect(() => sign('stop-handover', msg, k.secretKey)).toThrow();
  });

  it('round-trips hex', () => {
    const k = generateKeyPair();
    expect(fromHex(toHex(k.publicKey))).toEqual(k.publicKey);
  });
});

describe('custody path', () => {
  it('moves the child guardian → driver → school → driver → guardian', () => {
    expect(['H1', 'H2', 'H3', 'H4'].map((p) => PHASE_RULES[p as keyof typeof PHASE_RULES].holderAfter)).toEqual([
      'driver',
      'school',
      'driver',
      'guardian',
    ]);
  });
});
