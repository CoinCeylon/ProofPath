import { useState } from 'react';
import type { Hex } from '@proofpath/protocol';
import type { Actor } from '../api.js';
import { RiderTicks } from '../gate/RiderTicks.js';
import type { ChildPlan } from '../handover/coordinator.js';
import { homeStopId } from '../handover/stopSigning.js';
import { QrCode } from '../qr/QrCode.js';
import { createInvite, explainPassError, inviteLinkUrl, type PassLocation } from './passApi.js';

// The guardian names someone else to collect a child (pass delivery, step 1).
// The guardian picks the children, the pickup place and the collector's name;
// the coordinator makes a single-use invite, and this phone turns it into a
// link (as text and as a QR) for the collector's phone only. The link's
// details are in the part after "#", which browsers never send to a server.
//
// One pass covers children at one pickup place on one plan version. After the
// collector's phone accepts the link, the guardian compares the fingerprint
// on both phones and approves (see ApprovePassPanel).

export function InviteCollectorPanel({ actor, tripId, kids }: { actor: Actor; tripId: string; kids: ChildPlan[] }) {
  const [ticked, setTicked] = useState<Set<Hex>>(() => new Set());
  const [location, setLocation] = useState<PassLocation>('school_gate');
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [link, setLink] = useState<{ url: string; expiresAtMs: number; collectorName: string } | null>(null);
  const [copied, setCopied] = useState(false);

  const chosen = kids.filter((k) => ticked.has(k.saltedRef));
  const schools = new Set(chosen.map((k) => k.schoolId));
  const versions = new Set(chosen.map((k) => k.planVersion));
  const problem =
    chosen.length === 0
      ? 'Tick at least one child.'
      : location === 'school_gate' && schools.size > 1
        ? 'A school gate pickup must be for children at the same school.'
        : versions.size > 1
          ? 'These children are on different plan versions. Make a separate invite for each.'
          : name.trim().length === 0
            ? "Enter the collector's name."
            : null;

  async function create() {
    const first = chosen[0];
    if (problem || !first) return;
    setBusy(true);
    setError(null);
    setCopied(false);
    const stopId = location === 'school_gate' ? `gate:${first.schoolId}` : homeStopId(first.guardianIds[0] ?? actor.id);
    try {
      const invite = await createInvite(actor, {
        tripId,
        riderIds: chosen.map((k) => k.riderId),
        location,
        stopId,
        collectorName: name.trim(),
      });
      setLink({
        url: inviteLinkUrl({
          token: invite.token,
          tripId,
          collectorActorId: invite.collectorActorId,
          collectorName: name.trim(),
          location,
          stopId,
          childRefs: chosen.map((k) => k.saltedRef),
          planVersion: first.planVersion + 1,
        }),
        expiresAtMs: invite.expiresAtMs,
        collectorName: name.trim(),
      });
    } catch (e) {
      setError(explainPassError(e));
    } finally {
      setBusy(false);
    }
  }

  function startAgain() {
    setLink(null);
    setTicked(new Set());
    setName('');
    setError(null);
  }

  return (
    <div className="check-row">
      <div className="check-top">
        <strong>Invite a Collector</strong>
      </div>

      {!link && (
        <>
          <p className="muted">
            Name someone else to collect your child once. They get a one-time pass on their own phone, which you approve
            after checking them in person.
          </p>
          <RiderTicks
            title="Children They Will Collect"
            riders={kids.map((k) => ({ ref: k.saltedRef, name: k.displayName, note: `plan v${k.planVersion}` }))}
            ticked={ticked}
            onChange={setTicked}
          />
          <label className="field">
            <span>Pickup Place</span>
            <select value={location} onChange={(e) => setLocation(e.target.value as PassLocation)}>
              <option value="school_gate">At the school gate (instead of the afternoon van)</option>
              <option value="home_stop">At our home stop (instead of me)</option>
            </select>
          </label>
          <label className="field">
            <span>Collector&apos;s Name</span>
            <input value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
          </label>
          {problem && <p className="muted">{problem}</p>}
          <button type="button" onClick={() => void create()} disabled={busy || problem !== null}>
            {busy ? 'Creating…' : 'Create invite link'}
          </button>
        </>
      )}

      {link && (
        <>
          <p className="muted">
            Send this link to <strong>{link.collectorName}</strong> only, or let them scan the code with their phone. It
            works once and expires at {new Date(link.expiresAtMs).toLocaleTimeString()}.
          </p>
          <QrCode text={link.url} label="Collector Invite Link" />
          <p>
            <code style={{ wordBreak: 'break-all' }}>{link.url}</code>
          </p>
          <div className="trip-actions">
            <button
              type="button"
              onClick={() =>
                void navigator.clipboard
                  .writeText(link.url)
                  .then(() => setCopied(true))
                  .catch(() => setCopied(false))
              }
            >
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <button type="button" onClick={startAgain}>
              Done
            </button>
          </div>
          <p className="muted">
            When their phone has accepted it, approve the pass below after comparing the fingerprint on both phones.
          </p>
        </>
      )}

      {error && <p className="state-box state-error">{error}</p>}
    </div>
  );
}