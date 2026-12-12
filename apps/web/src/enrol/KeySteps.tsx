import { useText } from '../ui/language.js';
import { useEffect, useState } from 'react';
import { fingerprint } from '../device/session.js';
import { useAppMode } from '../ui/mode.js';
import { DetailHelp, Button, StatusBadge } from '../ui/primitives.js';
import { PinField } from './PinField.js';

export function CreateKeyStep({ disabled, onCreate }: { disabled: boolean; onCreate: (pin: string) => void }) {
  const t = useText();
  const [pin, setPin] = useState('');
  const [pin2, setPin2] = useState('');
  const tooShort = pin.length < 6;
  const mismatch = pin2.length > 0 && pin !== pin2;

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>{t("1. Set A PIN")}</strong>
        <StatusBadge tone="idle">{t("Not Set")}</StatusBadge>
      </div>
      <p className="muted">{t("Choose a 6 to 12 digit PIN. You will enter it to confirm handovers on this phone.")}</p>
      <PinField label={t("New PIN")} value={pin} onChange={setPin} autoComplete="new-password" />
      <PinField label={t("Confirm PIN")} value={pin2} onChange={setPin2} autoComplete="new-password" />
      {mismatch && <p className="state-box state-error">{t("PINs do not match.")}</p>}
      <Button
        size="full"
        variant="primary"
        disabled={disabled || tooShort || pin !== pin2}
        onClick={() => onCreate(pin)}
      >
        {t("Set PIN")}
      </Button>
    </div>
  );
}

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
  lockedUntil: number;
  onUnlock: (pin: string) => void;
  onLock: () => void;
}) {
  const t = useText();
  const { isDev } = useAppMode();
  const [pin, setPin] = useState('');
  const waitSeconds = useSecondsUntil(lockedUntil);

  return (
    <div className="check-row">
      <div className="check-top">
        <div className="inline-heading">
          <strong>{t("1. Phone Lock")}</strong>
          <DetailHelp label="Phone Lock">
            {t("Unlock with your PIN before you confirm handovers. Lock it when you are done.")}
            {isDev ? <> · Key <code>{fingerprint(publicKey)}</code> · Created {new Date(createdAt).toLocaleString()}</> : ''}
          </DetailHelp>
        </div>
        <StatusBadge tone={unlocked ? 'pass' : 'idle'}>{unlocked ? t('Unlocked') : t('Locked')}</StatusBadge>
      </div>
      {unlocked ? (
        <Button size="action" variant="secondary" onClick={onLock}>
          Lock
        </Button>
      ) : (
        <div className="check-list">
          <PinField label={t("Enter PIN")} value={pin} onChange={setPin} autoComplete="current-password" />
          {waitSeconds > 0 && (
            <p className="state-box state-error">{t("Too many wrong PINs. Wait")} {waitSeconds} {t("seconds.")}</p>
          )}
          <Button
            size="full"
            variant="primary"
            disabled={disabled || pin.length < 6 || waitSeconds > 0}
            onClick={() => {
              onUnlock(pin);
              setPin('');
            }}
          >
            Unlock
          </Button>
        </div>
      )}
    </div>
  );
}
