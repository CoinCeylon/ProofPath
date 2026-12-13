import { useEffect, useState } from 'react';
import { fetchServerResetStatus, resetServer } from '../api.js';
import { useText } from '../ui/language.js';
import { Button } from '../ui/primitives.js';
import { resetThisPhone } from './resetPhone.js';

// Developer footer: put the coordinator back to the trip's seed (every handover,
// case and linked phone), then erase this phone too and reload at the start.
// Shown only when the coordinator has RESET_CODE set, and it needs that code.
export function ResetServerButton() {
  const t = useText();
  const [enabled, setEnabled] = useState(false);
  const [asking, setAsking] = useState(false);
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    fetchServerResetStatus()
      .then((s) => live && setEnabled(s.enabled))
      .catch(() => live && setEnabled(false));
    return () => {
      live = false;
    };
  }, []);

  if (!enabled) return null;

  async function reset() {
    setBusy(true);
    setError(null);
    try {
      await resetServer(code);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      setBusy(false);
      return;
    }
    try {
      await resetThisPhone();
    } catch {
      // The server is reset either way; this phone can use Reset This Phone after.
    }
    window.location.replace('/');
  }

  if (!asking) {
    return (
      <Button size="full" variant="ghost" onClick={() => setAsking(true)}>
        {t("Reset Server")}
      </Button>
    );
  }

  return (
    <div className="check-list">
      <p className="state-box state-error">
        {t(
          "This clears every handover, case, alert and linked phone on the server for everyone, and resets this phone too. Other phones then need Reset This Phone. You can't undo this.",
        )}
      </p>
      <label className="field">
        <span>{t("Reset Code")}</span>
        <input type="password" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} />
      </label>
      {error && <p className="state-box state-error">{t(error)}</p>}
      <div className="btn-grid-2">
        <Button size="full" variant="danger" disabled={busy || code.length === 0} onClick={() => void reset()}>
          {busy ? t("Erasing…") : t("Reset Server")}
        </Button>
        <Button
          size="full"
          variant="ghost"
          disabled={busy}
          onClick={() => {
            setAsking(false);
            setCode('');
            setError(null);
          }}
        >
          {t("Cancel")}
        </Button>
      </div>
    </div>
  );
}
