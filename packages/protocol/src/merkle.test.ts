import { describe, expect, it } from 'vitest';
import { hash, toHex, utf8 } from './bytes.js';
import { inclusionProof, leafHash, merkleRoot, nodeHash, verifyInclusion } from './merkle.js';

const leaves = (n: number) => Array.from({ length: n }, (_, i) => utf8(`leaf-${i}`));

describe('merkle', () => {
  it('follows the RFC 9162 tree shape', () => {
    const [a, b, c] = leaves(3) as [Uint8Array, Uint8Array, Uint8Array];
    expect(merkleRoot([])).toEqual(hash());
    expect(merkleRoot([a])).toEqual(leafHash(a));
    expect(merkleRoot([a, b])).toEqual(nodeHash(leafHash(a), leafHash(b)));
    expect(merkleRoot([a, b, c])).toEqual(nodeHash(nodeHash(leafHash(a), leafHash(b)), leafHash(c)));
  });

  it('keeps leaves and nodes apart', () => {
    const [a, b] = leaves(2) as [Uint8Array, Uint8Array];
    const fakeLeaf = new Uint8Array([...leafHash(a), ...leafHash(b)]);
    expect(toHex(merkleRoot([fakeLeaf]))).not.toBe(toHex(merkleRoot([a, b])));
  });

  it('proves every leaf for tree sizes 1 to 17', () => {
    for (let n = 1; n <= 17; n++) {
      const data = leaves(n);
      const root = merkleRoot(data);
      data.forEach((leaf, i) => {
        const proof = inclusionProof(data, i);
        expect(verifyInclusion(leaf, i, n, proof, root)).toBe(true);
        if (n > 1) {
          expect(verifyInclusion(leaf, (i + 1) % n, n, proof, root)).toBe(false);
          expect(verifyInclusion(utf8('forged'), i, n, proof, root)).toBe(false);
        }
      });
    }
  });

  it('rejects out-of-range indexes', () => {
    const data = leaves(4);
    expect(() => inclusionProof(data, 4)).toThrow();
    expect(verifyInclusion(data[0] as Uint8Array, 4, 4, [], merkleRoot(data))).toBe(false);
  });
});
