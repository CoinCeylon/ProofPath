import { useCallback, useEffect, useState } from 'react';
import { fetchTrips, type Actor } from '../api.js';
import { fetchPlans, type PlansResponse } from './coordinator.js';

// Loads the signed-in account's current trip and every child plan in its
// scope (a guardian sees only their own children, the driver the whole van).

export type TripPlansState =
  | { status: 'loading' }
  | { status: 'empty'; reason: string }
  | { status: 'ready'; data: PlansResponse }
  | { status: 'error'; message: string };

export function useTripPlans(actor: Actor): { state: TripPlansState; reload: () => Promise<void> } {
  const [state, setState] = useState<TripPlansState>({ status: 'loading' });

  const reload = useCallback(async () => {
    try {
      const { trips } = await fetchTrips(actor);
      const trip = trips.find((t) => t.status === 'open') ?? trips[0];
      if (!trip) {
        setState({ status: 'empty', reason: 'No trips are scheduled for this account.' });
        return;
      }
      setState({ status: 'ready', data: await fetchPlans(actor, trip.id) });
    } catch (e) {
      setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
    }
  }, [actor]);

  useEffect(() => {
    setState({ status: 'loading' });
    void reload();
  }, [reload]);

  return { state, reload };
}