import type { EventKind } from '@proofpath/protocol';
import type { ChildPlan } from './coordinator.js';

// Which handover comes next for a child depends on the last custody STEP,
// not just the last event recorded:
//   - a driver transfer only changes WHICH driver holds the child, so the
//     step before it (H1 in the morning, H3 in the afternoon) still decides
//     what comes next: H2 or H4 / self-release, by the new driver;
//   - a direct drop-off stands in for H1 and H2: the child is at school,
//     ready for afternoon boarding (H3) or a gate pickup.
// The protocol's parent rules say the same (EVENT_RULES: H2 after H1 or a
// transfer, H3 after H2 or a direct drop-off, H4 and self-release after H3
// or a transfer).

/**
 * The last custody step for a child, looking through driver transfers to the
 * handover before them (from the child's confirmed timeline, oldest first).
 */
export function stageEvent(c: ChildPlan): EventKind | null {
  if (c.lastEventKind !== 'driver_transfer') return c.lastEventKind;
  const before = [...c.witnessAccounts]
    .filter((w) => w.event !== 'driver_transfer')
    .sort((a, b) => a.capturedAt.localeCompare(b.capturedAt))
    .at(-1);
  return before?.event ?? null;
}

/** On the van after morning boarding (H1, or a transfer after it). */
export function afterMorningBoarding(c: ChildPlan): boolean {
  return c.currentHolder === 'driver' && stageEvent(c) === 'H1';
}

/** At school after arriving by van (H2) or being dropped off by the guardian. */
export function atSchoolForAfternoon(c: ChildPlan): boolean {
  const step = c.lastEventKind;
  return c.currentHolder === 'school' && (step === 'H2' || step === 'direct_dropoff');
}

/** On the van after afternoon boarding (H3, or a transfer after it). */
export function afterAfternoonBoarding(c: ChildPlan): boolean {
  return c.currentHolder === 'driver' && stageEvent(c) === 'H3';
}

/** This driver account holds the child now (after a transfer, only the new driver does). */
export function heldBy(c: ChildPlan, driverActorId: string): boolean {
  return c.currentHolder === 'driver' && (c.lastHolderActorId === null || c.lastHolderActorId === driverActorId);
}