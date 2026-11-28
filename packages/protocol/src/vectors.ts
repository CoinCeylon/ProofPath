import { DOMAINS } from './evidence.js';

// One fixed Ed25519 vector that every verifier must agree on: the protocol
// tests (Node), the phone check (browser) and the Aiken verifier test
// (contracts/aiken/lib/proofpath/vectors.ak) all check these exact bytes, so a
// difference in key, message or domain encoding shows up before gate roots
// are verified anywhere.
//
// The message is the gate offer from the `h2-school-a` example of
// fixtures/examples.json, but it is signed with a key that exists only for
// this vector: seed = sha256("proofpath/ed25519-vector/v1"). That key is in no
// registry and belongs to no actor, so shipping it in the web app (the phone
// check) lets nobody sign as anyone. fixtures/src/vector.test.ts checks the
// message still matches the example, the key stays out of the fixtures, and
// the Aiken test still agrees.

export const ED25519_VECTOR = {
  name: 'h2-school-a gate offer, signed by the vector-only key',
  domain: DOMAINS.gateOffer,
  /** 32-byte seed: sha256("proofpath/ed25519-vector/v1"). Vector only, never a real signer. */
  secretKey: 'e30513793c741dabcbb6bbd6fc583a5e15768ee6f41a1ffe0e04915dc02cd9e4',
  publicKey: 'f7c2fbae3010ac9cb16936215018fc1d13c10f8c61c97e8546e401d1c521a1ee',
  /** encodeGateOffer(offer), without the domain tag. */
  message:
    '02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0',
  /** domain ‖ 0x0A ‖ message: the exact bytes Ed25519 signs, and what an on-chain verifier is given. */
  signedBytes:
    '70726f6f66706174682f676174652d6f666665722f76310a02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0',
  signature:
    'dbb7c1f91862fe85fe24f2b769afff55c8a5095b006bc405885b9e121d1b0ed599498a0ac11f87f99421042a9051e2a8588d0594553148d6b43a99f81dd2340a',
} as const;
