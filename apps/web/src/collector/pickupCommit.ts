import { verifyStopEvidence, type StopEvidence } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { CommitResult } from '../handover/coordinator.js';
import { keepWitness, markWitness } from '../witness/witnessStore.js';
import { explainPassError, redeemPass } from './passApi.js';

// Sends a collector pickup (gate pickup or H4 to a collector) as a pass
// redemption, which checks the pass live and spends it once. Like every other
// handover, the phone first keeps its own copy of the signed pair (My Records)
// and then records the coordinator's answer on it. The pass and its one-time
// tag are kept with the pair, so the outbox can send it again as a
// redemption if this send does not get through. Sending the same pair again
// returns the same receipt, so both phones may send it.

export async function redeemPickup(actor: Actor, passId: string, tagHex: string, evidence: StopEvidence): Promise<CommitResult> {
  const id = verifyStopEvidence(evidence).receipt;
  if (id) {
    await keepWitness({
      id,
      kind: 'stop',
      event: evidence.offer.event,
      tripId: evidence.offer.tripId,
      myRole: actor.role === evidence.offer.receiverRole ? 'receiver' : 'giver',
      actorId: actor.id,
      evidence,
      redeem: { passId, tagHex },
    }).catch(() => undefined);
  }
  try {
    const res = await redeemPass(actor, passId, tagHex, evidence);
    // The redemption reply has no commit time, so none is recorded (never the phone's clock).
    if (id) await markWitness(id, { committedAt: null }).catch(() => undefined);
    return {
      receiptHash: res.receiptHash,
      event: evidence.offer.event,
      committedAt: '',
      idempotentReplay: res.idempotentReplay,
      updatedRiders: res.updatedRiders.map((u) => ({
        riderId: u.riderId,
        currentHolder: u.currentHolder as CommitResult['updatedRiders'][number]['currentHolder'],
        lastReceiptHash: u.lastReceiptHash,
      })),
    };
  } catch (e) {
    if (id) await markWitness(id, { error: explainPassError(e) }).catch(() => undefined);
    throw e;
  }
}