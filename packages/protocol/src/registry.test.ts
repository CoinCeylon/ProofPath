import { describe, expect, it } from 'vitest';
import {
  approveOperator,
  burnCredential,
  checkKey,
  DAY_CREDENTIAL_MAX_MS,
  EMPTY_REGISTRY,
  mintCredential,
  removeApproval,
  type Registry,
  type RegistryResult,
} from './registry.js';

const T = 1_795_600_000_000;
const HOUR = 60 * 60 * 1000;
const key = (n: number) => n.toString(16).padStart(2, '0').repeat(32);
const [DRIVER, DRIVER_2, SUB_DRIVER, GATE_A, GATE_B] = [1, 2, 3, 4, 5].map(key) as [string, string, string, string, string];

function ok(r: RegistryResult): Registry {
  if (!r.ok) throw new Error(`expected ok, got ${r.error}`);
  return r.registry;
}
const err = (r: RegistryResult | ReturnType<typeof checkKey>) => (r.ok ? 'ok' : r.error);

/** operator-1 is approved by school-a only; operator-2 by nobody. */
function base(): Registry {
  let r: Registry = {
    ...EMPTY_REGISTRY,
    issuers: [
      { id: 'operator-1', kind: 'operator', publicKey: key(0xa1) },
      { id: 'operator-2', kind: 'operator', publicKey: key(0xa2) },
      { id: 'school-a', kind: 'school', publicKey: key(0xb1) },
      { id: 'school-b', kind: 'school', publicKey: key(0xb2) },
    ],
  };
  r = ok(approveOperator(r, 'school-a', 'operator-1', T));
  r = ok(mintCredential(r, 'operator-1', { role: 'driver', publicKey: DRIVER, at: T }));
  r = ok(mintCredential(r, 'operator-2', { role: 'driver', publicKey: DRIVER_2, at: T }));
  r = ok(mintCredential(r, 'school-a', { role: 'gate_staff', publicKey: GATE_A, at: T }));
  r = ok(mintCredential(r, 'school-b', { role: 'gate_staff', publicKey: GATE_B, at: T }));
  return r;
}

const asDriver = (r: Registry, publicKey: string, schoolIds: string[], at = T + HOUR) =>
  checkKey(r, { publicKey, role: 'driver', at, schoolIds });
const asGate = (r: Registry, publicKey: string, schoolIds: string[], at = T + HOUR) =>
  checkKey(r, { publicKey, role: 'gate_staff', at, schoolIds });

describe('issuer mint', () => {
  it('lets an operator mint drivers and a school mint gate staff', () => {
    const r = base();
    expect(err(asDriver(r, DRIVER, ['school-a']))).toBe('ok');
    expect(err(asGate(r, GATE_A, ['school-a']))).toBe('ok');
  });

  it('refuses the wrong issuer kind for a role', () => {
    const r = base();
    expect(err(mintCredential(r, 'operator-1', { role: 'gate_staff', publicKey: key(9), at: T }))).toBe('issuer_cannot_mint_role');
    expect(err(mintCredential(r, 'school-a', { role: 'driver', publicKey: key(9), at: T }))).toBe('issuer_cannot_mint_role');
    expect(err(mintCredential(r, 'nobody', { role: 'driver', publicKey: key(9), at: T }))).toBe('unknown_issuer');
  });

  it('never lets one key hold two credentials', () => {
    const r = base();
    expect(err(mintCredential(r, 'school-a', { role: 'gate_staff', publicKey: DRIVER, at: T }))).toBe('key_already_registered');
    expect(err(mintCredential(r, 'operator-2', { role: 'driver', publicKey: DRIVER, at: T }))).toBe('key_already_registered');
  });

  it('does not change the registry it was given', () => {
    const r = base();
    const before = JSON.stringify(r);
    mintCredential(r, 'operator-1', { role: 'driver', publicKey: key(9), at: T });
    expect(JSON.stringify(r)).toBe(before);
  });
});

describe('day credential', () => {
  const day = (r: Registry, expiresAt: number, role: 'driver' | 'gate_staff' = 'driver', issuerId = 'operator-1') =>
    mintCredential(r, issuerId, { role, publicKey: SUB_DRIVER, at: T, expiresAt });

  it('is valid until it expires', () => {
    const r = ok(day(base(), T + 12 * HOUR));
    expect(err(asDriver(r, SUB_DRIVER, ['school-a'], T + 11 * HOUR))).toBe('ok');
    expect(err(asDriver(r, SUB_DRIVER, ['school-a'], T + 12 * HOUR))).toBe('expired');
    expect(err(asDriver(r, SUB_DRIVER, ['school-a'], T - 1))).toBe('not_yet_valid');
  });

  it('lasts at most 24 hours and must end after it starts', () => {
    expect(err(day(base(), T + DAY_CREDENTIAL_MAX_MS))).toBe('ok');
    expect(err(day(base(), T + DAY_CREDENTIAL_MAX_MS + 1))).toBe('day_credential_too_long');
    expect(err(day(base(), T))).toBe('day_credential_expired');
  });

  it('is for drivers only', () => {
    expect(err(day(base(), T + HOUR, 'gate_staff', 'school-a'))).toBe('day_credential_not_driver');
  });

  it('still needs the operator to be approved', () => {
    const r = ok(day(base(), T + 12 * HOUR, 'driver', 'operator-2'));
    expect(err(asDriver(r, SUB_DRIVER, ['school-a']))).toBe('operator_not_approved');
  });
});

describe('burn', () => {
  it('revokes a key, and only its issuer can do it', () => {
    const r = base();
    expect(err(burnCredential(r, 'operator-2', DRIVER))).toBe('not_credential_issuer');
    expect(err(burnCredential(r, 'school-a', DRIVER))).toBe('not_credential_issuer');
    const burned = ok(burnCredential(r, 'operator-1', DRIVER));
    expect(err(asDriver(burned, DRIVER, ['school-a']))).toBe('not_registered');
    expect(err(burnCredential(burned, 'operator-1', DRIVER))).toBe('not_registered');
  });

  it('lets the issuer mint a replacement key afterwards', () => {
    const r = ok(burnCredential(base(), 'school-a', GATE_A));
    const replaced = ok(mintCredential(r, 'school-a', { role: 'gate_staff', publicKey: key(0x44), at: T + HOUR }));
    expect(err(asGate(replaced, key(0x44), ['school-a'], T + 2 * HOUR))).toBe('ok');
    expect(err(asGate(replaced, GATE_A, ['school-a'], T + 2 * HOUR))).toBe('not_registered');
  });
});

describe('school approval', () => {
  it('only a school approves, and only an operator can be approved', () => {
    const r = base();
    expect(err(approveOperator(r, 'operator-1', 'operator-2', T))).toBe('approver_not_school');
    expect(err(approveOperator(r, 'school-a', 'school-b', T))).toBe('approved_not_operator');
    expect(err(approveOperator(r, 'school-a', 'operator-1', T))).toBe('already_approved');
    expect(err(approveOperator(r, 'school-z', 'operator-1', T))).toBe('unknown_issuer');
  });

  it('a driver counts only on trips with a school that approved their operator', () => {
    const r = base();
    expect(err(asDriver(r, DRIVER, ['school-a', 'school-b']))).toBe('ok');
    expect(err(asDriver(r, DRIVER, ['school-b']))).toBe('operator_not_approved');
    expect(err(asDriver(r, DRIVER_2, ['school-a']))).toBe('operator_not_approved');
    const approved = ok(approveOperator(r, 'school-b', 'operator-2', T));
    expect(err(asDriver(approved, DRIVER_2, ['school-b']))).toBe('ok');
  });

  it('removing an approval invalidates all of that operator’s drivers at once', () => {
    let r = ok(mintCredential(base(), 'operator-1', { role: 'driver', publicKey: SUB_DRIVER, at: T }));
    r = ok(removeApproval(r, 'school-a', 'operator-1'));
    expect(err(asDriver(r, DRIVER, ['school-a']))).toBe('operator_not_approved');
    expect(err(asDriver(r, SUB_DRIVER, ['school-a']))).toBe('operator_not_approved');
    expect(err(removeApproval(r, 'school-a', 'operator-1'))).toBe('not_approved');
    expect(err(removeApproval(r, 'operator-1', 'operator-1'))).toBe('approver_not_school');
  });
});

describe('checking a key', () => {
  it('ties gate staff to their own school', () => {
    const r = base();
    expect(err(asGate(r, GATE_A, ['school-b']))).toBe('wrong_school');
    expect(err(asGate(r, GATE_B, ['school-b']))).toBe('ok');
  });

  it('refuses a key signing as a role it was not issued for', () => {
    const r = base();
    expect(err(asGate(r, DRIVER, ['school-a']))).toBe('wrong_role');
    expect(err(asDriver(r, GATE_A, ['school-a']))).toBe('wrong_role');
    expect(err(asDriver(r, key(0x77), ['school-a']))).toBe('not_registered');
  });

  it('rejects a credential under the wrong kind of issuer, as could appear in raw chain state', () => {
    const r: Registry = { ...base(), credentials: [{ issuerId: 'school-a', role: 'driver', publicKey: key(0x55), mintedAt: T }] };
    expect(err(asDriver(r, key(0x55), ['school-a']))).toBe('wrong_issuer');
  });
});
