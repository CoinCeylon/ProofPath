import { useCallback, useEffect, useState } from 'react';
import type { Actor } from './api.js';
import { createDeviceKey, deviceKeyStatus, WrongPinError } from './device/deviceKey.js';
import { enrolDeviceKey, enrolmentFor } from './device/enrolment.js';
import { guardedChangePin, guardedUnlock, PinLockedError, pinGuardStatus, resetPinGuard } from './device/pinGuard.js';
import { cancelReplacement, finishReplacement, pendingReplacement, startReplacement } from './device/replaceKey.js';
import { fingerprint, lockActiveSigner, setActiveSigner, useActiveSigner } from './device/session.js';
import { CreateKeyStep, KeyStatusStep } from './enrol/KeySteps.js';
import { ChangePinStep, ReplaceKeyStep } from './enrol/ManageKeySteps.js';
import { RegisterStep } from './enrol/RegisterStep.js';

// Device setup: create this phone's PIN-locked signing key, unlock it for duty,
// register it with the coordinator, change the PIN, and replace the key.
// Every PIN check goes through the stored wrong-PIN limit (device/pinGuard.ts).
// Drivers and gate staff also need a credential from their issuer (van
// operator or school) on the coordinator before their signatures count.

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
  if (e instanceof PinLockedError) return e.message;
  return e instanceof Error ? e.message : String(e);
}

export function EnrolPage({ actor, onOpenIssuer }: EnrolPageProps) {
  const signer = useActiveSigner();
  const [keyState, setKeyState] = useState<KeyState>({ status: 'loading' });
  const [pendingKey, setPendingKey] = useState<string | null>(null);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [refreshToken, setRefreshToken] = useState(0);
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try {
      const [s, pending, guard] = await Promise.all([deviceKeyStatus(), pendingReplacement(), pinGuardStatus()]);
      setKeyState(s ? { status: 'ready', publicKey: s.publicKey, createdAt: s.createdAt } : { status: 'none' });
      setPendingKey(pending);
      setLockedUntil(guard.lockedUntil);
    } catch (e) {
      setKeyState({ status: 'error', message: message(e) });
    }
  }, []);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs one action, shows its result or error, then re-reads the phone's key state. */
  async function run(label: string, task: () => Promise<string | void>): Promise<void> {
    setBusy(label);
    setError(null);
    setNotice(null);
    try {
      const done = await task();
      if (done) setNotice(done);
    } catch (e) {
      setError(message(e));
    } finally {
      setBusy(null);
      await refresh();
      setRefreshToken((n) => n + 1);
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
              void run('Creating key', async () => {
                const created = await createDeviceKey(pin);
                await resetPinGuard();
                setActiveSigner(created);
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
              lockedUntil={lockedUntil}
              onUnlock={(pin) =>
                void run('Unlocking', async () => {
                  setActiveSigner(await guardedUnlock(pin));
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
              refreshToken={refreshToken}
              onOpenIssuer={onOpenIssuer}
              onRegister={(label) =>
                void run('Registering key', async () => {
                  if (!actor) throw new Error('Sign in with your account first.');
                  const r = await enrolDeviceKey(actor, keyState.publicKey, label);
                  return `Registered with the coordinator as ${r.keyId}.`;
                })
              }
            />
            <ChangePinStep
              disabled={busy !== null}
              lockedUntil={lockedUntil}
              onChange={(current, next) =>
                void run('Changing PIN', async () => {
                  await guardedChangePin(current, next);
                  return 'PIN changed. The key itself is the same, so nothing needs re-registering.';
                })
              }
            />
            <ReplaceKeyStep
              actor={actor}
              oldKey={keyState.publicKey}
              pendingKey={pendingKey}
              disabled={busy !== null}
              onStart={(pin) =>
                void run('Making new key', async () => {
                  const pub = await startReplacement(pin);
                  return `New key ${fingerprint(pub)} made. Your current key still works. When the new key is approved, press "Register new key and switch".`;
                })
              }
              onFinish={() =>
                void run('Registering new key', async () => {
                  if (!actor) throw new Error('Sign in with your account first.');
                  const oldKey = keyState.publicKey;
                  const wasEnrolled = enrolmentFor(oldKey);
                  const label = wasEnrolled?.deviceLabel ?? '';
                  const pub = await finishReplacement(async (newKey) => {
                    await enrolDeviceKey(actor, newKey, label, wasEnrolled ? oldKey : undefined);
                  });
                  lockActiveSigner();
                  return `Switched to the new key ${fingerprint(pub)}. The old key ${fingerprint(oldKey)} is deleted. Unlock with your new PIN.`;
                })
              }
              onCancel={() =>
                void run('Cancelling', async () => {
                  await cancelReplacement();
                  return 'Replacement cancelled. Your current key is unchanged.';
                })
              }
            />
          </>
        )}
      </div>
    </section>
  );
}