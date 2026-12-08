import { useEffect, useState } from 'react';
import { fingerprint } from '../device/session.js';
import { PinField } from './PinField.js';

// Step 1 of device setup: create the key, or show it and unlock or lock it.
// The wrong-PIN limit itself lives in device/pinGuard.ts (stored on the
// phone); this screen only shows the countdown it reports.

export function CreateKeyStep({ disabled, onCreate }: { disabled: boolean; onCreate: (pin: string) => void }) {
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const tooShort = pin.length < 6;
  const mismatch = pin2.length > 0 && pin !== pin2;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>1. Create This Phone&apos;s Key</strong>
        <span className="badge badge-idle">No Key</span>
      </div>
      <p className="muted">Choose a 6 to 12 digit PIN. You will need it every time you go on duty.</p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Type the PIN Again" value={pin2} onChange={setPin2} autoComplete="new-password" />
      {mismatch && <p className="state-box state-error">The two PINs do not match.</p>}
      <button type="button" disabled={disabled || tooShort || pin !== pin2} onClick={() => onCreate(pin)}>
        Create Key
      </button>
    </div>
  );
}

/** Seconds left until `until`, updated every second while it is in the future. */
export function useSecondsUntil(until: number): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    setNow(Date.now());
    if (until <= Date.now()) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [until]);
  return Math.max(0, Math.ceil((until - now) / 1000));
}

export function KeyStatusStep({
  publicKey,
  createdAt,
  unlocked,
  disabled,
  lockedUntil,
  onUnlock,
  onLock,
}: {
  publicKey: string;
  createdAt: number;
  unlocked: boolean;
  disabled: boolean;
  /** From the PIN guard: no PIN may be tried before this time. */
  lockedUntil: number;
  onUnlock: (pin: string) => void;
  onLock: () => void;
}) {
  const [pin, setPin] = useState('');
  const waitSeconds = useSecondsUntil(lockedUntil);

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>1. This Phone&apos;s Key</strong>
        <span className={`badge ${unlocked ? 'badge-pass' : 'badge-idle'}`}>{unlocked ? 'Unlocked' : 'Locked'}</span>
      </div>
      <ul className="phase-list">
        <li>
          Fingerprint <code>{fingerprint(publicKey)}</code>
        </li>
        <li>Created {new Date(createdAt).toLocaleString()}</li>
      </ul>
      {unlocked ? (
        <button type="button" onClick={onLock}>
          Lock
        </button>
      ) : (
        <>
          <PinField label="PIN" value={pin} onChange={setPin} autoComplete="current-password" />
          {waitSeconds > 0 && (
            <p className="state-box state-error">Too many wrong PINs. Try again in {waitSeconds}s.</p>
          )}
          <button
            type="button"
            disabled={disabled || pin.length < 6 || waitSeconds > 0}
            onClick={() => {
              onUnlock(pin);
              setPin('');
            }}
          >
            Unlock for Duty
          </button>
        </>
      )}
    </div>
  );
}