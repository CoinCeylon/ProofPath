// One minting policy per credential issuer. Apply it to the issuer's key hash,
// its kind (Operator or School) and the registry address to get that issuer's
// policy id. Rules are in lib/proofpath/registry.ak and match
// packages/protocol/src/registry.ts:
//
// - every mint and burn is signed by the issuer;
// - a mint creates exactly one token per device key, locked at the registry
//   address with a datum naming that key and a role this issuer may mint;
// - a day credential is a driver credential that ends within 24 hours;
// - only a school mints an approval token, named by the operator policy it approves;
// - a burn (any negative quantity) revokes a credential or removes an approval.

use aiken/collection/dict
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval
use cardano/address
use cardano/assets.{PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}
use proofpath/registry.{
  ApprovalDatum, CredentialDatum, Driver, GateStaff, IssuerKind, Operator,
  RegistryDatum, School, signed_by, valid_registry_mint,
}

validator credential(
  issuer: VerificationKeyHash,
  kind: IssuerKind,
  registry: ScriptHash,
) {
  mint(_redeemer: Data, policy_id: PolicyId, self: Transaction) {
    let minted = assets.tokens(self.mint, policy_id) |> dict.to_pairs
    and {
      signed_by(self, issuer),
      list.all(
        minted,
        fn(entry) {
          let Pair(name, quantity) = entry
          if quantity == 1 {
            valid_registry_mint(self, kind, registry, policy_id, name)
          } else {
            quantity < 0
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

const operator_vkh: VerificationKeyHash =
  #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1"

const school_vkh: VerificationKeyHash =
  #"b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1b1"

const registry_hash: ScriptHash =
  #"ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00"

const policy: PolicyId =
  #"cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00"

const device: ByteArray =
  #"359b31b203581c2c33df1dcc8bcb26b3a7994bd19251b5edd45bd44c8511ee17"

const t0: Int = 1795654800000

/// The token name a datum is minted under.
fn name_of(datum: RegistryDatum) -> ByteArray {
  when datum is {
    CredentialDatum { device_key, .. } -> device_key
    ApprovalDatum { operator_policy } -> operator_policy
  }
}

fn locked(datum: RegistryDatum, quantity: Int) -> Output {
  Output {
    address: address.from_script(registry_hash),
    value: assets.from_lovelace(2_000_000)
      |> assets.add(policy, name_of(datum), quantity),
    datum: InlineDatum(datum),
    reference_script: None,
  }
}

fn mint_tx(
  signer: VerificationKeyHash,
  datum: RegistryDatum,
  output: Output,
) -> Transaction {
  Transaction {
    ..transaction.placeholder,
    mint: assets.from_asset(policy, name_of(datum), 1),
    outputs: [output],
    extra_signatories: [signer],
    validity_range: interval.between(t0, t0 + 600_000),
  }
}

fn standing(role) -> RegistryDatum {
  CredentialDatum { role, device_key: device, expires_at: None }
}

fn as_operator(tx: Transaction) -> Bool {
  credential.mint(operator_vkh, Operator, registry_hash, Void, policy, tx)
}

fn as_school(tx: Transaction) -> Bool {
  credential.mint(school_vkh, School, registry_hash, Void, policy, tx)
}

test operator_mints_a_driver() {
  let d = standing(Driver)
  as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test school_mints_gate_staff() {
  let d = standing(GateStaff)
  as_school(mint_tx(school_vkh, d, locked(d, 1)))
}

test operator_cannot_mint_gate_staff() {
  let d = standing(GateStaff)
  !as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test school_cannot_mint_a_driver() {
  let d = standing(Driver)
  !as_school(mint_tx(school_vkh, d, locked(d, 1)))
}

test mint_needs_the_issuer_signature() {
  let d = standing(Driver)
  !as_operator(mint_tx(school_vkh, d, locked(d, 1)))
}

test token_must_be_locked_at_the_registry() {
  let d = standing(Driver)
  let elsewhere =
    Output { ..locked(d, 1), address: address.from_verification_key(operator_vkh) }
  !as_operator(mint_tx(operator_vkh, d, elsewhere))
}

test datum_must_name_the_minted_key() {
  let d = standing(Driver)
  let other =
    CredentialDatum {
      role: Driver,
      device_key: #"0000000000000000000000000000000000000000000000000000000000000000",
      expires_at: None,
    }
  let output = Output { ..locked(d, 1), datum: InlineDatum(other) }
  !as_operator(mint_tx(operator_vkh, d, output))
}

test token_name_must_be_a_32_byte_key() {
  let d =
    CredentialDatum { role: Driver, device_key: #"359b31b2", expires_at: None }
  !as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test one_token_per_key() {
  let d = standing(Driver)
  let tx =
    Transaction {
      ..mint_tx(operator_vkh, d, locked(d, 2)),
      mint: assets.from_asset(policy, device, 2),
    }
  !as_operator(tx)
}

test day_credential_within_24_hours() {
  let d =
    CredentialDatum {
      role: Driver,
      device_key: device,
      expires_at: Some(t0 + 86_400_000),
    }
  as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test day_credential_longer_than_24_hours() {
  let d =
    CredentialDatum {
      role: Driver,
      device_key: device,
      expires_at: Some(t0 + 86_400_001),
    }
  !as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test day_credential_already_ended() {
  let d = CredentialDatum { role: Driver, device_key: device, expires_at: Some(t0) }
  !as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test day_credential_needs_a_mint_time() {
  let d =
    CredentialDatum {
      role: Driver,
      device_key: device,
      expires_at: Some(t0 + 3_600_000),
    }
  let tx =
    Transaction {
      ..mint_tx(operator_vkh, d, locked(d, 1)),
      validity_range: interval.everything,
    }
  !as_operator(tx)
}

test day_credential_is_for_drivers_only() {
  let d =
    CredentialDatum {
      role: GateStaff,
      device_key: device,
      expires_at: Some(t0 + 3_600_000),
    }
  !as_school(mint_tx(school_vkh, d, locked(d, 1)))
}

test issuer_burns_a_credential() {
  let tx =
    Transaction {
      ..transaction.placeholder,
      mint: assets.from_asset(policy, device, -1),
      extra_signatories: [operator_vkh],
    }
  as_operator(tx)
}

test burn_needs_the_issuer_signature() {
  let tx =
    Transaction {
      ..transaction.placeholder,
      mint: assets.from_asset(policy, device, -1),
      extra_signatories: [school_vkh],
    }
  !as_operator(tx)
}

test missing_datum_is_rejected() fail {
  let d = standing(Driver)
  let output = Output { ..locked(d, 1), datum: transaction.NoDatum }
  as_operator(mint_tx(operator_vkh, d, output))
}

// ---------------------------------------------------------------- approvals

const operator_policy: PolicyId =
  #"0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a0a"

fn approval() -> RegistryDatum {
  ApprovalDatum { operator_policy }
}

test school_approves_an_operator() {
  let d = approval()
  as_school(mint_tx(school_vkh, d, locked(d, 1)))
}

test operator_cannot_mint_an_approval() {
  let d = approval()
  !as_operator(mint_tx(operator_vkh, d, locked(d, 1)))
}

test approval_needs_the_school_signature() {
  let d = approval()
  !as_school(mint_tx(operator_vkh, d, locked(d, 1)))
}

test approval_must_be_named_by_the_operator_policy() {
  let d = approval()
  let other =
    ApprovalDatum {
      operator_policy: #"0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b0b",
    }
  let output = Output { ..locked(d, 1), datum: InlineDatum(other) }
  !as_school(mint_tx(school_vkh, d, output))
}

test approval_name_must_be_a_policy_id() {
  let d = ApprovalDatum { operator_policy: #"0a0a0a0a" }
  !as_school(mint_tx(school_vkh, d, locked(d, 1)))
}

test approval_must_be_locked_at_the_registry() {
  let d = approval()
  let elsewhere =
    Output { ..locked(d, 1), address: address.from_verification_key(school_vkh) }
  !as_school(mint_tx(school_vkh, d, elsewhere))
}

test school_removes_an_approval_by_burning_it() {
  let tx =
    Transaction {
      ..transaction.placeholder,
      mint: assets.from_asset(policy, operator_policy, -1),
      extra_signatories: [school_vkh],
    }
  as_school(tx)
}

test school_mints_gate_staff_and_an_approval_together() {
  let staff = standing(GateStaff)
  let appr = approval()
  let tx =
    Transaction {
      ..transaction.placeholder,
      mint: assets.from_asset(policy, device, 1)
        |> assets.add(policy, operator_policy, 1),
      outputs: [locked(staff, 1), locked(appr, 1)],
      extra_signatories: [school_vkh],
      validity_range: interval.between(t0, t0 + 600_000),
    }
  as_school(tx)
}
