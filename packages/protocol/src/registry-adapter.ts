import type { Hex } from './evidence.js';
import { checkKey, type KeyCheck, type KeyCheckResult, type Registry, type RegistryError } from './registry.js';
import {
  applyRegistryAction,
  registryActionId,
  verifyRegistryAction,
  type ActionCheckError,
  type RegistryAction,
  type SignedRegistryAction,
} from './registry-actions.js';

// The one interface the coordinator uses to read and change the credential
// registry. Two implementations:
//
// - LocalRegistryAdapter (below): in memory, seeded from fixtures. Labelled
//   `local` everywhere it appears, so nobody mistakes it for chain state.
// - The Cardano adapter (later): the same signed actions become mint and
//   burn transactions under each issuer's policy on Preprod.
//
// Calls are async because the Cardano adapter has to wait for the chain.

export type RegistrySource = 'local' | 'cardano-preprod';

/** Refuse actions signed for a time this far from the adapter's clock. */
export const ACTION_MAX_AGE_MS = 10 * 60 * 1000;

export type SubmitError = ActionCheckError | RegistryError | 'stale_action' | 'replayed_action';

export type SubmitResult = { ok: true; actionId: Hex } | { ok: false; error: SubmitError };

export interface AppliedAction {
  actionId: Hex;
  signed: SignedRegistryAction;
  appliedAt: number;
}

export interface RegistryAdapter {
  readonly source: RegistrySource;
  /** The registry as it stands now. */
  snapshot(): Promise<Registry>;
  /** Verifies and applies one signed issuer action. */
  submit(signed: SignedRegistryAction): Promise<SubmitResult>;
  /** Whether a device key may sign as a role for these schools at `check.at` (normally now). */
  checkKey(check: KeyCheck): Promise<KeyCheckResult>;
  /** Every action applied, oldest first. On chain this is the transaction history. */
  history(): Promise<readonly AppliedAction[]>;
}

function isFresh(a: RegistryAction, now: number): boolean {
  return Math.abs(now - a.at) <= ACTION_MAX_AGE_MS;
}

export class LocalRegistryAdapter implements RegistryAdapter {
  readonly source = 'local' as const;
  private registry: Registry;
  private readonly applied: AppliedAction[] = [];
  private readonly seen = new Set<Hex>();

  /**
   * @param initial Starting registry, normally fixtures/registry.json.
   * @param clock   Current time in milliseconds; injectable for tests.
   */
  constructor(
    initial: Registry,
    private readonly clock: () => number = Date.now,
  ) {
    this.registry = initial;
  }

  async snapshot(): Promise<Registry> {
    return this.registry;
  }

  async submit(signed: SignedRegistryAction): Promise<SubmitResult> {
    const problem = verifyRegistryAction(this.registry, signed);
    if (problem) return { ok: false, error: problem };

    const actionId = registryActionId(signed.action);
    if (this.seen.has(actionId)) return { ok: false, error: 'replayed_action' };
    const now = this.clock();
    if (!isFresh(signed.action, now)) return { ok: false, error: 'stale_action' };

    const result = applyRegistryAction(this.registry, signed.action);
    if (!result.ok) return { ok: false, error: result.error };

    this.registry = result.registry;
    this.seen.add(actionId);
    this.applied.push({ actionId, signed, appliedAt: now });
    return { ok: true, actionId };
  }

  async checkKey(check: KeyCheck): Promise<KeyCheckResult> {
    return checkKey(this.registry, check);
  }

  async history(): Promise<readonly AppliedAction[]> {
    return [...this.applied];
  }
}
