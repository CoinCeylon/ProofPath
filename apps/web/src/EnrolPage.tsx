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
import { AppIcon } from './ui/icons.js';
import { DetailHelp, StatusBadge } from './ui/primitives.js';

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

  const isUnlocked = keyState.status === 'ready' && signer !== null && signer.publicKey === keyState.publicKey;

  return (
    <section className="card">
      <div className="trip-header">
        <div className="session-id">
          <AppIcon name="device" size={26} />
          <div className="trip-title-block">
            <div className="inline-heading">
              <h2>Device Setup</h2>
              <DetailHelp label="About Device Setup">PIN-protected signing key stored only on this phone.</DetailHelp>
            </div>
          </div>
        </div>
        {keyState.status === 'ready' && (
          <StatusBadge tone={isUnlocked ? 'pass' : 'idle'}>
            {isUnlocked ? 'Unlocked' : 'Locked'}
          </StatusBadge>
        )}
      </div>

      {busy && <p className="state-box">{busy}…</p>}
      {notice && <p className="state-box">{notice}</p>}
      {error && <p className="state-box state-error">{error}</p>}

      <div className="check-list">
        {keyState.status === 'loading' && <p className="state-box">Checking device key…</p>}
        {keyState.status === 'error' && (
          <p className="state-box state-error">Key storage unavailable: {keyState.message}</p>
        )}

        {keyState.status === 'none' && (
          <CreateKeyStep
            disabled={busy !== null}
            onCreate={(pin) =>
              void run('Creating key', async () => {
                const created = await createDeviceKey(pin);
                await resetPinGuard();
                setActiveSigner(created);
                return 'Key created and unlocked. Register it below.';
              })
            }
          />
        )}

        {keyState.status === 'ready' && (
          <>
            <KeyStatusStep
              publicKey={keyState.publicKey}
              createdAt={keyState.createdAt}
              unlocked={isUnlocked}
              disabled={busy !== null}
              lockedUntil={lockedUntil}
              onUnlock={(pin) =>
                void run('Unlocking', async () => {
                  setActiveSigner(await guardedUnlock(pin));
                  return 'Signing key unlocked for this session.';
                })
              }
              onLock={() => {
                lockActiveSigner();
                setNotice('Signing key locked.');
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
                  return `Key registered (${r.keyId}).`;
                })
              }
            />
            <ChangePinStep
              disabled={busy !== null}
              lockedUntil={lockedUntil}
              onChange={(current, next) =>
                void run('Changing PIN', async () => {
                  await guardedChangePin(current, next);
                  return 'PIN updated.';
                })
              }
            />
            <ReplaceKeyStep
              actor={actor}
              oldKey={keyState.publicKey}
              pendingKey={pendingKey}
              disabled={busy !== null}
              onStart={(pin) =>
                void run('Creating replacement key', async () => {
                  const pub = await startReplacement(pin);
                  return `Replacement key ${fingerprint(pub)} created. Register it when approved.`;
                })
              }
              onFinish={() =>
                void run('Switching to new key', async () => {
                  if (!actor) throw new Error('Sign in with your account first.');
                  const oldKey = keyState.publicKey;
                  const wasEnrolled = enrolmentFor(oldKey);
                  const label = wasEnrolled?.deviceLabel ?? '';
                  const pub = await finishReplacement(async (newKey) => {
                    await enrolDeviceKey(actor, newKey, label, wasEnrolled ? oldKey : undefined);
                  });
                  lockActiveSigner();
                  return `Switched to new key ${fingerprint(pub)}. Unlock with your new PIN.`;
                })
              }
              onCancel={() =>
                void run('Cancelling', async () => {
                  await cancelReplacement();
                  return 'Replacement cancelled.';
                })
              }
            />
          </>
        )}
      </div>
    </section>
  );
}
