import { useCallback, useEffect, useRef, useState } from 'react';
import { fetchTrips, type Actor } from '../api.js';
import { fetchPlans, type PlansResponse } from './coordinator.js';

// Loads the signed-in account's current trip and every child plan in its
// scope (a guardian sees only their own children, the driver the whole van).
//
// While any handover panel holds the page (see useHold.ts), a refresh is
// still fetched but not shown, so the open panel and its code stay on screen.
// The newest result is shown as soon as the last hold ends.

export type TripPlansState =
  | { status: 'loading' }
  | { status: 'empty'; reason: string }
  | { status: 'ready'; data: PlansResponse }
  | { status: 'error'; message: string };

export function useTripPlans(actor: Actor): {
  state: TripPlansState;
  reload: () => Promise<void>;
  /** Holds (on = true) or releases (on = false) the page for one panel, named by key. */
  hold: (key: string, on: boolean) => void;
  /** True while at least one handover is still open on this page. */
  held: boolean;
} {
  const [state, setState] = useState<TripPlansState>({ status: 'loading' });
  const [held, setHeld] = useState(false);
  const holds = useRef(new Set<string>());
  const waiting = useRef<TripPlansState | null>(null);

  const show = useCallback((next: TripPlansState) => {
    if (holds.current.size > 0) waiting.current = next;
    else setState(next);
  }, []);

  const reload = useCallback(async () => {
    try {
      const { trips } = await fetchTrips(actor);
      const trip = trips.find((t) => t.status === 'open') ?? trips[0];
      if (!trip) {
        show({ status: 'empty', reason: 'No trips are scheduled for this account.' });
        return;
      }
      show({ status: 'ready', data: await fetchPlans(actor, trip.id) });
    } catch (e) {
      show({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [actor, show]);

  const hold = useCallback((key: string, on: boolean) => {
    if (on) holds.current.add(key);
    else holds.current.delete(key);
    setHeld(holds.current.size > 0);
    if (holds.current.size === 0 && waiting.current) {
      const next = waiting.current;
      waiting.current = null;
      setState(next);
    }
  }, []);

  // Only another account starts the page over. The same account read again (on
  // reconnect) just refreshes, so an open handover keeps its hold and its code.
  const shownFor = useRef(actor.id);
  useEffect(() => {
    if (shownFor.current !== actor.id) {
      shownFor.current = actor.id;
      holds.current.clear();
      waiting.current = null;
      setHeld(false);
      setState({ status: 'loading' });
    }
    void reload();
  }, [actor.id, reload]);

  return { state, reload, hold, held };
}