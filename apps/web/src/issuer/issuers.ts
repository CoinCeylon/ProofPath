import { checkKey, type Credential, type IssuerKind, type Registry, type RegistryAction } from '@proofpath/protocol';
import keysJson from '@proofpath/fixtures/keys.json';

// Shared pieces for the issuer controls: the fixture TEST issuer keys, plain
// English for registry error codes, and a credential's status right now.

export interface FixtureIssuer {
  issuerId: string;
  kind: IssuerKind;
  publicKeyHex: string;
  secretKeyHex: string;
}

export const ISSUERS = (keysJson as unknown as { issuers: FixtureIssuer[] }).issuers;
export const HEX_KEY = /^[0-9a-f]{64}$/;

const ERROR_TEXT: Readonly<Record<string, string>> = {
  unknown_issuer: 'That issuer is not in the registry.',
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
  bad_signature: 'The issuer signature did not verify.',
  stale_action: 'The action is too old. Check this phone’s clock.',
  replayed_action: 'That exact action was already applied.',
  malformed: 'The action is malformed.',
};

export function explain(code: string): string {
  return ERROR_TEXT[code] ?? code;
}

export function credentialStatus(reg: Registry, c: Credential, now: number): { ok: boolean; text: string } {
  const schools = reg.issuers.filter((i) => i.kind === 'school').map((i) => i.id);
  const res = checkKey(reg, {
    publicKey: c.publicKey,
    role: c.role,
    at: now,
    schoolIds: c.role === 'gate_staff' ? [c.issuerId] : schools,
  });
  return res.ok ? { ok: true, text: 'VALID' } : { ok: false, text: res.error.toUpperCase() };
}

/** Builds one issuer action from the common fields (issuer, fresh nonce, time) and signs and applies it. */
export type Act = (build: (base: { issuerId: string; nonce: string; at: number }) => RegistryAction, done: string) => Promise<void>;