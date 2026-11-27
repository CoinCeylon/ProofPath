// The shared Ed25519 vector (packages/protocol/src/vectors.ts), checked with
// the Plutus builtin the trip-seal validator will use for gate roots.
// fixtures/src/vector.test.ts checks these hex values match the TypeScript vector.

use aiken/builtin

const public_key: ByteArray =
  #"11867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5"

// domain "proofpath/gate-offer/v1" ‖ 0x0A ‖ encodeGateOffer(offer)
const signed_bytes: ByteArray =
  #"70726f6f66706174682f676174652d6f666665722f76310a02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0"

const signature: ByteArray =
  #"3c0bc73cbb108a79dd4333c29dfc2aa98292bbe389d92dab76d84f0e63126a36b021bbeca8db4f16cbe6089986fc1d69f2e0067039ab74953d5b1b7fc5375b0f"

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
