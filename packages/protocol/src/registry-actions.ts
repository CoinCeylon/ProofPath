import { fromHex, KEY_LEN, NONCE_LEN, SIG_LEN, toHex } from './bytes.js';
import { ROLE_CODES } from './custody.js';
import { ByteWriter } from './encoding.js';
import { signedDigest, type Hex } from './evidence.js';
import {
  approveOperator,
  burnCredential,
  mintCredential,
  removeApproval,
  type Registry,
  type RegistryResult,
  type RegistryRole,
} from './registry.js';
import { sign, verify } from './signing.js';

// Issuer actions on the credential registry, each signed by the issuer's own
// key. On Cardano the issuer's key is what authorises minting or burning under
// its policy; here the same signature authorises the action in the local
// adapter, so both adapters accept exactly the same signed requests.
//
// Byte layout in EVIDENCE.md ("Registry actions").

export const REGISTRY_ACTION_DOMAIN = 'proofpath/registry-action/v1';

export type RegistryAction =
  | {
      type: 'mint';
      issuerId: string;
      nonce: Hex;
      at: number;
      role: RegistryRole;
      publicKey: Hex;
      /** Set for a day credential. */
      expiresAt?: number;
    }
  | { type: 'burn'; issuerId: string; nonce: Hex; at: number; publicKey: Hex }
  | { type: 'approve'; issuerId: string; nonce: Hex; at: number; operatorId: string }
  | { type: 'remove_approval'; issuerId: string; nonce: Hex; at: number; operatorId: string };

export interface SignedRegistryAction {
  action: RegistryAction;
  /** Ed25519 by the key of `action.issuerId`. */
  signature: Hex;
}

export const REGISTRY_ACTION_CODES = { mint: 1, burn: 2, approve: 3, remove_approval: 4 } as const;

export function encodeRegistryAction(a: RegistryAction): Uint8Array {
  const w = new ByteWriter()
    .u8(REGISTRY_ACTION_CODES[a.type])
    .text(a.issuerId, 'issuerId')
    .fixed(fromHex(a.nonce), NONCE_LEN, 'nonce')
    .u64(a.at);
  switch (a.type) {
    case 'mint':
      w.u8(ROLE_CODES[a.role]).fixed(fromHex(a.publicKey), KEY_LEN, 'publicKey');
      if (a.expiresAt === undefined) w.u8(0);
      else w.u8(1).u64(a.expiresAt);
      break;
    case 'burn':
      w.fixed(fromHex(a.publicKey), KEY_LEN, 'publicKey');
      break;
    case 'approve':
    case 'remove_approval':
      w.text(a.operatorId, 'operatorId');
      break;
  }
  return w.finish();
}

/** Identifies an action: the digest of exactly the bytes the issuer signed. */
export function registryActionId(a: RegistryAction): Hex {
  return signedDigest(REGISTRY_ACTION_DOMAIN, encodeRegistryAction(a));
}

export function signRegistryAction(a: RegistryAction, issuerSecretKey: Uint8Array): SignedRegistryAction {
  return { action: a, signature: toHex(sign(REGISTRY_ACTION_DOMAIN, encodeRegistryAction(a), issuerSecretKey)) };
}

export type ActionCheckError = 'malformed' | 'unknown_issuer' | 'bad_signature';

/** Checks the action is well formed and signed by the key the registry holds for its issuer. */
export function verifyRegistryAction(r: Registry, s: SignedRegistryAction): ActionCheckError | null {
  let bytes: Uint8Array;
  try {
    bytes = encodeRegistryAction(s.action);
  } catch {
    return 'malformed';
  }
  const issuer = r.issuers.find((i) => i.id === s.action.issuerId);
  if (!issuer) return 'unknown_issuer';
  try {
    if (!verify(REGISTRY_ACTION_DOMAIN, bytes, fromHex(s.signature, SIG_LEN), fromHex(issuer.publicKey, KEY_LEN))) {
      return 'bad_signature';
    }
  } catch {
    return 'bad_signature';
  }
  return null;
}

/** Applies an action through the registry rules. Does not check the signature: call verifyRegistryAction first. */
export function applyRegistryAction(r: Registry, a: RegistryAction): RegistryResult {
  switch (a.type) {
    case 'mint':
      return mintCredential(r, a.issuerId, {
        role: a.role,
        publicKey: a.publicKey,
        at: a.at,
        ...(a.expiresAt !== undefined ? { expiresAt: a.expiresAt } : {}),
      });
    case 'burn':
      return burnCredential(r, a.issuerId, a.publicKey);
    case 'approve':
      return approveOperator(r, a.issuerId, a.operatorId, a.at);
    case 'remove_approval':
      return removeApproval(r, a.issuerId, a.operatorId);
  }
}
