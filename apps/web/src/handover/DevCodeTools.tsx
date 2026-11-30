import { useState } from 'react';

// DEVELOPMENT BUILDS ONLY: copy a handover code as text, or paste one instead
// of scanning it. This lets two browser windows on one computer (for example
// Chrome and Edge) test a handover without cameras. Real (production) builds
// leave this out, so a real handover still needs both phones in one place.

export const DEV_CODE_TOOLS = import.meta.env.DEV;

export function DevCopyCode({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  if (!DEV_CODE_TOOLS) return null;
  return (
    <p className="muted">
      <button
        type="button"
        onClick={() =>
          void navigator.clipboard
            .writeText(text)
            .then(() => setCopied(true))
            .catch(() => setCopied(false))
        }
      >
        Copy code (dev only)
      </button>{' '}
      {copied && 'Copied. Paste it into the other window.'}
    </p>
  );
}

export function DevPasteCode({ onCode }: { onCode: (text: string) => boolean }) {
  const [value, setValue] = useState('');
  if (!DEV_CODE_TOOLS) return null;
  return (
    <div className="trip-actions">
      <input
        type="text"
        aria-label="Paste a handover code (dev only)"
        placeholder="Paste code (dev only)"
        spellCheck={false}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <button
        type="button"
        disabled={value.trim().length === 0}
        onClick={() => {
          if (onCode(value.trim())) setValue('');
        }}
      >
        Use pasted code
      </button>
    </div>
  );
}