import { fromHex, keyPairFromSeed, toHex, type RegistryAction } from '@proofpath/protocol';

// Shared pieces for the issuer controls. No issuer key is ever built into the
// app: the issuer pastes their own key each time (see IssuerPage), and the
// coordinator checks every signed action.

export const HEX_KEY = /^[0-9a-f]{64}$/;

const ERROR_TEXT: Readonly<Record<string, string>> = {
  unknown_issuer: 'That issuer is not in the coordinator’s registry.',
  issuer_not_authorized: 'The coordinator did not accept this issuer’s signature.',
  issuer_cannot_mint_role: 'This issuer cannot issue that role (operators issue drivers, schools issue gate staff).',
  key_already_registered: 'That key already holds a credential. Revoke it first.',
  day_credential_not_driver: 'Day keys are for drivers only.',
  day_credential_expired: 'A day key must end after it starts.',
  day_credential_too_long: 'A day key can last at most 24 hours.',
  not_registered: 'That key has no credential.',
  not_credential_issuer: 'Only the issuer that issued this credential can revoke it.',
  approver_not_school: 'Only a school can approve an operator.',
  approved_not_operator: 'Only a van operator can be approved.',
  already_approved: 'This school already approves that operator.',
  not_approved: 'This school does not approve that operator.',
  stale_action: 'The action is too old. Check this phone’s clock.',
  replayed_action: 'That exact action was already applied.',
  malformed: 'The action is malformed.',
  offline: 'Could not reach the coordinator.',
};

export function explain(code: string, fallback: string): string {
  return ERROR_TEXT[code] ?? fallback;
}

/** The public key of a pasted issuer secret key, or null if it is not 64 hex characters. */
export function issuerPublicKeyFor(secretHex: string): string | null {
  const clean = secretHex.trim().toLowerCase();
  if (!HEX_KEY.test(clean)) return null;
  const seed = fromHex(clean);
  try {
    return toHex(keyPairFromSeed(seed).publicKey);
  } finally {
    seed.fill(0);
  }
}

/** Builds one issuer action from the common fields (issuer, fresh nonce, time); the page signs and submits it. */
export type Act = (build: (base: { issuerId: string; nonce: string; at: number }) => RegistryAction, done: string) => Promise<void>;