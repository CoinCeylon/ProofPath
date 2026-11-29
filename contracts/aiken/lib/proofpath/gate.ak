// Gate batch evidence as the devices sign it, read back on chain.
//
// The bytes are exactly what encodeGateOffer and encodeGateReturn write in
// packages/protocol/src/evidence.ts (layouts in packages/protocol/EVIDENCE.md).
// Each side signs `domain ‖ 0x0A ‖ message` with Ed25519, so a gate root
// signature can never be replayed as any other kind of signed message.
//
// Every parser here accepts exactly one encoding: it fails on a short field,
// an empty text, or trailing bytes.

use aiken/builtin
use aiken/crypto.{blake2b_256}
use aiken/primitive/bytearray

pub const gate_offer_domain: ByteArray = "proofpath/gate-offer/v1"

pub const gate_return_domain: ByteArray = "proofpath/gate-return/v1"

/// Longest allowed gap between an offer's issue time and its expiry. Same as OFFER_TTL_MS.
pub const offer_ttl_ms: Int = 30_000

/// One-byte codes inside signed messages. Same as EVENT_RULES and ROLE_CODES.
pub const phase_h2_code: Int = 2

pub const phase_h3_code: Int = 3

pub const role_driver_code: Int = 2

pub const role_gate_staff_code: Int = 3

const key_length: Int = 32

const hash_length: Int = 32

const nonce_length: Int = 16

const signature_length: Int = 64

/// Signed by the gate receiver: the batch scope and the receiver's observed set.
pub type GateOffer {
  phase: Int,
  trip_id: ByteArray,
  school_id: ByteArray,
  batch_id: ByteArray,
  plan_version: Int,
  giver_role: Int,
  receiver_role: Int,
  receiver_key: ByteArray,
  roster_size: Int,
  observed_count: Int,
  observed_root: ByteArray,
  nonce: ByteArray,
  issued_at: Int,
  expires_at: Int,
}

/// Signed by the gate giver: the offer digest, capture time, its own observed set and parent map.
pub type GateReturn {
  offer_digest: ByteArray,
  giver_key: ByteArray,
  captured_at: Int,
  roster_size: Int,
  observed_count: Int,
  observed_root: ByteArray,
  parent_count: Int,
  parent_map_root: ByteArray,
}

/// `domain ‖ 0x0A ‖ message`, the bytes a device actually signs.
pub fn domain_separated(domain: ByteArray, message: ByteArray) -> ByteArray {
  bytearray.concat(domain, bytearray.push(message, 10))
}

/// BLAKE2b-256 of exactly what the receiver signed. The giver's return must name it.
pub fn offer_digest(offer: ByteArray) -> ByteArray {
  blake2b_256(domain_separated(gate_offer_domain, offer))
}

fn signed_by(
  domain: ByteArray,
  message: ByteArray,
  signature: ByteArray,
  key: ByteArray,
) -> Bool {
  // The builtin halts on a malformed key or signature instead of returning False.
  and {
    bytearray.length(key) == key_length,
    bytearray.length(signature) == signature_length,
    builtin.verify_ed25519_signature(
      key,
      domain_separated(domain, message),
      signature,
    ),
  }
}

pub fn offer_signed(
  offer: ByteArray,
  signature: ByteArray,
  key: ByteArray,
) -> Bool {
  signed_by(gate_offer_domain, offer, signature, key)
}

pub fn return_signed(
  ret: ByteArray,
  signature: ByteArray,
  key: ByteArray,
) -> Bool {
  signed_by(gate_return_domain, ret, signature, key)
}

// ---------------------------------------------------------------- reading

fn take(bytes: ByteArray, at: Int, n: Int) -> (ByteArray, Int) {
  expect at + n <= bytearray.length(bytes)
  (builtin.slice_bytearray(at, n, bytes), at + n)
}

fn uint(bytes: ByteArray, at: Int, n: Int) -> (Int, Int) {
  let (raw, next) = take(bytes, at, n)
  (bytearray.to_int_big_endian(raw), next)
}

/// u16 length prefix, then that many bytes. Must be non-empty.
fn text(bytes: ByteArray, at: Int) -> (ByteArray, Int) {
  let (len, at) = uint(bytes, at, 2)
  expect len > 0
  take(bytes, at, len)
}

/// Reads an encodeGateOffer message. Fails unless it is exactly one well-formed offer.
pub fn parse_offer(bytes: ByteArray) -> GateOffer {
  let (phase, at) = uint(bytes, 0, 1)
  let (trip_id, at) = text(bytes, at)
  let (school_id, at) = text(bytes, at)
  let (batch_id, at) = text(bytes, at)
  let (plan_version, at) = uint(bytes, at, 4)
  let (giver_role, at) = uint(bytes, at, 1)
  let (receiver_role, at) = uint(bytes, at, 1)
  let (receiver_key, at) = take(bytes, at, key_length)
  let (roster_size, at) = uint(bytes, at, 2)
  let (observed_count, at) = uint(bytes, at, 2)
  let (observed_root, at) = take(bytes, at, hash_length)
  let (nonce, at) = take(bytes, at, nonce_length)
  let (issued_at, at) = uint(bytes, at, 8)
  let (expires_at, at) = uint(bytes, at, 8)
  expect at == bytearray.length(bytes)
  GateOffer {
    phase,
    trip_id,
    school_id,
    batch_id,
    plan_version,
    giver_role,
    receiver_role,
    receiver_key,
    roster_size,
    observed_count,
    observed_root,
    nonce,
    issued_at,
    expires_at,
  }
}

/// Reads an encodeGateReturn message. Fails unless it is exactly one well-formed return.
pub fn parse_return(bytes: ByteArray) -> GateReturn {
  let (offer_digest, at) = take(bytes, 0, hash_length)
  let (giver_key, at) = take(bytes, at, key_length)
  let (captured_at, at) = uint(bytes, at, 8)
  let (roster_size, at) = uint(bytes, at, 2)
  let (observed_count, at) = uint(bytes, at, 2)
  let (observed_root, at) = take(bytes, at, hash_length)
  let (parent_count, at) = uint(bytes, at, 2)
  let (parent_map_root, at) = take(bytes, at, hash_length)
  expect at == bytearray.length(bytes)
  GateReturn {
    offer_digest,
    giver_key,
    captured_at,
    roster_size,
    observed_count,
    observed_root,
    parent_count,
    parent_map_root,
  }
}

// ---------------------------------------------------------------- tests
// The shared vector from vectors.ak: an H2 offer at school A, signed by the vector key.

const vector_offer: ByteArray =
  #"02000b747269702d64656d6f2d3100087363686f6f6c2d61000d68322d7363686f6f6c2d612d3100000001020311867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5000200025055a53aae02f1e3575222afb4cc327d026e2be2ea297fc1b9a1db049b1e538afc7e9db6417025dc69747002c101495e000001a215a71080000001a215a785b0"

const vector_key: ByteArray =
  #"f7c2fbae3010ac9cb16936215018fc1d13c10f8c61c97e8546e401d1c521a1ee"

const vector_signature: ByteArray =
  #"dbb7c1f91862fe85fe24f2b769afff55c8a5095b006bc405885b9e121d1b0ed599498a0ac11f87f99421042a9051e2a8588d0594553148d6b43a99f81dd2340a"

test the_vector_offer_parses() {
  let o = parse_offer(vector_offer)
  and {
    o.phase == phase_h2_code,
    o.trip_id == "trip-demo-1",
    o.school_id == "school-a",
    o.batch_id == "h2-school-a-1",
    o.plan_version == 1,
    o.giver_role == role_driver_code,
    o.receiver_role == role_gate_staff_code,
    o.roster_size == 2,
    o.observed_count == 2,
    o.expires_at - o.issued_at == offer_ttl_ms,
  }
}

test the_vector_offer_signature_verifies() {
  offer_signed(vector_offer, vector_signature, vector_key)
}

test a_gate_offer_signature_is_not_a_gate_return_signature() {
  !return_signed(vector_offer, vector_signature, vector_key)
}

test a_short_signature_is_refused_rather_than_halting() {
  !offer_signed(vector_offer, #"00", vector_key)
}

test trailing_bytes_are_refused() fail {
  parse_offer(bytearray.concat(vector_offer, #"00")).phase == phase_h2_code
}

test a_truncated_offer_is_refused() fail {
  parse_offer(bytearray.take(vector_offer, 100)).phase == phase_h2_code
}

test an_empty_text_field_is_refused() fail {
  // Phase byte, then a zero-length trip id.
  parse_offer(#"020000").phase == phase_h2_code
}
