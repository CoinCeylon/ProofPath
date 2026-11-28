import { useEffect, useState } from 'react';
import { fingerprint } from '../device/session.js';
import { PinField } from './PinField.js';

// Step 1 of device setup: create the key, or show it and unlock or lock it.

const MAX_WRONG_PINS = 5;
const LOCKOUT_MS = 30_000;

export function CreateKeyStep({ disabled, onCreate }: { disabled: boolean; onCreate: (pin: string) => void }) {
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const tooShort = pin.length < 6;
  const mismatch = pin2.length > 0 && pin !== pin2;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>1. Create this phone&apos;s key</strong>
        <span className="badge badge-idle">NO KEY</span>
      </div>
      <p className="muted">Choose a 6 to 12 digit PIN. You will need it every time you go on duty.</p>
      <PinField label="New PIN" value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label="Type the PIN again" value={pin2} onChange={setPin2} autoComplete="new-password" />
      {mismatch && <p className="state-box state-error">The two PINs do not match.</p>}
      <button type="button" disabled={disabled || tooShort || pin !== pin2} onClick={() => onCreate(pin)}>
        Create key
      </button>
    </div>
  );
}

export function KeyStatusStep({
  publicKey,
  createdAt,
  unlocked,
  disabled,
  onUnlock,
  onLock,
}: {
  publicKey: string;
  createdAt: number;
  unlocked: boolean;
  disabled: boolean;
  onUnlock: (pin: string) => Promise<boolean>;
  onLock: () => void;
}) {
  const [pin, setPin] = useState('');
  const [wrong, setWrong] = useState(0);
  const [lockedUntil, setLockedUntil] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const waiting = lockedUntil > now;

  useEffect(() => {
    if (!waiting) return;
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [waiting]);

  async function unlock() {
    const ok = await onUnlock(pin);
    setPin('');
    if (ok) {
      setWrong(0);
      return;
    }
    // After several wrong PINs, make the user wait before trying again.
    const next = wrong + 1;
    if (next >= MAX_WRONG_PINS) {
      setWrong(0);
      setLockedUntil(Date.now() + LOCKOUT_MS);
      setNow(Date.now());
    } else {
      setWrong(next);
    }
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>1. This phone&apos;s key</strong>
        <span className={`badge ${unlocked ? 'badge-pass' : 'badge-idle'}`}>{unlocked ? 'UNLOCKED' : 'LOCKED'}</span>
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
          {waiting && (
            <p className="state-box state-error">
              Too many wrong PINs. Try again in {Math.ceil((lockedUntil - now) / 1000)}s.
            </p>
          )}
          <button
            type="button"
            disabled={disabled || pin.length < 6 || waiting}
            onClick={() => void unlock()}
          >
            Unlock for duty
          </button>
        </>
      )}
    </div>
  );
}