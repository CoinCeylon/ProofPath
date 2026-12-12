import { useText } from '../ui/language.js';
import { useEffect, useRef, useState } from 'react';
import { useAppMode } from '../ui/mode.js';
import { Button } from '../ui/primitives.js';

// DEVELOPMENT BUILDS + DEVELOPER MODE ONLY: copy or paste a handover code as text
// instead of scanning with cameras. Never shown in End User mode or production builds.

export const DEV_CODE_TOOLS = import.meta.env.DEV;

// Joins several codes into one copied text. Handover codes never contain it.
const SEPARATOR = '|';

/** Give it both codes of a school gate batch to copy them in one go. */
export function DevCopyCode({ text }: { text: string | readonly string[] }) {
  const t = useText();
  const { isDev } = useAppMode();
  const [copied, setCopied] = useState(false);
  if (!DEV_CODE_TOOLS || !isDev) return null;
  return (
    <div className="trip-actions">
      <Button
        size="action"
        variant="dev"
        onClick={() =>
          void navigator.clipboard
            .writeText(typeof text === 'string' ? text : text.join(SEPARATOR))
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? t('Code Copied') : typeof text === 'string' ? t('Copy Code') : 'Copy Both Codes'}
      </Button>
    </div>
  );
}

export function DevPasteCode({ onCode }: { onCode: (text: string) => boolean }) {
  const t = useText();
  const { isDev } = useAppMode();
  const [value, setValue] = useState('');
  // The page may render again between two codes, so always call its newest handler.
  const latest = useRef(onCode);
  useEffect(() => {
    latest.current = onCode;
  });
  if (!DEV_CODE_TOOLS || !isDev) return null;

  async function paste() {
    for (const code of value.split(SEPARATOR).map((c) => c.trim()).filter(Boolean)) {
      if (latest.current(code)) setValue('');
      await new Promise((r) => setTimeout(r, 50));
    }
  }

  return (
    <div className="trip-actions paste-code">
      <input
        type="text"
        aria-label="Paste handover code (dev only)"
        placeholder="Paste handover code (dev)"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button
        size="action"
        variant="dev"
        disabled={value.trim().length === 0}
        onClick={() => void paste()}
      >
        {t("Paste Code")}
      </Button>
    </div>
  );
}
