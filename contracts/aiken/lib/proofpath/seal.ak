// The trip seal: what the relayer submits for each trip at the end of the day,
// what the validator checks, and the permanent record it leaves on chain.
//
// For every gate batch (H2 and H3) the validator re-checks the signed bytes:
// both signatures under their own domain, the role each phase requires, two
// different keys, each key holding a live credential from the registry for
// that school, and the offer window. The outcome is then forced by the
// evidence, with the same rule as sealOutcome in packages/protocol/src/seal.ts:
//
// - a required stage with no proof from both sides → Incomplete
// - otherwise any batch whose two signed roots differ, or any open case → Discrepancy
// - otherwise → Complete
//
// When both faults occur the outcome is Incomplete and both faults are kept.
// A mismatch is recorded, never rejected: refusing it would let a driver who
// prefers no record cause one.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use aiken/primitive/bytearray
use cardano/assets.{PolicyId}
use cardano/transaction.{Input}
use proofpath/gate.{
  GateOffer, GateReturn, offer_ttl_ms, phase_h2_code, phase_h3_code,
  role_driver_code, role_gate_staff_code,
}
use proofpath/registry.{Driver, GateStaff, Role}
use proofpath/registry_read.{Valid, key_status}

pub type SealOutcome {
  Complete
  Discrepancy
  Incomplete
}

pub type Fault {
  MissingRequired
  Mismatch
}

pub type Phase {
  H2
  H3
}

/// A gate stage the trip's signed plan manifest requires.
pub type GateStage {
  school_id: ByteArray,
  phase: Phase,
}

/// The giver's half of a gate batch: encodeGateReturn bytes and the giver's signature.
pub type GiverReturn {
  message: ByteArray,
  signature: ByteArray,
}

/// One gate batch as the devices signed it. `giver` is None when the giver
/// never returned the offer; that batch proves nothing and counts as missing.
pub type GateBatch {
  offer: ByteArray,
  receiver_signature: ByteArray,
  giver: Option<GiverReturn>,
}

/// Which school policy a school id in the signed scope stands for.
pub type TripSchool {
  school_id: ByteArray,
  policy: PolicyId,
}

/// One trip's seal, as the relayer submits it in the redeemer.
pub type TripSeal {
  /// Salted 32-byte commitment to the trip. The seal token is named by it.
  trip_ref: ByteArray,
  /// The trip id exactly as the devices signed it in each gate scope.
  trip_id: ByteArray,
  schools: List<TripSchool>,
  /// Gate stages the signed plan manifest requires (from the coordinator's manifest).
  expected: List<GateStage>,
  batches: List<GateBatch>,
  /// Required stop stages (H1, H4 and plan exceptions) with no committed receipt.
  missing_stops: Int,
  /// Mismatch and parent-conflict cases still open at the cutoff.
  open_cases: Int,
  /// Merkle root over every receipt of the trip, for family inclusion paths.
  receipts_root: ByteArray,
}

/// What one mint seals: every trip of one van for one day.
pub type SealRedeemer {
  /// Start of the trip day (POSIX milliseconds).
  day_start: Int,
  /// No handover after this; the seal can only be made from here on.
  cutoff: Int,
  trips: List<TripSeal>,
}

/// One gate batch in the public record: only salted roots, no children, keys or times.
pub type GateRecord {
  phase: Phase,
  receiver_root: ByteArray,
  /// None when the giver never signed.
  giver_root: Option<ByteArray>,
}

/// The permanent record, locked where it can never be spent.
pub type SealDatum {
  trip_ref: ByteArray,
  day_start: Int,
  outcome: SealOutcome,
  /// Every fault found, even when the outcome names only one.
  faults: List<Fault>,
  gates: List<GateRecord>,
  receipts_root: ByteArray,
}

/// A trip day is at most 24 hours.
pub const day_ms: Int = 86_400_000

pub const trip_ref_length: Int = 32

const root_length: Int = 32

/// The outcome rule. Same as sealOutcome in packages/protocol/src/seal.ts.
pub fn outcome(missing: Int, mismatches: Int) -> (SealOutcome, List<Fault>) {
  let faults = list.concat(
    if missing > 0 {
      [MissingRequired]
    } else {
      []
    },
    if mismatches > 0 {
      [Mismatch]
    } else {
      []
    },
  )
  if missing > 0 {
    (Incomplete, faults)
  } else if mismatches > 0 {
    (Discrepancy, faults)
  } else {
    (Complete, faults)
  }
}

/// The giver and receiver roles each gate phase requires.
fn phase_of(offer: GateOffer) -> Phase {
  if offer.phase == phase_h2_code {
    expect and {
        offer.giver_role == role_driver_code,
        offer.receiver_role == role_gate_staff_code,
      }
    H2
  } else {
    expect and {
        offer.phase == phase_h3_code,
        offer.giver_role == role_gate_staff_code,
        offer.receiver_role == role_driver_code,
      }
    H3
  }
}

fn registry_role(code: Int) -> Role {
  if code == role_driver_code {
    Driver
  } else {
    expect code == role_gate_staff_code
    GateStaff
  }
}

/// The checked result of one batch.
type Checked {
  stage: GateStage,
  record: GateRecord,
  /// Both sides signed this batch.
  paired: Bool,
  /// Both sides signed equal observed sets.
  matched: Bool,
}

/// Checks one gate batch against the signed bytes and the registry. Fails on
/// anything that is not genuine evidence from the right roles; a genuine
/// batch whose roots differ is returned as a mismatch, not refused.
fn check_batch(
  batch: GateBatch,
  trip: TripSeal,
  day_start: Int,
  cutoff: Int,
  refs: List<Input>,
  registry: ScriptHash,
) -> Checked {
  let o = gate.parse_offer(batch.offer)
  let phase = phase_of(o)
  expect Some(school) = list.find(
    trip.schools,
    fn(s) { s.school_id == o.school_id },
  )
  let credential_ok = fn(key, role_code, at) {
    key_status(
      refs,
      registry,
      key,
      registry_role(role_code),
      at,
      [school.policy],
    ) == Valid
  }
  expect and {
      o.trip_id == trip.trip_id,
      gate.offer_signed(batch.offer, batch.receiver_signature, o.receiver_key),
      o.expires_at > o.issued_at,
      o.expires_at - o.issued_at <= offer_ttl_ms,
      o.issued_at >= day_start,
      o.expires_at <= cutoff,
    }
  let stage = GateStage { school_id: o.school_id, phase }
  when batch.giver is {
    None -> {
      expect credential_ok(o.receiver_key, o.receiver_role, o.issued_at)
      Checked {
        stage,
        record: GateRecord {
          phase,
          receiver_root: o.observed_root,
          giver_root: None,
        },
        paired: False,
        matched: False,
      }
    }
    Some(giver) -> {
      let r: GateReturn = gate.parse_return(giver.message)
      expect and {
          r.offer_digest == gate.offer_digest(batch.offer),
          gate.return_signed(giver.message, giver.signature, r.giver_key),
          // Two different devices: one person can't sign both sides of a handover.
          r.giver_key != o.receiver_key,
          r.captured_at >= o.issued_at,
          r.captured_at <= o.expires_at,
          r.roster_size == o.roster_size,
          // Each key must hold a live credential for its own role at this school
          // when the handover happened, so two drivers (or two gate phones) can't seal.
          credential_ok(o.receiver_key, o.receiver_role, r.captured_at),
          credential_ok(r.giver_key, o.giver_role, r.captured_at),
        }
      Checked {
        stage,
        record: GateRecord {
          phase,
          receiver_root: o.observed_root,
          giver_root: Some(r.observed_root),
        },
        paired: True,
        matched: r.observed_root == o.observed_root && r.observed_count == o.observed_count,
      }
    }
  }
}

fn unique(items: List<a>) -> Bool {
  when items is {
    [] -> True
    [x, ..rest] -> !list.has(rest, x) && unique(rest)
  }
}

/// Checks one trip's evidence and returns the only datum its seal may carry.
/// Fails if the evidence is not genuine or does not belong to this trip.
pub fn expected_datum(
  trip: TripSeal,
  day_start: Int,
  cutoff: Int,
  refs: List<Input>,
  registry: ScriptHash,
) -> SealDatum {
  expect and {
      bytearray.length(trip.trip_ref) == trip_ref_length,
      bytearray.length(trip.receipts_root) == root_length,
      trip.missing_stops >= 0,
      trip.open_cases >= 0,
      unique(trip.expected),
      unique(list.map(trip.schools, fn(s) { s.school_id })),
    }
  let checked = list.map(
    trip.batches,
    fn(b) { check_batch(b, trip, day_start, cutoff, refs, registry) },
  )
  // Every batch must be for a stage the manifest requires.
  expect list.all(checked, fn(c) { list.has(trip.expected, c.stage) })
  let missing_gates = list.count(
    trip.expected,
    fn(stage) { !list.any(checked, fn(c) { c.paired && c.stage == stage }) },
  )
  let mismatched = list.count(checked, fn(c) { c.paired && !c.matched })
  let (result, faults) = outcome(
    missing_gates + trip.missing_stops,
    mismatched + trip.open_cases,
  )
  SealDatum {
    trip_ref: trip.trip_ref,
    day_start,
    outcome: result,
    faults,
    gates: list.map(checked, fn(c) { c.record }),
    receipts_root: trip.receipts_root,
  }
}

// ---------------------------------------------------------------- tests
// The rule itself. Seals built from the signed fixtures are tested in
// seal_fixture.ak and validators/trip_seal.ak.

test no_faults_is_complete() {
  outcome(0, 0) == (Complete, [])
}

test a_mismatch_alone_is_a_discrepancy() {
  outcome(0, 2) == (Discrepancy, [Mismatch])
}

test missing_proof_alone_is_incomplete() {
  outcome(1, 0) == (Incomplete, [MissingRequired])
}

test both_faults_are_incomplete_and_both_are_kept() {
  outcome(1, 1) == (Incomplete, [MissingRequired, Mismatch])
}
