import {
  LocalRegistryAdapter,
  type Registry,
  type SignedRegistryAction,
  type SubmitResult,
} from '@proofpath/protocol';
import registryJson from '@proofpath/fixtures/registry.json';

// LOCAL credential registry for the issuer controls. It starts from the
// shared fixture (fixtures/registry.json, the registry as Cardano will hold it)
// and uses the protocol's LocalRegistryAdapter, so every action is checked
// with exactly the same rules and issuer signatures as the chain will use.
// Changes are kept in this browser only and are labelled `local` on screen.
// The real Cardano Preprod registry replaces this in the 28 Nov integration.

const STORAGE_KEY = 'proofpath.localRegistry.v1';
const LABELS_KEY = 'proofpath.localRegistry.labels.v1';

const FIXTURE = registryJson as unknown as { registry: Registry; holders: Record<string, string> };

function isRegistry(value: unknown): value is Registry {
  const r = value as Registry | null;
  return !!r && Array.isArray(r.issuers) && Array.isArray(r.credentials) && Array.isArray(r.approvals);
}

function loadSnapshot(): Registry {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) {
      const parsed: unknown = JSON.parse(raw);
      if (isRegistry(parsed)) return parsed;
    }
  } catch {
    // fall through to the fixture
  }
  return FIXTURE.registry;
}

let adapter: LocalRegistryAdapter | null = null;

export function localRegistry(): LocalRegistryAdapter {
  if (!adapter) adapter = new LocalRegistryAdapter(loadSnapshot());
  return adapter;
}

/** Verifies and applies one signed issuer action, then saves the new registry in this browser. */
export async function submitLocalAction(signed: SignedRegistryAction): Promise<SubmitResult> {
  const reg = localRegistry();
  const result = await reg.submit(signed);
  if (result.ok) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(await reg.snapshot()));
  }
  return result;
}

/** Throws away local changes and starts again from the shared fixture. */
export function resetLocalRegistry(): void {
  localStorage.removeItem(STORAGE_KEY);
  localStorage.removeItem(LABELS_KEY);
  adapter = new LocalRegistryAdapter(FIXTURE.registry);
}

/** Who each public key belongs to: fixture holders plus labels given when issuing. */
export function keyLabels(): Record<string, string> {
  let local: Record<string, string> = {};
  try {
    const raw = localStorage.getItem(LABELS_KEY);
    if (raw) local = JSON.parse(raw) as Record<string, string>;
  } catch {
    local = {};
  }
  return { ...FIXTURE.holders, ...local };
}

export function setKeyLabel(publicKeyHex: string, label: string): void {
  const trimmed = label.trim();
  if (!trimmed) return;
  let local: Record<string, string> = {};
  try {
    const raw = localStorage.getItem(LABELS_KEY);
    if (raw) local = JSON.parse(raw) as Record<string, string>;
  } catch {
    local = {};
  }
  local[publicKeyHex] = trimmed;
  localStorage.setItem(LABELS_KEY, JSON.stringify(local));
}