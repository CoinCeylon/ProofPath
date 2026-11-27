import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

// Thin wrapper over the pinned Aiken CLI: build the blueprint, apply
// parameters to a validator, and read back its hash, policy id or address.

export const AIKEN_PROJECT = resolve(import.meta.dirname, '../../aiken');

/** The `aiken` binary: on PATH, or where the official installer puts it. */
export function aikenBinary(): string | null {
  const candidates = ['aiken', join(homedir(), '.aiken', 'bin', process.platform === 'win32' ? 'aiken.exe' : 'aiken')];
  for (const bin of candidates) {
    try {
      execFileSync(bin, ['--version'], { stdio: 'pipe' });
      return bin;
    } catch {
      // try the next one
    }
  }
  return null;
}

function aiken(args: string[]): string {
  const bin = aikenBinary();
  if (!bin) throw new Error('aiken not found: install the pinned version (see contracts/aiken/README.md)');
  return execFileSync(bin, args, { cwd: AIKEN_PROJECT, stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8' }).trim();
}

export function aikenVersion(): string {
  return aiken(['--version']);
}

/** Compiles the project into plutus.json. */
export function build(): void {
  aiken(['build']);
}

export interface Validator {
  module: string;
  validator: string;
}

/**
 * Applies `params` (CBOR hex, in order) to a validator in a temporary copy of
 * the blueprint and passes that copy's path to `run`. The copy is removed
 * afterwards; plutus.json itself is never changed.
 */
export function withApplied<T>(v: Validator, params: string[], run: (blueprint: string) => T): T {
  const dir = mkdtempSync(join(tmpdir(), 'proofpath-blueprint-'));
  try {
    let current = join(AIKEN_PROJECT, 'plutus.json');
    params.forEach((cbor, i) => {
      const next = join(dir, `applied-${i}.json`);
      aiken(['blueprint', 'apply', '-i', current, '-o', next, '-m', v.module, '-v', v.validator, cbor]);
      current = next;
    });
    return run(current);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

export function policyId(v: Validator, blueprint: string): string {
  return aiken(['blueprint', 'policy', '-i', blueprint, '-m', v.module, '-v', v.validator]);
}

export function scriptHash(v: Validator, blueprint: string): string {
  return aiken(['blueprint', 'hash', '-i', blueprint, '-m', v.module, '-v', v.validator]);
}

/** Testnet address (Preprod uses the testnet network id). */
export function testnetAddress(v: Validator, blueprint: string): string {
  return aiken(['blueprint', 'address', '-i', blueprint, '-m', v.module, '-v', v.validator]);
}

export function blueprintExists(): boolean {
  return existsSync(join(AIKEN_PROJECT, 'plutus.json'));
}
