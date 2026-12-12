import { useText } from './ui/language.js';
import { useCallback, useEffect, useState } from 'react';
import { AcceptInvitePanel } from './collector/AcceptInvitePanel.js';
import { listCollectorEntries, type CollectorEntry } from './collector/collectorWallet.js';
import { CollectorPassCard } from './collector/CollectorPassCard.js';
import { CollectorPickupPanel } from './collector/CollectorPickupPanel.js';
import { readInviteHash, type InviteLink } from './collector/passApi.js';
import { AppIcon } from './ui/icons.js';
import { DetailHelp, StatusBadge } from './ui/primitives.js';

export function CollectorPage({ inviteHash }: { inviteHash: string | null }) {
  const t = useText();
  const [entries, setEntries] = useState<CollectorEntry[]>(() => listCollectorEntries());
  const [link, setLink] = useState<InviteLink | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    if (!inviteHash) return;
    try {
      setLink(readInviteHash(inviteHash));
      setLinkError(null);
    } catch (e) {
      setLinkError(e instanceof Error ? e.message : 'This invite link could not be read.');
    }
  }, [inviteHash]);

  const refresh = useCallback(() => setEntries(listCollectorEntries()), []);

  function accepted() {
    refresh();
    window.history.replaceState(null, '', '#/collector');
  }

  const linkIsNew = link !== null && !entries.some((e) => e.token === link.token);

  return (
    <section className="card">
      <div className="trip-header">
        <div className="session-id">
          <AppIcon name="collector" size={26} />
          <div className="trip-title-block">
            <div className="inline-heading">
              <h2>{t("Pickup Passes")}</h2>
              <DetailHelp label={t("About Pickup Passes")}>{t("A parent can send you a one-time pass to collect their child. Your PIN keeps it safe.")}</DetailHelp>
            </div>
          </div>
        </div>
        <StatusBadge tone="idle">{entries.length} Pass{entries.length === 1 ? '' : 'es'}</StatusBadge>
      </div>

      {linkError && <p className="state-box state-error">{t(linkError)}</p>}

      <div className="check-list">
        {linkIsNew && <AcceptInvitePanel key={link.token} link={link} onAccepted={accepted} />}

        {entries.map((e) =>
          e.passId === undefined ? (
            <AcceptInvitePanel key={e.token} link={e.link} onAccepted={accepted} />
          ) : (
            <div key={e.token} className="check-list">
              <CollectorPassCard entry={e} onChange={refresh} />
              {e.lastStatus === 'ready' && <CollectorPickupPanel entry={e} onUsed={refresh} />}
            </div>
          ),
        )}

        {entries.length === 0 && !linkIsNew && (
          <p className="state-box">{t("No pickup passes yet. Open the invite link a parent sent you.")}</p>
        )}
      </div>
    </section>
  );
}
