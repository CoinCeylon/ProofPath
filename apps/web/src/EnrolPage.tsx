import { useText } from './ui/language.js';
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
  const t = useText();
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
              <h2>{t("My Phone")}</h2>
              <DetailHelp label={t("About My Phone")}>{t("Your PIN unlocks this phone so it can confirm handovers. The PIN never leaves this phone.")}</DetailHelp>
            </div>
          </div>
        </div>
        {keyState.status === 'ready' && (
          <StatusBadge tone={isUnlocked ? 'pass' : 'idle'}>
            {isUnlocked ? t('Unlocked') : t('Locked')}
          </StatusBadge>
        )}
      </div>

      {busy && <p className="state-box">{busy}…</p>}
      {notice && <p className="state-box">{t(notice)}</p>}
      {error && <p className="state-box state-error">{t(error)}</p>}

      <div className="check-list">
        {keyState.status === 'loading' && <p className="state-box">{t("Checking this phone…")}</p>}
        {keyState.status === 'error' && (
          <p className="state-box state-error">{t("Key storage unavailable:")} {keyState.message}</p>
        )}

        {keyState.status === 'none' && (
          <CreateKeyStep
            disabled={busy !== null}
            onCreate={(pin) =>
              void run(t('Setting up'), async () => {
                const created = await createDeviceKey(pin);
                await resetPinGuard();
                setActiveSigner(created);
                return 'PIN set. Now link this phone to your account below.';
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
                void run(t('Unlocking'), async () => {
                  setActiveSigner(await guardedUnlock(pin));
                  return 'Unlocked.';
                })
              }
              onLock={() => {
                lockActiveSigner();
                setNotice(t('Locked.'));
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
                void run(t('Linking'), async () => {
                  if (!actor) throw new Error(t('Sign in first.'));
                  const r = await enrolDeviceKey(actor, keyState.publicKey, label);
                  return 'This phone is linked to your account.';
                })
              }
            />
            <ChangePinStep
              disabled={busy !== null}
              lockedUntil={lockedUntil}
              onChange={(current, next) =>
                void run(t('Changing PIN'), async () => {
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
                void run(t('Starting over'), async () => {
                  const pub = await startReplacement(pin);
                  return 'New PIN set. Finish below when it is approved.';
                })
              }
              onFinish={() =>
                void run(t('Switching'), async () => {
                  if (!actor) throw new Error(t('Sign in first.'));
                  const oldKey = keyState.publicKey;
                  const wasEnrolled = enrolmentFor(oldKey);
                  const label = wasEnrolled?.deviceLabel ?? '';
                  const pub = await finishReplacement(async (newKey) => {
                    await enrolDeviceKey(actor, newKey, label, wasEnrolled ? oldKey : undefined);
                  });
                  lockActiveSigner();
                  return 'Done. Unlock with your new PIN.';
                })
              }
              onCancel={() =>
                void run(t('Cancelling'), async () => {
                  await cancelReplacement();
                  return 'Cancelled.';
                })
              }
            />
          </>
        )}
      </div>
    </section>
  );
}
