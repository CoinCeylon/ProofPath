import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import {
  PHASES,
  PHASE_RULES,
  PROTOCOL_VERSION,
  ROLES,
  type Role,
} from '@proofpath/protocol';
import { AckPage, isAckPath } from './AckPage.js';
import {
  fetchDemoActors,
  fetchHealth,
  fetchRoster,
  fetchTrips,
  type Actor,
  type RosterResponse,
  type ScopedTripSummary,
} from './api.js';
import { isInviteHash } from './collector/passApi.js';
import { CollectorPage } from './CollectorPage.js';
import { cachedActors, saveActors } from './device/actorCache.js';
import { KeyRegistrationNotice } from './device/KeyRegistrationNotice.js';
import { lockActiveSigner, useActiveSigner } from './device/session.js';
import { DriverPage } from './DriverPage.js';
import { EnrolPage } from './EnrolPage.js';
import { GatePage } from './GatePage.js';
import { GuardianPage } from './GuardianPage.js';
import { AlertsCard } from './incidents/AlertsCard.js';
import { IssuerPage } from './IssuerPage.js';
import { PhoneChecks } from './PhoneChecks.js';
import { RecordsPage } from './RecordsPage.js';
import { ReviewerPage } from './ReviewerPage.js';
import { OutboxBar } from './sync/OutboxBar.js';
import { WalkthroughPage } from './walkthrough/WalkthroughPage.js';

// The QR handover test page signs with the fixture TEST keys, so it is only
// built into development builds. In a production build this is null and the
// page and its keys are left out of the bundle entirely.
const HandoverTest = import.meta.env.DEV
  ? lazy(() => import('./HandoverTest.js').then((m) => ({ default: m.HandoverTest })))
  : null;

type RouteKey = Role | 'checks' | 'handover' | 'enrol' | 'issuer' | 'records' | 'walkthrough';

const ROLE_LABELS: Readonly<Record<Role, string>> = {
  guardian: 'Guardian',
  driver: 'Driver',
  gate_staff: 'Gate Staff',
  collector: 'Collector',
  reviewer: 'Reviewer',
};

const STORAGE_ACTOR_KEY = 'proofpath.actorId';

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function parseRoute(hash: string): RouteKey {
  // A collector invite link (#invite=...) opens the collector page.
  if (isInviteHash(hash)) return 'collector';
  const clean = hash.replace(/^#\/?/, '').trim();
  if (clean === 'checks') return 'checks';
  if (clean === 'handover') return 'handover';
  if (clean === 'enrol') return 'enrol';
  if (clean === 'issuer') return 'issuer';
  if (clean === 'records') return 'records';
  if (clean === 'walkthrough') return 'walkthrough';
  if ((ROLES as readonly string[]).includes(clean)) return clean as Role;
  return 'guardian';
}

type ApiHealthState =
  | { status: 'loading' }
  | { status: 'ok'; protocolVersion: number }
  | { status: 'error'; message: string };

type ActorsState =
  | { status: 'loading' }
  | { status: 'ready'; actors: Actor[] }
  | { status: 'error'; message: string };

type RosterState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'empty'; reason: string }
  | { status: 'ready'; trips: ScopedTripSummary[]; roster: RosterResponse }
  | { status: 'error'; message: string };

export function App() {
  const [online, setOnline] = useState<boolean>(() => navigator.onLine);
  const [route, setRoute] = useState<RouteKey>(() => parseRoute(window.location.hash));
  // An alert SMS link (/ack?alertId=...&token=...) opens only the confirm page.
  const [ackLink] = useState<boolean>(() => isAckPath());
  const [inviteHash, setInviteHash] = useState<string | null>(() =>
    isInviteHash(window.location.hash) ? window.location.hash : null,
  );
  const [health, setHealth] = useState<ApiHealthState>({ status: 'loading' });
  const [actorsState, setActorsState] = useState<ActorsState>({ status: 'loading' });
  const [actorId, setActorId] = useState<string | null>(() =>
    localStorage.getItem(STORAGE_ACTOR_KEY),
  );
  const [selectedTripId, setSelectedTripId] = useState<string | null>(null);
  const [rosterState, setRosterState] = useState<RosterState>({ status: 'idle' });
  const signer = useActiveSigner();

  const currentActor =
    actorsState.status === 'ready'
      ? actorsState.actors.find((a) => a.id === actorId) ?? null
      : null;

  // Track browser online / offline state
  useEffect(() => {
    const onOnline = () => setOnline(true);
    const onOffline = () => setOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  // Track hash route changes (#/guardian, #/driver, ..., #/checks)
  useEffect(() => {
    const onHash = () => {
      setRoute(parseRoute(window.location.hash));
      if (isInviteHash(window.location.hash)) setInviteHash(window.location.hash);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigate(next: RouteKey) {
    // Leaving the SMS confirm page (/ack) goes back to the app itself.
    if (isAckPath()) {
      window.location.assign(`/#/${next}`);
      return;
    }
    window.location.hash = `#/${next}`;
    setRoute(next);
  }

  function signIn(actor: Actor, stayOn?: RouteKey) {
    localStorage.setItem(STORAGE_ACTOR_KEY, actor.id);
    setActorId(actor.id);
    setSelectedTripId(null);
    navigate(stayOn ?? actor.role);
  }

  function signOut() {
    lockActiveSigner();
    localStorage.removeItem(STORAGE_ACTOR_KEY);
    setActorId(null);
    setSelectedTripId(null);
    setRosterState({ status: 'idle' });
  }

  // quiet: refresh in place (when the network comes back), so an open page is
  // not reset by a loading state in the middle of a handover.
  const loadBootstrap = useCallback(async (quiet = false) => {
    if (!quiet) {
      setHealth({ status: 'loading' });
      setActorsState({ status: 'loading' });
    }
    const [h, d] = await Promise.allSettled([fetchHealth(), fetchDemoActors()]);
    if (h.status === 'fulfilled') setHealth({ status: 'ok', protocolVersion: h.value.protocolVersion });
    else setHealth({ status: 'error', message: errorText(h.reason) });
    if (d.status === 'fulfilled') {
      saveActors(d.value.actors);
      setActorsState({ status: 'ready', actors: d.value.actors });
    } else {
      // Offline: the accounts this phone last saw, so the signed-in account,
      // its kept pairs and the outbox still open with no network.
      const saved = cachedActors();
      setActorsState(saved ? { status: 'ready', actors: saved } : { status: 'error', message: errorText(d.reason) });
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
    // Back online: read the coordinator again, so the header and the account list are live.
    const onOnline = () => void loadBootstrap(true);
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [loadBootstrap]);

  const loadRoleRoster = useCallback(async () => {
    if (!currentActor) {
      setRosterState({ status: 'idle' });
      return;
    }
    setRosterState({ status: 'loading' });
    try {
      const { trips } = await fetchTrips(currentActor);
      const activeTrip =
        (selectedTripId ? trips.find((t) => t.id === selectedTripId) : undefined) ?? trips[0];

      if (!activeTrip) {
        setRosterState({
          status: 'empty',
          reason:
            currentActor.role === 'collector'
              ? 'No active collector pass assigned to you yet.'
              : 'No trips are currently scheduled for this account.',
        });
        return;
      }

      const roster = await fetchRoster(currentActor, activeTrip.id);
      if (roster.riders.length === 0) {
        setRosterState({
          status: 'empty',
          reason: 'No riders are assigned in your scope for this trip.',
        });
        return;
      }

      setSelectedTripId(activeTrip.id);
      setRosterState({ status: 'ready', trips, roster });
    } catch (e: unknown) {
      setRosterState({
        status: 'error',
        message: e instanceof Error ? e.message : String(e),
      });
    }
  }, [currentActor, selectedTripId]);

  useEffect(() => {
    // Every role page now loads its own data.
    if (currentActor && currentActor.role === route && !['guardian', 'driver', 'gate_staff', 'collector', 'reviewer'].includes(route)) {
      void loadRoleRoster();
    }
  }, [route, currentActor, loadRoleRoster]);

  const mismatch = health.status === 'ok' && health.protocolVersion !== PROTOCOL_VERSION;

  return (
    <div className="app-shell">
      {!online && (
        <div className="banner banner-offline" role="status">
          You are offline. Live API requests will fail until connection returns.
        </div>
      )}

      <header className="top-bar">
        <div>
          <h1>ProofPath</h1>
          <p className="muted">Verifiable custody for school transport</p>
        </div>

        <div className="status-pill">
          {health.status === 'loading' && 'Connecting…'}
          {health.status === 'error' && `API offline (${health.message})`}
          {health.status === 'ok' && !mismatch && `Coordinator OK · v${health.protocolVersion}`}
          {mismatch && `Protocol mismatch (app v${PROTOCOL_VERSION})`}
        </div>
      </header>

      {/* Role navigation: 5 roles + Phone Checks */}
      <nav className="role-nav" aria-label="Role navigation">
        {ROLES.map((r) => (
          <button
            key={r}
            type="button"
            className={route === r ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate(r)}
          >
            {ROLE_LABELS[r]}
          </button>
        ))}
        <button
          type="button"
          className={route === 'enrol' ? 'nav-btn active' : 'nav-btn'}
          onClick={() => navigate('enrol')}
        >
          Device Setup
        </button>
        <button
          type="button"
          className={route === 'issuer' ? 'nav-btn active' : 'nav-btn'}
          onClick={() => navigate('issuer')}
        >
          Issuer Controls
        </button>
        <button
          type="button"
          className={route === 'records' ? 'nav-btn active' : 'nav-btn'}
          onClick={() => navigate('records')}
        >
          My Records
        </button>
        <button
          type="button"
          className={route === 'walkthrough' ? 'nav-btn active' : 'nav-btn'}
          onClick={() => navigate('walkthrough')}
        >
          Walkthrough
        </button>
        <button
          type="button"
          className={route === 'checks' ? 'nav-btn active' : 'nav-btn'}
          onClick={() => navigate('checks')}
        >
          Phone Checks
        </button>
        {HandoverTest && (
          <button
            type="button"
            className={route === 'handover' ? 'nav-btn active' : 'nav-btn'}
            onClick={() => navigate('handover')}
          >
            QR Handover Test (dev only)
          </button>
        )}
      </nav>

      {/* Signed-in account strip */}
      {currentActor && (
        <div className="session-bar">
          <span>
            Signed in as <strong>{currentActor.displayName}</strong> ({ROLE_LABELS[currentActor.role]}
            {currentActor.schoolId ? ` · ${currentActor.schoolId}` : ''})
          </span>
          <span className={`badge ${signer ? 'badge-pass' : 'badge-idle'}`}>
            {signer ? 'Key unlocked' : 'Key locked'}
          </span>
          {signer && (
            <button type="button" onClick={lockActiveSigner}>
              Lock
            </button>
          )}
          <button type="button" onClick={signOut}>
            Switch account
          </button>
        </div>
      )}

      {currentActor && signer && !ackLink && (
        <KeyRegistrationNotice
          key={`keycheck-${currentActor.id}`}
          actor={currentActor}
          publicKey={signer.publicKey}
          recheckToken={route}
          onOpenSetup={() => navigate('enrol')}
        />
      )}
      {currentActor && !ackLink && <AlertsCard key={currentActor.id} actor={currentActor} />}
      {currentActor && !ackLink && (
        <OutboxBar key={`outbox-${currentActor.id}`} actor={currentActor} onOpenRecords={() => navigate('records')} />
      )}

      <main>
        {ackLink ? (
          <AckPage />
        ) : route === 'checks' ? (
          <PhoneChecks />
        ) : route === 'handover' ? (
          HandoverTest ? (
            <Suspense fallback={<section className="card">Loading test page…</section>}>
              <HandoverTest />
            </Suspense>
          ) : (
            <section className="card">The QR handover test page is only available in development builds.</section>
          )
        ) : route === 'collector' ? (
          <CollectorPage inviteHash={inviteHash} />
        ) : route === 'records' ? (
          <RecordsPage actor={currentActor} />
        ) : route === 'walkthrough' ? (
          <WalkthroughPage key={currentActor?.id ?? 'none'} actor={currentActor} />
        ) : route === 'issuer' ? (
          <>
            {!currentActor && (
              <SignInCard
                state={actorsState}
                onSignIn={(a) => signIn(a, 'issuer')}
                onRetry={() => void loadBootstrap()}
              />
            )}
            <IssuerPage actor={currentActor} />
          </>
        ) : route === 'enrol' ? (
          <>
            {!currentActor && (
              <SignInCard
                state={actorsState}
                onSignIn={(a) => signIn(a, 'enrol')}
                onRetry={() => void loadBootstrap()}
              />
            )}
            <EnrolPage actor={currentActor} onOpenIssuer={() => navigate('issuer')} />
          </>
        ) : !currentActor ? (
          <SignInCard state={actorsState} onSignIn={signIn} onRetry={() => void loadBootstrap()} />
        ) : currentActor.role !== route ? (
          <section className="card">
            <h2>{ROLE_LABELS[route]} View</h2>
            <p className="muted">
              You are currently signed in as <strong>{currentActor.displayName}</strong> (
              {ROLE_LABELS[currentActor.role]}). Pick a {ROLE_LABELS[route]} account to view this
              route&apos;s scoped roster:
            </p>
            <div className="actor-grid">
              {actorsState.status === 'ready' &&
                actorsState.actors
                  .filter((a) => a.role === route)
                  .map((a) => (
                    <button key={a.id} type="button" className="actor-btn" onClick={() => signIn(a)}>
                      <strong>{a.displayName}</strong>
                      <span className="muted">{a.id}</span>
                    </button>
                  ))}
            </div>
          </section>
        ) : route === 'guardian' ? (
          <GuardianPage key={currentActor.id} actor={currentActor} onOpenSetup={() => navigate('enrol')} />
        ) : route === 'driver' ? (
          <DriverPage key={currentActor.id} actor={currentActor} onOpenSetup={() => navigate('enrol')} />
        ) : route === 'gate_staff' ? (
          <GatePage key={currentActor.id} actor={currentActor} onOpenSetup={() => navigate('enrol')} />
        ) : route === 'reviewer' ? (
          <ReviewerPage key={currentActor.id} actor={currentActor} />
        ) : (
          <RoleRosterView
            role={route}
            state={rosterState}
            onSelectTrip={setSelectedTripId}
            onRetry={() => void loadRoleRoster()}
          />
        )}

        <section className="card compact">
          <h3>Standard Custody Path</h3>
          <ol className="phase-list">
            {PHASES.map((p) => (
              <li key={p}>
                <strong>{p}</strong> {PHASE_RULES[p].name} ({PHASE_RULES[p].giver.join('/')} →{' '}
                {PHASE_RULES[p].receiver.join('/')})
              </li>
            ))}
          </ol>
        </section>
      </main>
    </div>
  );
}

interface SignInCardProps {
  state: ActorsState;
  onSignIn: (actor: Actor) => void;
  onRetry: () => void;
}

function SignInCard({ state, onSignIn, onRetry }: SignInCardProps) {
  return (
    <section className="card">
      <h2>Sign In (Demo Accounts)</h2>
      <p className="muted">Choose a role account to inspect its scoped trip and roster.</p>

      {state.status === 'loading' && <p className="state-box">Loading demo accounts…</p>}

      {state.status === 'error' && (
        <div className="state-box state-error">
          <p>Could not load accounts: {state.message}</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}

      {state.status === 'ready' && state.actors.length === 0 && (
        <p className="state-box">No demo accounts returned by the coordinator.</p>
      )}

      {state.status === 'ready' && state.actors.length > 0 && (
        <div className="actor-grid">
          {state.actors.map((actor) => (
            <button
              key={actor.id}
              type="button"
              className="actor-btn"
              onClick={() => onSignIn(actor)}
            >
              <strong>{actor.displayName}</strong>
              <span className="muted">
                {ROLE_LABELS[actor.role]}
                {actor.schoolId ? ` · ${actor.schoolId}` : ''}
                {actor.vanId ? ` · ${actor.vanId}` : ''}
              </span>
            </button>
          ))}
        </div>
      )}
    </section>
  );
}

interface RoleRosterViewProps {
  role: Role;
  state: RosterState;
  onSelectTrip: (tripId: string) => void;
  onRetry: () => void;
}

function RoleRosterView({ role, state, onSelectTrip, onRetry }: RoleRosterViewProps) {
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <section className="card">
        <h2>{ROLE_LABELS[role]} Roster</h2>
        <p className="state-box">Loading trip and roster…</p>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section className="card">
        <h2>{ROLE_LABELS[role]} Roster</h2>
        <div className="state-box state-error">
          <p>Failed to load roster: {state.message}</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      </section>
    );
  }

  if (state.status === 'empty') {
    return (
      <section className="card">
        <h2>{ROLE_LABELS[role]} Roster</h2>
        <div className="state-box">
          <p>{state.reason}</p>
          <button type="button" onClick={onRetry}>
            Refresh
          </button>
        </div>
      </section>
    );
  }

  const { trips, roster } = state;
  const schoolNames = new Map(roster.schools.map((s) => [s.id, s.name]));

  return (
    <section className="card">
      {/* Trip Header */}
      <div className="trip-header">
        <div>
          <h2>{roster.trip.vanLabel}</h2>
          <p className="muted">
            Trip <code>{roster.trip.id}</code> · {roster.trip.date} · Status:{' '}
            <strong>{roster.trip.status}</strong>
          </p>
          <p className="muted">
            Schools: {roster.schools.map((s) => s.name).join(', ') || 'None in scope'}
          </p>
        </div>
        <div className="trip-actions">
          {trips.length > 1 && (
            <select
              aria-label="Select trip"
              value={roster.trip.id}
              onChange={(e) => onSelectTrip(e.target.value)}
            >
              {trips.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.vanLabel} ({t.date})
                </option>
              ))}
            </select>
          )}
          <button type="button" onClick={onRetry}>
            Refresh
          </button>
        </div>
      </div>

      {/* Roster Rows */}
      <h3>Riders in your scope ({roster.riders.length})</h3>
      <ul className="roster-list">
        {roster.riders.map((rider) => (
          <li key={rider.id} className="roster-row">
            <div>
              <strong>{rider.displayName}</strong>{' '}
              <span className="muted">({rider.grade})</span>
              <div className="muted">
                {schoolNames.get(rider.schoolId) ?? rider.schoolId} · Plan v{rider.planVersion} ·
                Stages: {rider.expectedStages.join(' → ')}
              </div>
            </div>
            <span className={`holder-pill holder-${rider.currentHolder}`}>
              Holder: {rider.currentHolder}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}