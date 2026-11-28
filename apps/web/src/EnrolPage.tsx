import { useCallback, useEffect, useState } from 'react';
import type { Actor } from './api.js';
import {
  changeDevicePin,
  createDeviceKey,
  deviceKeyStatus,
  removeDeviceKey,
  unlockDeviceKey,
  WrongPinError,
} from './device/deviceKey.js';
import { enrolDeviceKey, enrolmentFor } from './device/enrolment.js';
import { fingerprint, lockActiveSigner, setActiveSigner, useActiveSigner } from './device/session.js';
import { CreateKeyStep, KeyStatusStep } from './enrol/KeySteps.js';
import { ChangePinStep, ReplaceKeyStep } from './enrol/ManageKeySteps.js';
import { RegisterStep } from './enrol/RegisterStep.js';

// Device setup: create this phone's PIN-locked signing key, unlock it for duty,
// register it with the coordinator, change the PIN, and replace the key.
// Drivers and gate staff also need a credential from their issuer (van
// operator or school) before their signatures count; see IssuerPage.

type KeyState =
  | { status: 'loading' }
  | { status: 'none' }
  | { status: 'ready'; publicKey: string; createdAt: number }
  | { status: 'error'; message: string };

interface EnrolPageProps {
  actor: Actor | null;
  onOpenIssuer: () => void;
}

function message(e: unknown): string {
  if (e instanceof WrongPinError) return 'Wrong PIN.';
  return e instanceof Error ? e.message : String(e);
}

export function EnrolPage({ actor, onOpenIssuer }: EnrolPageProps) {
  const signer = useActiveSigner();
  const [keyState, setKeyState] = useState<KeyState>({ status: 'loading' });
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const s = await deviceKeyStatus();
      setKeyState(s ? { status: 'ready', publicKey: s.publicKey, createdAt: s.createdAt } : { status: 'none' });
    } catch (e) {
      setKeyState({ status: 'error', message: message(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs one action, shows its result or error, and returns whether it worked. */
  async function run(label: string, task: () => Promise<string | void>): Promise<boolean> {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const done = await task();
      if (done) setNotice(done);
      return true;
    } catch (e) {
      setError(message(e));
      return false;
    } finally {
      setBusy(null);
      await refresh();
    }
  }

  return (
    <section className="card">
      <h2>Device Setup</h2>
      <p className="muted">
        This phone signs every handover with its own key. The key is created here, never leaves the phone, and is locked
        under your PIN.
      </p>

      {busy && <p className="state-box">{busy}… (this can take a few seconds on a phone)</p>}
      {notice && <p className="state-box">{notice}</p>}
      {error && <p className="state-box state-error">{error}</p>}

      <div className="check-list">
        {keyState.status === 'loading' && <p className="state-box">Checking this phone for a key…</p>}
        {keyState.status === 'error' && (
          <p className="state-box state-error">Key storage is not available: {keyState.message}</p>
        )}

        {keyState.status === 'none' && (
          <CreateKeyStep
            disabled={busy !== null}
            onCreate={(pin) =>
              run('Creating key', async () => {
                setActiveSigner(await createDeviceKey(pin));
                return 'Key created and unlocked. Next, register it below.';
              })
            }
          />
        )}

        {keyState.status === 'ready' && (
          <>
            <KeyStatusStep
              publicKey={keyState.publicKey}
              createdAt={keyState.createdAt}
              unlocked={signer !== null && signer.publicKey === keyState.publicKey}
              disabled={busy !== null}
              onUnlock={(pin) =>
                run('Unlocking', async () => {
                  setActiveSigner(await unlockDeviceKey(pin));
                  return 'Unlocked. This phone can sign until you lock it or close the app.';
                })
              }
              onLock={() => {
                lockActiveSigner();
                setNotice('Locked. The PIN is needed to sign again.');
              }}
            />
            <RegisterStep
              key={keyState.publicKey}
              actor={actor}
              publicKey={keyState.publicKey}
              disabled={busy !== null}
              onOpenIssuer={onOpenIssuer}
              onRegister={(label) =>
                run('Registering key', async () => {
                  if (!actor) throw new Error('Sign in with your account first.');
                  const r = await enrolDeviceKey(actor, keyState.publicKey, label);
                  return r.source === 'local'
                    ? 'Saved on this phone (LOCAL). The coordinator enrolment endpoint is not live yet.'
                    : `Registered with the coordinator as ${r.keyId}.`;
                })
              }
            />
            <ChangePinStep
              disabled={busy !== null}
              onChange={(current, next) =>
                run('Changing PIN', async () => {
                  await changeDevicePin(current, next);
                  return 'PIN changed. The key itself is the same, so nothing needs re-registering.';
                })
              }
            />
            <ReplaceKeyStep
              actor={actor}
              oldKey={keyState.publicKey}
              disabled={busy !== null}
              onOpenIssuer={onOpenIssuer}
              onReplace={(pin) =>
                run('Replacing key', async () => {
                  const oldKey = keyState.publicKey;
                  const wasEnrolled = enrolmentFor(oldKey);
                  lockActiveSigner();
                  await removeDeviceKey();
                  const fresh = await createDeviceKey(pin);
                  setActiveSigner(fresh);
                  if (actor && wasEnrolled) {
                    await enrolDeviceKey(actor, fresh.publicKey, wasEnrolled.deviceLabel, oldKey);
                    return `New key ${fingerprint(fresh.publicKey)} registered, replacing ${fingerprint(oldKey)}. Ask your issuer to revoke the old key.`;
                  }
                  return `New key ${fingerprint(fresh.publicKey)} created. Register it below.`;
                })
              }
            />
          </>
        )}
      </div>
    </section>
  );
}