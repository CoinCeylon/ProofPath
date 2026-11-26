import { concat, equalBytes, hash } from './bytes.js';

// Merkle trees as defined in RFC 9162 (Certificate Transparency v2), using
// BLAKE2b-256. Leaves and inner nodes get different prefixes so a leaf can
// never be passed off as a node. Used for gate observed sets, giver parent
// maps and (28 Nov) family inclusion paths in the daily seal.

const LEAF = Uint8Array.of(0x00);
const NODE = Uint8Array.of(0x01);

export function leafHash(data: Uint8Array): Uint8Array {
  return hash(LEAF, data);
}

export function nodeHash(left: Uint8Array, right: Uint8Array): Uint8Array {
  return hash(NODE, left, right);
}

/** Largest power of two strictly less than n (n >= 2). */
function split(n: number): number {
  let k = 1;
  while (k * 2 < n) k *= 2;
  return k;
}

function rootOfHashes(leaves: readonly Uint8Array[]): Uint8Array {
  if (leaves.length === 0) return hash(concat());
  if (leaves.length === 1) return leaves[0] as Uint8Array;
  const k = split(leaves.length);
  return nodeHash(rootOfHashes(leaves.slice(0, k)), rootOfHashes(leaves.slice(k)));
}

/** Root over the given leaf data, in the order given. The empty tree is BLAKE2b-256 of no bytes. */
export function merkleRoot(leafData: readonly Uint8Array[]): Uint8Array {
  return rootOfHashes(leafData.map(leafHash));
}

function pathOf(index: number, leaves: readonly Uint8Array[]): Uint8Array[] {
  if (leaves.length <= 1) return [];
  const k = split(leaves.length);
  return index < k
    ? [...pathOf(index, leaves.slice(0, k)), rootOfHashes(leaves.slice(k))]
    : [...pathOf(index - k, leaves.slice(k)), rootOfHashes(leaves.slice(0, k))];
}

/** Audit path for the leaf at `index`. */
export function inclusionProof(leafData: readonly Uint8Array[], index: number): Uint8Array[] {
  if (!Number.isInteger(index) || index < 0 || index >= leafData.length) throw new Error('index out of range');
  return pathOf(index, leafData.map(leafHash));
}

/** RFC 9162 section 2.1.3.2. */
export function verifyInclusion(
  leaf: Uint8Array,
  index: number,
  treeSize: number,
  proof: readonly Uint8Array[],
  root: Uint8Array,
): boolean {
  if (!Number.isInteger(index) || index < 0 || index >= treeSize) return false;
  let fn = index;
  let sn = treeSize - 1;
  let r = leafHash(leaf);
  for (const p of proof) {
    if (sn === 0) return false;
    if (fn % 2 === 1 || fn === sn) {
      r = nodeHash(p, r);
      if (fn % 2 === 0) {
        while (fn % 2 === 0 && fn !== 0) {
          fn = Math.floor(fn / 2);
          sn = Math.floor(sn / 2);
        }
      }
    } else {
      r = nodeHash(r, p);
    }
    fn = Math.floor(fn / 2);
    sn = Math.floor(sn / 2);
  }
  return sn === 0 && equalBytes(r, root);
}
