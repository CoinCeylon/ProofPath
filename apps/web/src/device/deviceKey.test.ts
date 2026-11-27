import { describe, expect, it } from 'vitest';
import { ED25519_VECTOR as V, fromHex, generateKeyPair, toHex, verify } from '@proofpath/protocol';
import { openSeed, PBKDF2_ROUNDS, sealSeed, WrongPinError } from './pinEnvelope.js';
import { unlockEnvelope } from './deviceKey.js';

const FAST = 1_000; // keep most tests quick; one test uses the real round count

describe('PIN envelope', () => {
  it('unlocks the shared vector seed and reproduces its signature', async () => {
    const env = await sealSeed(fromHex(V.secretKey), V.publicKey, '482913');
    expect(env.rounds).toBe(PBKDF2_ROUNDS);
    expect(env.ciphertext).not.toContain(V.secretKey);
    const signer = await unlockEnvelope(env, '482913');
    expect(toHex(signer.sign(V.domain, fromHex(V.message)))).toBe(V.signature);
  });

  it('rejects a wrong PIN', async () => {
    const env = await sealSeed(fromHex(V.secretKey), V.publicKey, '482913', FAST);
    await expect(openSeed(env, '482914')).rejects.toBeInstanceOf(WrongPinError);
    await expect(openSeed(env, 'abc')).rejects.toBeInstanceOf(WrongPinError);
  });

  it('refuses PINs that are not 6 to 12 digits', async () => {
    for (const pin of ['12345', '1234567890123', '12a456', '']) {
      await expect(sealSeed(fromHex(V.secretKey), V.publicKey, pin, FAST)).rejects.toThrow('6 to 12 digits');
    }
  });

  it('fails when the envelope is paired with another public key', async () => {
    const env = await sealSeed(fromHex(V.secretKey), V.publicKey, '482913', FAST);
    const other = toHex(generateKeyPair().publicKey);
    await expect(openSeed({ ...env, publicKey: other }, '482913')).rejects.toBeInstanceOf(WrongPinError);
  });

  it('uses a fresh salt and IV each time', async () => {
    const a = await sealSeed(fromHex(V.secretKey), V.publicKey, '482913', FAST);
    const b = await sealSeed(fromHex(V.secretKey), V.publicKey, '482913', FAST);
    expect(a.salt).not.toBe(b.salt);
    expect(a.iv).not.toBe(b.iv);
    expect(a.ciphertext).not.toBe(b.ciphertext);
  });
});

describe('device signer', () => {
  it('signs a fresh key verifiably, then wipes it on lock', async () => {
    const k = generateKeyPair();
    const env = await sealSeed(k.secretKey, toHex(k.publicKey), '700001', FAST);
    const signer = await unlockEnvelope(env, '700001');
    const msg = new TextEncoder().encode('trip-demo-1');
    const sig = signer.sign('proofpath/stop-offer/v1', msg);
    expect(verify('proofpath/stop-offer/v1', msg, sig, k.publicKey)).toBe(true);
    signer.lock();
    expect(signer.locked).toBe(true);
    expect(() => signer.sign('proofpath/stop-offer/v1', msg)).toThrow('locked');
  });
});
