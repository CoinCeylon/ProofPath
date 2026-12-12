import { useText } from '../ui/language.js';
import type { Hex } from '@proofpath/protocol';
import { useAppMode } from '../ui/mode.js';

// The headcount list: one tick box per child in the batch. A child this phone
// cannot hand over (no parent receipt held) is shown but cannot be ticked.

export interface TickRider {
  ref: Hex;
  name: string;
  note?: string;
  disabled?: boolean;
}

export function RiderTicks({
  title,
  riders,
  ticked,
  onChange,
}: {
  title: string;
  riders: TickRider[];
  ticked: Set<Hex>;
  onChange: (next: Set<Hex>) => void;
}) {
  const t = useText();
  const { isDev } = useAppMode();
  return (
    <fieldset className="rider-checklist">
      <legend>
        {title} ({ticked.size} {t("of")} {riders.length})
      </legend>
      {riders.map((r) => (
        <label key={r.ref}>
          <input
            type="checkbox"
            disabled={r.disabled === true}
            checked={ticked.has(r.ref)}
            onChange={(e) => {
              const next = new Set(ticked);
              if (e.target.checked) next.add(r.ref);
              else next.delete(r.ref);
              onChange(next);
            }}
          />{' '}
          {r.name}
          {isDev && r.note && <span className="muted"> · {r.note}</span>}
        </label>
      ))}
    </fieldset>
  );
}