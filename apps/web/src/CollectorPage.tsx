import { useCallback, useEffect, useState } from 'react';
import { AcceptInvitePanel } from './collector/AcceptInvitePanel.js';
import { listCollectorEntries, type CollectorEntry } from './collector/collectorWallet.js';
import { CollectorPassCard } from './collector/CollectorPassCard.js';
import { CollectorPickupPanel } from './collector/CollectorPickupPanel.js';
import { readInviteHash, type InviteLink } from './collector/passApi.js';

// The collector's page: everything a named collector does on their own
// phone, with no account sign-in (the pass key is their identity).
//   1. Open the guardian's invite link: this page reads it and offers Accept.
//   2. Each accepted pass shows its status (waiting, pending, ready, stale,
//      used) and asks for the PIN to send the pass secret once.
//   3. When a pass is ready, the pickup screen signs the pickup offer.
// After an invite is accepted, its details are dropped from the address bar.

export function CollectorPage({ inviteHash }: { inviteHash: string | null }) {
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
      <h2>Collector</h2>
      <p className="muted">
        One-time pickup passes on this phone. Each pass is locked under the PIN you chose when you accepted it.
      </p>

      {linkError && <p className="state-box state-error">{linkError}</p>}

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
          <p className="state-box">No passes on this phone yet. Open the invite link the guardian sent you.</p>
        )}
      </div>
    </section>
  );
}