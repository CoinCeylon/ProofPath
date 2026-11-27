// Reads the credential registry from a transaction's reference inputs and
// answers: may this device key sign as this role, for these schools, at this
// time? The trip-seal validator calls it for each gate-root signer.
// Same rules and outcomes as checkKey in packages/protocol/src/registry.ts.
//
// Trust comes only from the trip's school policies. Anyone can lock an output
// at the registry address under a policy they invent, so:
// - gate staff count only under one of the trip's school policies;
// - a driver credential counts only if its policy is approved by an approval
//   token under one of the trip's school policies (and schools approve only
//   real operator policies).
// A made-up token can therefore never make a key valid.

use aiken/collection/list
use aiken/crypto.{ScriptHash}
use cardano/address.{Script}
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Input, Output, OutputReference}
use proofpath/registry.{
  ApprovalDatum, CredentialDatum, Driver, GateStaff, RegistryDatum, Role,
}

pub type KeyStatus {
  Valid
  NotRegistered
  WrongRole
  Expired
  WrongSchool
  OperatorNotApproved
}

/// A credential for one key found in the registry: its policy and datum fields.
type Found {
  policy: PolicyId,
  role: Role,
  expires_at: Option<Int>,
}

/// Every registry token in the reference inputs, with its policy, name and datum.
fn registry_entries(
  refs: List<Input>,
  registry: ScriptHash,
) -> List<(PolicyId, ByteArray, RegistryDatum)> {
  list.flat_map(
    refs,
    fn(input) {
      let Output { address, value, datum, .. } = input.output
      if address.payment_credential != Script(registry) {
        []
      } else {
        when datum is {
          InlineDatum(raw) ->
            if raw is d: RegistryDatum {
              assets.flatten(assets.without_lovelace(value))
                |> list.map(fn(token) { (token.1st, token.2nd, d) })
            } else {
              []
            }
          _ -> []
        }
      }
    },
  )
}

fn credentials_for(
  entries: List<(PolicyId, ByteArray, RegistryDatum)>,
  key: ByteArray,
) -> List<Found> {
  list.filter_map(
    entries,
    fn(entry) {
      let (policy, name, datum) = entry
      when datum is {
        CredentialDatum { role, device_key, expires_at } ->
          if name == key && device_key == key {
            Some(Found { policy, role, expires_at })
          } else {
            None
          }
        _ -> None
      }
    },
  )
}

/// True when a school in `schools` holds an approval token for `operator`.
fn approved_by(
  entries: List<(PolicyId, ByteArray, RegistryDatum)>,
  operator: PolicyId,
  schools: List<PolicyId>,
) -> Bool {
  list.any(
    entries,
    fn(entry) {
      let (policy, name, datum) = entry
      when datum is {
        ApprovalDatum { operator_policy } ->
          list.has(schools, policy) && name == operator && operator_policy == operator
        _ -> False
      }
    },
  )
}

fn live(found: Found, at: Int) -> Bool {
  when found.expires_at is {
    None -> True
    Some(end) -> at < end
  }
}

/// Whether `key` may sign as `role` for `schools` (school policy ids) at `at`.
/// Drivers: their operator must be approved by one of the schools.
/// Gate staff: their credential must be under one of the schools.
pub fn key_status(
  refs: List<Input>,
  registry: ScriptHash,
  key: ByteArray,
  role: Role,
  at: Int,
  schools: List<PolicyId>,
) -> KeyStatus {
  let entries = registry_entries(refs, registry)
  let found = credentials_for(entries, key)
  let same_role = list.filter(found, fn(f) { f.role == role })
  let trusted =
    when role is {
      GateStaff -> list.filter(same_role, fn(f) { list.has(schools, f.policy) })
      Driver ->
        list.filter(same_role, fn(f) { approved_by(entries, f.policy, schools) })
    }
  if list.any(trusted, fn(f) { live(f, at) }) {
    Valid
  } else if !list.is_empty(trusted) {
    Expired
  } else if !list.is_empty(same_role) {
    when role is {
      GateStaff -> WrongSchool
      Driver -> OperatorNotApproved
    }
  } else if !list.is_empty(found) {
    WrongRole
  } else {
    NotRegistered
  }
}


// ---------------------------------------------------------------- tests
// The nine shared cases are generated into registry_fixture.ak. These cover
// the ways a made-up token could try to pass as a credential.

const t_registry = #"ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00"

const t_school = #"5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c5c"

const t_operator = #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

const t_fake = #"f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0f0"

const t_key = #"359b31b203581c2c33df1dcc8bcb26b3a7994bd19251b5edd45bd44c8511ee17"

fn t_input(
  at_registry: Bool,
  policy: PolicyId,
  name: ByteArray,
  datum: RegistryDatum,
) -> Input {
  Input {
    output_reference: OutputReference {
      transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
      output_index: 0,
    },
    output: Output {
      address: if at_registry {
        address.from_script(t_registry)
      } else {
        address.from_verification_key(t_fake)
      },
      value: assets.from_lovelace(2_000_000) |> assets.add(policy, name, 1),
      datum: InlineDatum(datum),
      reference_script: None,
    },
  }
}

fn t_driver(policy: PolicyId) -> Input {
  t_input(
    True,
    policy,
    t_key,
    CredentialDatum { role: Driver, device_key: t_key, expires_at: None },
  )
}

fn t_approval(school: PolicyId, operator: PolicyId) -> Input {
  t_input(True, school, operator, ApprovalDatum { operator_policy: operator })
}

test a_driver_under_an_approved_operator_is_valid() {
  let refs = [t_driver(t_operator), t_approval(t_school, t_operator)]
  key_status(refs, t_registry, t_key, Driver, 0, [t_school]) == Valid
}

test a_made_up_policy_cannot_make_a_driver_valid() {
  // Someone mints their own "credential" and their own "approval" under policies
  // that are not the trip's schools.
  let refs = [t_driver(t_fake), t_approval(t_fake, t_fake)]
  key_status(refs, t_registry, t_key, Driver, 0, [t_school]) == OperatorNotApproved
}

test a_made_up_policy_cannot_make_gate_staff_valid() {
  let refs =
    [
      t_input(
        True,
        t_fake,
        t_key,
        CredentialDatum { role: GateStaff, device_key: t_key, expires_at: None },
      ),
    ]
  key_status(refs, t_registry, t_key, GateStaff, 0, [t_school]) == WrongSchool
}

test registry_tokens_outside_the_registry_address_are_ignored() {
  let refs =
    [
      t_input(
        False,
        t_operator,
        t_key,
        CredentialDatum { role: Driver, device_key: t_key, expires_at: None },
      ),
      t_approval(t_school, t_operator),
    ]
  key_status(refs, t_registry, t_key, Driver, 0, [t_school]) == NotRegistered
}
