// The trip-seal validator. Applied in contracts/deploy/preprod-plan.json (`seal`).
//
// One script is both the seal's minting policy and its address. Once a day per
// van, the relayer mints one seal token per trip, named by the trip's salted
// reference, and locks it at this script's own address with the only datum
// the evidence allows (proofpath/seal.expected_datum). Nothing can ever spend
// from that address, so a seal is permanent; corrections are new records.
//
// Parameters:
// - registry: the registry_address script hash, read through reference inputs
//   to check every gate signer's credential;
// - coordinator: the relayer's key hash. Only it may seal, because the expected
//   stages and the open-case count come from its signed plan manifest.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use proofpath/registry.{valid_from}
use proofpath/registry_fixture.{refs, registry_hash}
use proofpath/seal.{
  Complete, MissingRequired, SealDatum, SealRedeemer, TripSeal, day_ms,
  expected_datum,
}
use proofpath/seal_fixture as f

/// A seal must be made within a day of the cutoff.
pub const seal_window_ms: Int = 86_400_000

fn valid_until(self: Transaction) -> Option<Int> {
  when self.validity_range.upper_bound.bound_type is {
    Finite(t) -> Some(t)
    _ -> None
  }
}

/// The transaction runs only after the cutoff and at most a day after it.
fn in_seal_window(self: Transaction, cutoff: Int) -> Bool {
  when (valid_from(self), valid_until(self)) is {
    (Some(from), Some(until)) ->
      from >= cutoff && until <= cutoff + seal_window_ms
    _ -> False
  }
}

/// Exactly one output holds this trip's seal token: one token, at this
/// script's address, with the datum the evidence gives.
fn sealed_once(
  self: Transaction,
  policy_id: PolicyId,
  expected: SealDatum,
) -> Bool {
  when
    list.filter(
      self.outputs,
      fn(o) { assets.quantity_of(o.value, policy_id, expected.trip_ref) != 0 },
    )
  is {
    [Output { address, value, datum: InlineDatum(raw), .. }] -> {
      expect datum: SealDatum = raw
      and {
        address.payment_credential == Script(policy_id),
        // Only this seal's token under this policy, so each trip has its own output.
        dict.to_pairs(assets.tokens(value, policy_id)) == [
          Pair(expected.trip_ref, 1),
        ],
        datum == expected,
      }
    }
    _ -> False
  }
}

validator trip_seal(registry: ScriptHash, coordinator: VerificationKeyHash) {
  mint(redeemer: SealRedeemer, policy_id: PolicyId, self: Transaction) {
    let SealRedeemer { day_start, cutoff, trips } = redeemer
    let minted = assets.tokens(self.mint, policy_id) |> dict.to_pairs
    and {
      list.has(self.extra_signatories, coordinator),
      cutoff > day_start,
      cutoff - day_start <= day_ms,
      in_seal_window(self, cutoff),
      !list.is_empty(trips),
      // Exactly one token per trip is minted, and nothing is burned.
      list.length(minted) == list.length(trips),
      list.all(
        trips,
        fn(trip: TripSeal) {
          let expected = expected_datum(
            trip,
            day_start,
            cutoff,
            self.reference_inputs,
            registry,
          )
          and {
            list.has(minted, Pair(trip.trip_ref, 1)),
            sealed_once(self, policy_id, expected),
          }
        },
      ),
    }
  }

  else(_) {
    fail
  }
}

// ---------------------------------------------------------------- tests
// Whole sealing transactions built from the signed fixtures (seal_fixture.ak).
// The policy id stands in for this script's own hash.

const coordinator: VerificationKeyHash =
  #"c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0c0"

const policy: PolicyId =
  #"5ea15ea15ea15ea15ea15ea15ea15ea15ea15ea15ea15ea15ea15ea1"

const other_trip_ref =
  #"0707070707070707070707070707070707070707070707070707070707070707"

fn sealed(datum: SealDatum) -> Output {
  Output {
    address: address.from_script(policy),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(policy, datum.trip_ref, 1),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn minting(names: List<ByteArray>) {
  list.foldl(names, assets.zero, fn(n, acc) { assets.add(acc, policy, n, 1) })
}

fn sealing(trips: List<TripSeal>, outputs: List<Output>) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    reference_inputs: refs(),
    mint: minting(list.map(trips, fn(t) { t.trip_ref })),
    outputs,
    extra_signatories: [coordinator],
    validity_range: interval.between(f.cutoff, f.cutoff + 3_600_000),
  }
}

fn redeemer(trips: List<TripSeal>) -> SealRedeemer {
  SealRedeemer { day_start: f.day_start, cutoff: f.cutoff, trips }
}

fn run(trips: List<TripSeal>, tx: Transaction) -> Bool {
  trip_seal.mint(registry_hash, coordinator, redeemer(trips), policy, tx)
}

test the_demo_day_is_sealed_with_both_faults() {
  run([f.demo_day()], sealing([f.demo_day()], [sealed(f.demo_day_datum())]))
}

test a_van_seals_two_trips_in_one_transaction() {
  let second = TripSeal {
    ..f.driver_misses_a_child_at_boarding(),
    trip_ref: other_trip_ref,
  }
  let second_datum = SealDatum {
    ..f.driver_misses_a_child_at_boarding_datum(),
    trip_ref: other_trip_ref,
  }
  let trips = [f.school_a_day(), second]
  run(
    trips,
    sealing(trips, [sealed(f.school_a_day_datum()), sealed(second_datum)]),
  )
}

test claiming_complete_for_the_demo_day_is_refused() {
  let lie = SealDatum { ..f.demo_day_datum(), outcome: Complete, faults: [] }
  !run([f.demo_day()], sealing([f.demo_day()], [sealed(lie)]))
}

test dropping_a_kept_fault_is_refused() {
  let lie = SealDatum { ..f.demo_day_datum(), faults: [MissingRequired] }
  !run([f.demo_day()], sealing([f.demo_day()], [sealed(lie)]))
}

test hiding_a_mismatched_batch_is_refused() {
  let datum = f.driver_misses_a_child_at_boarding_datum()
  let lie = SealDatum { ..datum, outcome: Complete, faults: [] }
  let trips = [f.driver_misses_a_child_at_boarding()]
  !run(trips, sealing(trips, [sealed(lie)]))
}

test only_the_coordinator_may_seal() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !run([f.school_a_day()], Transaction { ..tx, extra_signatories: [] })
}

test sealing_before_the_cutoff_is_refused() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !run(
    [f.school_a_day()],
    Transaction {
      ..tx,
      validity_range: interval.between(f.cutoff - 1, f.cutoff + 3_600_000),
    },
  )
}

test an_open_ended_validity_range_is_refused() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !run(
    [f.school_a_day()],
    Transaction { ..tx, validity_range: interval.after(f.cutoff) },
  )
}

test sealing_more_than_a_day_after_the_cutoff_is_refused() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !run(
    [f.school_a_day()],
    Transaction {
      ..tx,
      validity_range: interval.between(f.cutoff, f.cutoff + seal_window_ms + 1),
    },
  )
}

test a_day_longer_than_24_hours_is_refused() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !trip_seal.mint(
    registry_hash,
    coordinator,
    SealRedeemer {
      day_start: f.cutoff - day_ms - 1,
      cutoff: f.cutoff,
      trips: [f.school_a_day()],
    },
    policy,
    tx,
  )
}

test a_seal_sent_to_a_wallet_is_refused() {
  let to_wallet = Output {
    ..sealed(f.school_a_day_datum()),
    address: address.from_verification_key(coordinator),
  }
  !run([f.school_a_day()], sealing([f.school_a_day()], [to_wallet]))
}

test two_trips_in_one_output_are_refused() {
  let second = TripSeal { ..f.school_a_day(), trip_ref: other_trip_ref }
  let both = Output {
    ..sealed(f.school_a_day_datum()),
    value: sealed(f.school_a_day_datum()).value
      |> assets.add(policy, other_trip_ref, 1),
  }
  let trips = [f.school_a_day(), second]
  !run(trips, sealing(trips, [both]))
}

test minting_an_extra_token_is_refused() {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  !run(
    [f.school_a_day()],
    Transaction { ..tx, mint: minting([f.trip_ref, other_trip_ref]) },
  )
}

test the_same_trip_twice_in_one_mint_is_refused() {
  let trips = [f.school_a_day(), f.school_a_day()]
  !run(trips, sealing(trips, [sealed(f.school_a_day_datum())]))
}

test gate_signers_without_registry_reference_inputs_are_refused() fail {
  let tx = sealing([f.school_a_day()], [sealed(f.school_a_day_datum())])
  run([f.school_a_day()], Transaction { ..tx, reference_inputs: [] })
}
