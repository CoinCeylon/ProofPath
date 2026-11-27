import {
  CompactTypeBytes,
  CompactTypeMerkleTreeDigest,
  CompactTypeMerkleTreePath,
  StateBoundedMerkleTree,
  type AlignedValue,
} from '@midnight-ntwrk/compact-runtime';

// A plan's collector set, built off chain by the coordinator with the same
// Merkle tree the Midnight ledger uses. The contract stores only the root;
// each collector's witness supplies the path to their pass commitment.

/** Must match MerkleTreePath<8, Bytes<32>> in collector.compact. */
export const COLLECTOR_TREE_DEPTH = 8;

export interface MerkleTreeDigest {
  field: bigint;
}

export interface MerkleTreePath {
  leaf: Uint8Array;
  path: { sibling: MerkleTreeDigest; goes_left: boolean }[];
}

const bytes32 = new CompactTypeBytes(32);
const pathType = new CompactTypeMerkleTreePath(COLLECTOR_TREE_DEPTH, bytes32);

const aligned = (b: Uint8Array): AlignedValue => ({ value: bytes32.toValue(b), alignment: bytes32.alignment() });
const sameBytes = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

export interface CollectorSet {
  /** Goes into publishPlan as collectorsRoot. */
  root: MerkleTreeDigest;
  /** The witness path for a pass commitment in this set, or undefined if it isn't in it. */
  pathFor(commitment: Uint8Array): MerkleTreePath | undefined;
}

/** Builds the collector set for one trip and plan version from its pass commitments. */
export function collectorSet(commitments: readonly Uint8Array[]): CollectorSet {
  if (commitments.length > 2 ** COLLECTOR_TREE_DEPTH) throw new Error(`at most ${2 ** COLLECTOR_TREE_DEPTH} collectors per plan`);
  let tree = new StateBoundedMerkleTree(COLLECTOR_TREE_DEPTH);
  commitments.forEach((c, i) => {
    tree = tree.update(BigInt(i), aligned(c));
  });
  tree = tree.rehash();
  const rootValue = tree.root();
  if (!rootValue) throw new Error('collector set has no root');
  const root = CompactTypeMerkleTreeDigest.fromValue([...rootValue.value]);

  return {
    root,
    pathFor(commitment) {
      const index = commitments.findIndex((c) => sameBytes(c, commitment));
      if (index < 0) return undefined;
      return pathType.fromValue([...tree.pathForLeaf(BigInt(index), aligned(commitment)).value]);
    },
  };
}
