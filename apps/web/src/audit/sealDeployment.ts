// The live trip-seal validator on Cardano preprod, PINNED in the app itself
// (never taken from the coordinator). Same values as contracts/deploy/
// preprod-seal-run.json and CHAIN_DEPLOYMENTS.cardano.tripSeal in
// services/api/src/contracts/fixtures.ts, which the deploy tests check
// against the deploy records. If the seal validator is redeployed, update
// these with it.
//
// The validator is both the seal's minting policy and the address the seals
// are locked at (the address's script hash IS the policy id), so a seal token
// at this address can only exist if the validator accepted its datum.

export const TRIP_SEAL = {
  network: 'preprod',
  /** Minting policy of the seal tokens; each token's name is the trip's tripRef. */
  policyId: '05feef963bba81f0e1e03809a0a4070b80a970bb18b2d33893cda19f',
  /** Script address where every seal token is locked with its datum. */
  address: 'addr_test1wqzlamuk8wagru8puquqng9yqu9cp2tshvvt95ecj0x6r8c0atrjq',
} as const;