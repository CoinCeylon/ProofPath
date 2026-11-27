import { DOMAINS } from './evidence.js';

// One fixed Ed25519 vector that every verifier must agree on: the protocol
// tests (Node), the phone check (browser) and the Aiken verifier test
// (contracts/aiken/lib/proofpath/vectors.ak) all check these exact bytes, so a
// difference in key, message or domain encoding shows up before gate roots
// are verified anywhere.
//
// It is the gate offer gate-a signs in the `h2-school-a` example of
// fixtures/examples.json. The secret key is the public test key from
// fixtures/keys.json. fixtures/src/vector.test.ts checks those files and the Aiken test still agree.

export const ED25519_VECTOR = {
  name: 'h2-school-a gate offer, signed by gate-a',
  domain: DOMAINS.gateOffer,
  /** 32-byte test seed (fixtures/keys.json, gate-a). Test data only. */
  secretKey: '063dba4ad8f8e43f9cfe8d56dd1d302e8dbbb8ca19aa03f533e566dc9c8c8b6a',
  publicKey: '11867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5',
  /** encodeGateOffer(offer), without the domain tag. */
  message:
    '02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0',
  /** domain ‖ 0x0A ‖ message: the exact bytes Ed25519 signs, and what an on-chain verifier is given. */
  signedBytes:
    '70726f6f66706174682f676174652d6f666665722f76310a02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0',
  signature:
    '3c0bc73cbb108a79dd4333c29dfc2aa98292bbe389d92dab76d84f0e63126a36b021bbeca8db4f16cbe6089986fc1d69f2e0067039ab74953d5b1b7fc5375b0f',
} as const;
