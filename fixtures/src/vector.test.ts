import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  DOMAINS,
  domainSeparated,
  ED25519_VECTOR as V,
  encodeGateOffer,
  fromHex,
  keyPairFromSeed,
  sign,
  toHex,
  verify,
  type GateOffer,
} from '@proofpath/protocol';

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

describe('shared Ed25519 vector', () => {
  it('derives the public key from the seed and reproduces the signature', () => {
    const k = keyPairFromSeed(fromHex(V.secretKey));
    expect(toHex(k.publicKey)).toBe(V.publicKey);
    expect(toHex(sign(V.domain, fromHex(V.message), k.secretKey))).toBe(V.signature);
    expect(verify(V.domain, fromHex(V.message), fromHex(V.signature), fromHex(V.publicKey))).toBe(true);
  });

  it('signs exactly domain ‖ 0x0A ‖ message', () => {
    expect(toHex(domainSeparated(V.domain, fromHex(V.message)))).toBe(V.signedBytes);
  });

  it('matches the h2-school-a example and gate-a test key in fixtures', () => {
    const examples = JSON.parse(read('../examples.json'));
    const keys = JSON.parse(read('../keys.json'));
    const ex = examples.examples.find((e: { name: string }) => e.name === 'h2-school-a');
    const gateA = keys.actors.find((a: { actorId: string }) => a.actorId === 'gate-a');
    expect(V.domain).toBe(DOMAINS.gateOffer);
    expect(toHex(encodeGateOffer(ex.evidence.offer as GateOffer))).toBe(V.message);
    expect(ex.evidence.receiverSignature).toBe(V.signature);
    expect(gateA.publicKeyHex).toBe(V.publicKey);
    expect(gateA.secretKeyHex).toBe(V.secretKey);
  });

  it('is the same vector the Aiken test verifies', () => {
    const ak = read('../../contracts/aiken/lib/proofpath/vectors.ak');
    const constant = (name: string) => ak.match(new RegExp(`const ${name}: ByteArray =\\s*#"([0-9a-f]+)"`))?.[1];
    expect(constant('public_key')).toBe(V.publicKey);
    expect(constant('signed_bytes')).toBe(V.signedBytes);
    expect(constant('signature')).toBe(V.signature);
  });
});
