// The credential registry on Cardano. Mirrors packages/protocol/src/registry.ts.
//
// Each issuer (a van operator or a school) has its own minting policy: the
// `credential` validator applied to the issuer's key hash, its kind and the
// registry address. A credential is one token under that policy, named by the
// device's 32-byte Ed25519 public key and locked at the registry address with
// a CredentialDatum, so validators can read it through reference inputs.

use aiken/builtin
use aiken/collection/list
use aiken/crypto.{ScriptHash, VerificationKeyHash}
use aiken/interval.{Finite}
use cardano/address.{Script}
use cardano/assets.{AssetName, PolicyId}
use cardano/transaction.{InlineDatum, Output, Transaction}

pub type IssuerKind {
  Operator
  School
}

pub type Role {
  Driver
  GateStaff
}

pub type CredentialDatum {
  role: Role,
  /// The Ed25519 public key the credential vouches for. Equals the token name.
  device_key: ByteArray,
  /// Day credentials only (POSIX milliseconds): no longer valid from this time.
  expires_at: Option<Int>,
}

/// A day credential lasts at most 24 hours. Same as DAY_CREDENTIAL_MAX_MS.
pub const day_credential_max_ms: Int = 86_400_000

pub const device_key_length: Int = 32

/// Which kind of issuer may mint a role: operators mint drivers, schools mint gate staff.
pub fn issuer_may_mint(kind: IssuerKind, role: Role) -> Bool {
  when (kind, role) is {
    (Operator, Driver) -> True
    (School, GateStaff) -> True
    _ -> False
  }
}

/// The transaction's lower validity bound: the earliest the mint can happen.
pub fn valid_from(self: Transaction) -> Option<Int> {
  when self.validity_range.lower_bound.bound_type is {
    Finite(t) -> Some(t)
    _ -> None
  }
}

/// A day credential is for drivers only, must end after the mint and last at most 24 hours.
pub fn expiry_allowed(role: Role, expires_at: Option<Int>, self: Transaction) -> Bool {
  when expires_at is {
    None -> True
    Some(end) ->
      when valid_from(self) is {
        Some(start) ->
          role == Driver && end > start && end - start <= day_credential_max_ms
        None -> False
      }
  }
}

/// The one output that carries a newly minted credential token.
pub fn credential_output(
  self: Transaction,
  policy_id: PolicyId,
  name: AssetName,
) -> Option<Output> {
  when
    list.filter(
      self.outputs,
      fn(o) { assets.quantity_of(o.value, policy_id, name) != 0 },
    )
  is {
    [single] -> Some(single)
    _ -> None
  }
}

/// Checks one minted credential: one token, at the registry address, with a
/// datum naming the same key, a role this issuer may mint and an allowed expiry.
pub fn valid_credential_mint(
  self: Transaction,
  kind: IssuerKind,
  registry: ScriptHash,
  policy_id: PolicyId,
  name: AssetName,
) -> Bool {
  when credential_output(self, policy_id, name) is {
    None -> False
    Some(output) -> {
      expect InlineDatum(raw) = output.datum
      expect datum: CredentialDatum = raw
      and {
        builtin.length_of_bytearray(name) == device_key_length,
        assets.quantity_of(output.value, policy_id, name) == 1,
        output.address.payment_credential == Script(registry),
        datum.device_key == name,
        issuer_may_mint(kind, datum.role),
        expiry_allowed(datum.role, datum.expires_at, self),
      }
    }
  }
}

/// The issuer authorises every mint and burn under its policy by signing the transaction.
pub fn signed_by(self: Transaction, issuer: VerificationKeyHash) -> Bool {
  list.has(self.extra_signatories, issuer)
}
