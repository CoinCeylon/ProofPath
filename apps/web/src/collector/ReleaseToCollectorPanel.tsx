import { useText } from '../ui/language.js';
import { collectorFingerprint, type StopOffer } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import type { DeviceSigner } from '../device/deviceKey.js';
import type { ChildPlan, CommitResult } from '../handover/coordinator.js';
import { ScanOfferPanel, type Prepared } from '../handover/ScanOfferPanel.js';
import { checkPassLive, explainPassError, listTripPasses } from './passApi.js';
import { redeemPickup } from './pickupCommit.js';

// The releasing adult's side of a collector pickup (pickup page): gate staff
// at the school gate (gate pickup), or the driver at the home stop (H4).
// The giver scans the collector's signed offer. Before anything is signed,
// this phone finds the pass bound to that collector's key and pickup place
// and checks it LIVE with the coordinator. Only a pass that is ready right
// now, for exactly these children, lets the giver sign the return; the pair
// is then sent as the pass redemption, which spends the pass once.

export function ReleaseToCollectorPanel({
  actor,
  signer,
  tripId,
  event,
  kids,
  onCommitted,
  onHold,
}: {
  actor: Actor;
  signer: DeviceSigner;
  tripId: string;
  event: 'gate_pickup' | 'H4';
  /** The children this phone may release to a collector here. */
  kids: ChildPlan[];
  onCommitted: (result: CommitResult) => void;
  onHold?: (on: boolean) => void;
}) {
  const t = useText();
  async function prepare(offer: StopOffer): Promise<Prepared> {
    if (offer.receiverRole !== 'collector') throw new Error(t("That is not a collector's pickup code."));
    const passes = await listTripPasses(actor, tripId);
    const pass = passes.find((p) => p.collectorKeyHex === offer.receiverKey && p.stopId === offer.stopId);
    if (!pass) throw new Error(t('This person has no approved pass for here. Do not hand over. Call the parent.'));

    const refsOnPass = pass.riderIds
      .map((id) => kids.find((k) => k.riderId === id)?.saltedRef)
      .filter((r): r is string => r !== undefined)
      .sort();
    const refsInOffer = offer.children.map((c) => c.childRef).sort();
    if (refsOnPass.length !== pass.riderIds.length || refsOnPass.join() !== refsInOffer.join()) {
      throw new Error(t('The children do not match the pass. Do not hand over.'));
    }

    const live = await checkPassLive(actor, pass.passId);
    if (live.tagUsed || live.pass.status === 'used') throw new Error(t('This pass was already used. Do not hand over.'));
    if (live.pass.status !== 'ready' || !live.pass.tagHex) {
      throw new Error(t('This pass is not ready. Do not hand over. Call the parent.'));
    }
    const tag = live.pass.tagHex;
    return {
      commit: (a, evidence) => redeemPickup(a, pass.passId, tag, evidence),
      // Worked out here from the key that signed the offer, not taken from the coordinator.
      note: t`Pass OK · ${pass.collectorName} · match code ${collectorFingerprint(offer.receiverKey, pass.passCommitmentHex)}`,
    };
  }

  return (
    <ScanOfferPanel
      actor={actor}
      signer={signer}
      title={event === 'gate_pickup' ? t("Gate Pickup: Scan the Collector's Code") : t("H4 · Home Stop: Scan the Collector's Code")}
      expect={{ event, tripId, giverRole: event === 'gate_pickup' ? 'gate_staff' : 'driver' }}
      childName={(ref) => kids.find((k) => k.saltedRef === ref)?.displayName ?? null}
      onCommitted={onCommitted}
      {...(onHold ? { onHold } : {})}
      prepare={prepare}
      explainError={explainPassError}
    />
  );
}