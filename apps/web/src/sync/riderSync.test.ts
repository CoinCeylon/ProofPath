import { describe, expect, it } from 'vitest';
import type { ChildPlan, WitnessAccount } from '../handover/coordinator.js';
import type { WitnessRecord } from '../witness/witnessStore.js';
import { riderSyncStates } from './riderSync.js';

const REFUSED_AT = Date.parse('2026-12-12T07:00:00Z');

// The driver's pickup, refused because its key was revoked.
const refused = {
  id: 'pair-1',
  kind: 'stop',
  event: 'H1',
  tripId: 'trip-1',
  myRole: 'receiver',
  actorId: 'driver-1',
  savedAt: REFUSED_AT,
  status: 'not_sent',
  sync: 'disputed',
  evidence: {
    offer: { receiverKey: 'old-key', children: [{ childRef: 'child-ref' }] },
    ret: { giverKey: 'guardian-key', capturedAt: REFUSED_AT },
  },
} as unknown as WitnessRecord;

function stateAfter(recorded: Partial<WitnessAccount>): string | undefined {
  const plan = {
    riderId: 'child-1',
    saltedRef: 'child-ref',
    openCases: [],
    lastReceiptHash: 'receipt',
    witnessAccounts: [
      {
        event: 'H1',
        giverKey: 'guardian-key',
        giverActorId: 'guardian-1',
        receiverKey: 'old-key',
        receiverActorId: 'driver-1',
        capturedAt: new Date(REFUSED_AT + 60_000).toISOString(),
        ...recorded,
      },
    ],
  } as unknown as ChildPlan;
  return riderSyncStates([plan], [refused]).get('child-1')?.state;
}

describe('a refused pair', () => {
  it('clears once the same account redoes it, with the same key or a new one', () => {
    expect(stateAfter({})).toBe('committed');
    expect(stateAfter({ receiverKey: 'new-key' })).toBe('committed');
  });

  it('stays disputed when another account recorded the handover', () => {
    expect(stateAfter({ receiverKey: 'other-key', receiverActorId: 'driver-2' })).toBe('disputed');
  });

  it('stays disputed when the recorded handover is older or a different one', () => {
    expect(stateAfter({ capturedAt: new Date(REFUSED_AT - 60_000).toISOString() })).toBe('disputed');
    expect(stateAfter({ event: 'H4' })).toBe('disputed');
  });
});
