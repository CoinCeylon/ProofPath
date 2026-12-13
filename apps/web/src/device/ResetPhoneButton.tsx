import { useState } from 'react';
import { useText } from '../ui/language.js';
import { Button } from '../ui/primitives.js';
import { resetThisPhone } from './resetPhone.js';

// Developer footer: erase this phone's ProofPath data after a confirm step,
// then reload at the start screen.
export function ResetPhoneButton() {
  const t = useText();
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      await resetThisPhone();
      window.location.replace('/');
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
    }
  }

  if (!asking) {
    return (
      <Button size="full" variant="ghost" onClick={() => setAsking(true)}>
        {t("Reset This Phone")}
      </Button>
    );
  }

  return (
    <div className="check-list">
      <p className="state-box state-error">
        {t(
          "This erases this phone's account, key, PIN, collector passes and any handovers it hasn't sent. The coordinator keeps its records. You can't undo this.",
        )}
      </p>
      {error && <p className="state-box state-error">{t(error)}</p>}
      <div className="btn-grid-2">
        <Button size="full" variant="danger" disabled={busy} onClick={() => void reset()}>
          {busy ? t("Erasing…") : t("Erase Everything")}
        </Button>
        <Button size="full" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>
          {t("Cancel")}
        </Button>
      </div>
    </div>
  );
}
