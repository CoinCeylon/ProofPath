import { useEffect, useRef } from 'react';

// Keeps the page's trip data from refreshing while a handover on this panel is
// still open (an offer waiting for the other phone, or a return that the other
// phone has not scanned yet). Refreshing would remove the panel, and with it
// the code the other phone still needs. The hold ends when `on` turns false or
// the panel goes away; any refresh that arrived meanwhile is shown then.

export function useHold(onHold: ((on: boolean) => void) | undefined, on: boolean): void {
  const latest = useRef(onHold);
  useEffect(() => {
    latest.current = onHold;
  });
  useEffect(() => {
    if (!on) return;
    latest.current?.(true);
    return () => latest.current?.(false);
  }, [on]);
}