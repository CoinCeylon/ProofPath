import { createHash } from 'node:crypto';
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
const sha256 = (bytes: Uint8Array) => new Uint8Array(createHash('sha256').update(bytes).digest());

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

  it('signs the h2-school-a gate offer from the fixtures', () => {
    const examples = JSON.parse(read('../examples.json'));
    const ex = examples.examples.find((e: { name: string }) => e.name === 'h2-school-a');
    expect(V.domain).toBe(DOMAINS.gateOffer);
    expect(toHex(encodeGateOffer(ex.evidence.offer as GateOffer))).toBe(V.message);
  });

  it('uses a key no actor, device, issuer or credential holds, so the web app can ship it', () => {
    expect(toHex(sha256(new TextEncoder().encode('proofpath/ed25519-vector/v1')))).toBe(V.secretKey);
    const keys = JSON.parse(read('../keys.json'));
    const registry = JSON.parse(read('../registry.json'));
    const fixtureKeys = new Set<string>([
      ...[...keys.issuers, ...keys.actors, ...keys.devices].flatMap(
        (k: { publicKeyHex: string; secretKeyHex: string }) => [k.publicKeyHex, k.secretKeyHex],
      ),
      ...registry.registry.issuers.map((i: { publicKey: string }) => i.publicKey),
      ...registry.registry.credentials.map((c: { publicKey: string }) => c.publicKey),
      ...Object.keys(registry.holders ?? {}),
    ]);
    expect(fixtureKeys.has(V.publicKey)).toBe(false);
    expect(fixtureKeys.has(V.secretKey)).toBe(false);
  });

  it('is the same vector the Aiken test verifies', () => {
    const ak = read('../../contracts/aiken/lib/proofpath/vectors.ak');
    const constant = (name: string) => ak.match(new RegExp(`const ${name}: ByteArray =\\s*#"([0-9a-f]+)"`))?.[1];
    expect(constant('public_key')).toBe(V.publicKey);
    expect(constant('signed_bytes')).toBe(V.signedBytes);
    expect(constant('signature')).toBe(V.signature);
  });
});
