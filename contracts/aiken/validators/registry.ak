// The registry address. Every credential and approval token is locked here
// with its datum, so validators can read it through reference inputs.
//
// The one rule: when an output here is spent, none of its tokens may appear in
// any output of the transaction. By the ledger's value rule, a token that
// leaves an input and reaches no output has been burned, and the issuer's
// policy (validators/credential.ak) burns only with the issuer's signature.
// So a credential can never be moved, re-locked with a changed datum, or taken
// somewhere the trip-seal validator won't look. Changing one means burning it
// and minting a new one.
//
// Outputs here that hold only ada (sent by mistake) can be spent freely.

use aiken/collection/list
use cardano/address
use cardano/assets.{PolicyId}
use cardano/transaction.{
  InlineDatum, Input, NoDatum, Output, OutputReference, Transaction,
}
use proofpath/registry.{CredentialDatum, Driver}

/// True when none of the tokens in `spent` reach any output of the transaction.
fn tokens_leave_only_by_burning(spent: Output, self: Transaction) -> Bool {
  assets.flatten(assets.without_lovelace(spent.value))
    |> list.all(
        fn(token) {
          let (policy_id, name, _) = token
          !list.any(
            self.outputs,
            fn(o) { assets.quantity_of(o.value, policy_id, name) != 0 },
          )
        },
      )
}

validator registry_address {
  spend(
    _datum: Option<Data>,
    _redeemer: Data,
    own_ref: OutputReference,
    self: Transaction,
  ) {
    expect Some(own) = transaction.find_input(self.inputs, own_ref)
    tokens_leave_only_by_burning(own.output, self)
  }

  else(_) {
    fail
  }
}

// ---------------------------------------------------------------- tests

const registry_hash =
  #"ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00ee00"

const policy: PolicyId =
  #"cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00cc00"

const device =
  #"359b31b203581c2c33df1dcc8bcb26b3a7994bd19251b5edd45bd44c8511ee17"

const other_device =
  #"11867fd1e527c438b9f2ba2781078b17e9f4e7fe9266a28598191da0943b81b5"

const own_ref =
  OutputReference {
    transaction_id: #"0101010101010101010101010101010101010101010101010101010101010101",
    output_index: 0,
  }

fn held(names: List<ByteArray>) -> Output {
  Output {
    address: address.from_script(registry_hash),
    value: list.foldl(
      names,
      assets.from_lovelace(2_000_000),
      fn(name, acc) { assets.add(acc, policy, name, 1) },
    ),
    datum: InlineDatum(
      CredentialDatum { role: Driver, device_key: device, expires_at: None },
    ),
    reference_script: None,
  }
}

fn spending(input: Output, burned: List<ByteArray>, outputs: List<Output>) {
  Transaction {
    ..transaction.placeholder,
    inputs: [Input { output_reference: own_ref, output: input }],
    mint: list.foldl(
      burned,
      assets.zero,
      fn(name, acc) { assets.add(acc, policy, name, -1) },
    ),
    outputs: outputs,
  }
}

fn spend(tx: Transaction) -> Bool {
  registry_address.spend(None, Void, own_ref, tx)
}

fn refund() -> Output {
  Output {
    address: address.from_verification_key(
      #"a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1a1",
    ),
    value: assets.from_lovelace(2_000_000),
    datum: NoDatum,
    reference_script: None,
  }
}

test burning_a_credential_releases_its_ada() {
  spend(spending(held([device]), [device], [refund()]))
}

test moving_a_credential_to_a_wallet_is_refused() {
  let stolen = Output { ..refund(), value: held([device]).value }
  !spend(spending(held([device]), [], [stolen]))
}

test relocking_with_a_changed_datum_is_refused() {
  let relocked =
    Output {
      ..held([device]),
      datum: InlineDatum(
        CredentialDatum {
          role: Driver,
          device_key: device,
          expires_at: Some(1795654800000),
        },
      ),
    }
  !spend(spending(held([device]), [], [relocked]))
}

test every_token_in_the_output_must_go() {
  let kept = Output { ..refund(), value: held([other_device]).value }
  !spend(spending(held([device, other_device]), [device], [kept]))
}

test burning_both_tokens_is_fine() {
  spend(spending(held([device, other_device]), [device, other_device], [refund()]))
}

test ada_sent_here_by_mistake_can_be_recovered() {
  let ada_only = Output { ..held([]), datum: NoDatum }
  spend(spending(ada_only, [], [refund()]))
}

test spending_an_input_that_is_not_in_the_transaction_fails() fail {
  spend(Transaction { ..spending(held([device]), [device], []), inputs: [] })
}
