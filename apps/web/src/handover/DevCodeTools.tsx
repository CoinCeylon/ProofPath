import { useText } from '../ui/language.js';
import { useState } from 'react';
import { useAppMode } from '../ui/mode.js';
import { Button } from '../ui/primitives.js';

// DEVELOPMENT BUILDS + DEVELOPER MODE ONLY: copy or paste a handover code as text
// instead of scanning with cameras. Never shown in End User mode or production builds.

export const DEV_CODE_TOOLS = import.meta.env.DEV;

export function DevCopyCode({ text }: { text: string }) {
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
            .writeText(text)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        {copied ? t('Code Copied') : t('Copy Code')}
      </Button>
    </div>
  );
}

export function DevPasteCode({ onCode }: { onCode: (text: string) => boolean }) {
  const t = useText();
  const { isDev } = useAppMode();
  const [value, setValue] = useState('');
  if (!DEV_CODE_TOOLS || !isDev) return null;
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
        onClick={() => {
          if (onCode(value.trim())) setValue('');
        }}
      >
        {t("Paste Code")}
      </Button>
    </div>
  );
}
