// The shared Ed25519 vector (packages/protocol/src/vectors.ts), checked with
// the Plutus builtin the trip-seal validator will use for gate roots.
// fixtures/src/vector.test.ts checks these hex values match the TypeScript vector.

use aiken/builtin

// The vector-only key (seed = sha256("proofpath/ed25519-vector/v1")), not gate-a's.
const public_key: ByteArray =
  #"f7c2fbae3010ac9cb16936215018fc1d13c10f8c61c97e8546e401d1c521a1ee"

// domain "proofpath/gate-offer/v1" ‖ 0x0A ‖ encodeGateOffer(offer)
const signed_bytes: ByteArray =
  #"70726f6f66706174682f676174652d6f666665722f76310a02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0"

const signature: ByteArray =
  #"dbb7c1f91862fe85fe24f2b769afff55c8a5095b006bc405885b9e121d1b0ed599498a0ac11f87f99421042a9051e2a8588d0594553148d6b43a99f81dd2340a"

test gate_offer_vector_verifies() {
  builtin.verify_ed25519_signature(public_key, signed_bytes, signature)
}

test gate_offer_vector_rejects_missing_domain_tag() {
  // The domain tag is 24 bytes; without it the signature must not verify.
  !builtin.verify_ed25519_signature(
    public_key,
    builtin.slice_bytearray(24, 1000, signed_bytes),
    signature,
  )
}

test gate_offer_vector_rejects_tampered_byte() {
  let flipped =
    builtin.cons_bytearray(
      builtin.index_bytearray(signed_bytes, 0) + 1,
      builtin.slice_bytearray(1, 1000, signed_bytes),
    )
  !builtin.verify_ed25519_signature(public_key, flipped, signature)
}
