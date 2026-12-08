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
const STORAGE_MODE_KEY = 'proofpath.mode';

type Mode = 'user' | 'dev';

// The build's version, from apps/web/package.json (vite.config.ts).
const APP_VERSION = __APP_VERSION__;

// The "who are you" tiles for families and staff, in the order a day runs.
const USER_ROLES: readonly { role: Role; label: string }[] = [
  { role: 'guardian', label: 'Guardian' },
  { role: 'driver', label: 'Driver' },
  { role: 'gate_staff', label: 'School Gate' },
  { role: 'collector', label: 'Collector' },
  { role: 'reviewer', label: 'Safeguarding' },
];

// Screens for testers and pilots, kept out of the everyday navigation.
const TOOL_ROUTES: readonly RouteKey[] = ['issuer', 'walkthrough', 'checks', 'handover'];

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
  // Families and staff, or developers. An account signed in before modes existed counts as a user.
  const [mode, setMode] = useState<Mode | null>(() => {
    const saved = localStorage.getItem(STORAGE_MODE_KEY);
    if (saved === 'user' || saved === 'dev') return saved;
    return localStorage.getItem(STORAGE_ACTOR_KEY) ? 'user' : null;
  });
  // The role picked on the "who are you" screen, before its account is chosen.
  const [pickedRole, setPickedRole] = useState<Role | null>(null);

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

  function navButton(key: RouteKey, label: string) {
    return (
      <button
        key={key}
        type="button"
        className={route === key ? 'nav-btn active' : 'nav-btn'}
        aria-current={route === key ? 'page' : undefined}
        onClick={() => navigate(key)}
      >
        {label}
      </button>
    );
  }

  // A tool page reached by link opens developer mode with it.
  const devMode = mode === 'dev' || TOOL_ROUTES.includes(route);

  function chooseMode(next: Mode | null) {
    if (next) localStorage.setItem(STORAGE_MODE_KEY, next);
    else localStorage.removeItem(STORAGE_MODE_KEY);
    setMode(next);
    setPickedRole(null);
    if (next !== 'dev' && TOOL_ROUTES.includes(route)) navigate(currentActor?.role ?? 'guardian');
  }

  function leaveMode() {
    signOut();
    chooseMode(null);
    setInviteHash(null);
    navigate('guardian');
  }

  function pickRole(role: Role, stayOn?: RouteKey) {
    if (role === 'collector' && !stayOn) {
      navigate('collector');
      return;
    }
    const accounts = actorsState.status === 'ready' ? actorsState.actors.filter((a) => a.role === role) : [];
    // One account for the role: straight to its screen.
    const [only] = accounts;
    if (only && accounts.length === 1) signIn(only, stayOn);
    else setPickedRole(role);
  }

  // Who is signing in, when nobody is: the start screen, then a role, then its account.
  function signInFlow(stayOn?: RouteKey) {
    if (devMode) {
      return (
        <SignInCard
          state={actorsState}
          onSignIn={(a) => signIn(a, stayOn)}
          onRetry={() => void loadBootstrap()}
        />
      );
    }
    if (mode !== 'user') return <ModePicker onPick={chooseMode} />;
    if (pickedRole) {
      return (
        <AccountPicker
          role={pickedRole}
          state={actorsState}
          onSignIn={(a) => signIn(a, stayOn)}
          onBack={() => setPickedRole(null)}
          onRetry={() => void loadBootstrap()}
        />
      );
    }
    return <RolePicker onPick={(role) => pickRole(role, stayOn)} onBack={() => chooseMode(null)} />;
  }

  function signIn(actor: Actor, stayOn?: RouteKey) {
    localStorage.setItem(STORAGE_ACTOR_KEY, actor.id);
    setActorId(actor.id);
    setSelectedTripId(null);
    setPickedRole(null);
    navigate(stayOn ?? actor.role);
  }

  function signOut() {
    lockActiveSigner();
    localStorage.removeItem(STORAGE_ACTOR_KEY);
    setActorId(null);
    setSelectedTripId(null);
    setPickedRole(null);
    setRosterState({ status: 'idle' });
  }

  const loadBootstrap = useCallback(async () => {
    setHealth({ status: 'loading' });
    setActorsState({ status: 'loading' });
    try {
      const [h, d] = await Promise.all([fetchHealth(), fetchDemoActors()]);
      setHealth({ status: 'ok', protocolVersion: h.protocolVersion });
      setActorsState({ status: 'ready', actors: d.actors });
    } catch (e: unknown) {
      const msg = e instanceof Error ? e.message : String(e);
      setHealth({ status: 'error', message: msg });
      setActorsState({ status: 'error', message: msg });
    }
  }, []);

  useEffect(() => {
    void loadBootstrap();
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
      <header className="top-bar">
        <div className="brand">
          <img className="brand-mark" src="/favicon.svg" alt="" width={56} height={56} />
          <h1>ProofPath</h1>
        </div>
        <span className="version">
          v{APP_VERSION}
          {devMode && ' · Developer'}
        </span>
      </header>

      {/* Problems only: nothing shows while the coordinator answers. */}
      {!online && (
        <div className="banner banner-offline" role="status">
          Offline. Handovers are kept on this phone and sent when you reconnect.
        </div>
      )}
      {health.status === 'error' && (
        <div className="banner banner-error" role="alert">
          Can&apos;t reach ProofPath.
          <button type="button" onClick={() => void loadBootstrap()}>
            Retry
          </button>
        </div>
      )}
      {mismatch && (
        <div className="banner banner-error" role="alert">
          This app is out of date. Reload the page.
        </div>
      )}

      {(currentActor || devMode) && !ackLink && (
        <nav className="role-nav" aria-label="Main navigation">
          {currentActor && (
            <>
              {navButton(currentActor.role, 'Home')}
              {navButton('records', 'My Records')}
              {navButton('enrol', 'Device Setup')}
            </>
          )}
          {devMode && (
            <>
              {navButton('issuer', 'Issuer Controls')}
              {navButton('walkthrough', 'Walkthrough')}
              {navButton('checks', 'Phone Checks')}
              {HandoverTest && navButton('handover', 'QR Handover Test')}
            </>
          )}
        </nav>
      )}

      {currentActor && !ackLink && (
        <div className="session-bar">
          <span>
            <strong>{currentActor.displayName}</strong>{' '}
            <span className="muted">
              {ROLE_LABELS[currentActor.role]}
              {currentActor.schoolId ? ` · ${currentActor.schoolId}` : ''}
            </span>
          </span>
          <span className="session-actions">
            <span className={`badge ${signer ? 'badge-pass' : 'badge-idle'}`}>
              {signer ? 'Unlocked' : 'Locked'}
            </span>
            {signer && (
              <button type="button" onClick={lockActiveSigner}>
                Lock
              </button>
            )}
            <button type="button" onClick={signOut}>
              Switch Account
            </button>
          </span>
        </div>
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
            {!currentActor && signInFlow('issuer')}
            <IssuerPage actor={currentActor} />
          </>
        ) : route === 'enrol' ? (
          currentActor ? (
            <EnrolPage actor={currentActor} onOpenIssuer={() => navigate('issuer')} />
          ) : (
            signInFlow('enrol')
          )
        ) : !currentActor ? (
          signInFlow()
        ) : currentActor.role !== route ? (
          <section className="card">
            <h2>{ROLE_LABELS[route]}</h2>
            <p className="muted">Switch to a {ROLE_LABELS[route]} account:</p>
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

        {route === 'walkthrough' && (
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
        )}
      </main>

      {(currentActor || devMode || route === 'collector') && !ackLink && (
        <footer className="app-footer">
          <button type="button" className="link-btn" onClick={leaveMode}>
            {devMode ? 'Exit Developer Mode' : 'Back to Start'}
          </button>
        </footer>
      )}
    </div>
  );
}

function ModePicker({ onPick }: { onPick: (mode: Mode) => void }) {
  return (
    <section className="mode-grid" aria-label="Who is using ProofPath">
      <button type="button" className="mode-tile mode-user" onClick={() => onPick('user')}>
        <span className="tile-k">Families and Staff</span>
        <span className="tile-v">Start</span>
      </button>
      <button type="button" className="mode-tile" onClick={() => onPick('dev')}>
        <span className="tile-k">Developers and Testers</span>
        <span className="tile-v">Developer</span>
      </button>
    </section>
  );
}

function RolePicker({ onPick, onBack }: { onPick: (role: Role) => void; onBack: () => void }) {
  return (
    <section>
      <div className="section-head">
        <h2>Choose Your Role</h2>
        <button type="button" className="link-btn" onClick={onBack}>
          Back
        </button>
      </div>
      <div className="tile-grid">
        {USER_ROLES.map(({ role, label }) => (
          <button key={role} type="button" className="tile" onClick={() => onPick(role)}>
            <span className="tile-v">{label}</span>
          </button>
        ))}
      </div>
    </section>
  );
}

interface AccountPickerProps {
  role: Role;
  state: ActorsState;
  onSignIn: (actor: Actor) => void;
  onBack: () => void;
  onRetry: () => void;
}

function AccountPicker({ role, state, onSignIn, onBack, onRetry }: AccountPickerProps) {
  const label = USER_ROLES.find((r) => r.role === role)?.label ?? ROLE_LABELS[role];
  return (
    <section>
      <div className="section-head">
        <h2>{label}</h2>
        <button type="button" className="link-btn" onClick={onBack}>
          Back
        </button>
      </div>
      {state.status === 'loading' && <p className="state-box">Loading…</p>}
      {state.status === 'error' && (
        <div className="state-box state-error">
          <p>Could not load accounts.</p>
          <button type="button" onClick={onRetry}>
            Retry
          </button>
        </div>
      )}
      {state.status === 'ready' && !state.actors.some((actor) => actor.role === role) && (
        <p className="state-box">No accounts are available for this role.</p>
      )}
      {state.status === 'ready' && (
        <div className="actor-grid">
          {state.actors
            .filter((a) => a.role === role)
            .map((actor) => (
              <button key={actor.id} type="button" className="actor-btn" onClick={() => onSignIn(actor)}>
                <strong>{actor.displayName}</strong>
                {actor.schoolId && <span className="muted">{actor.schoolId}</span>}
              </button>
            ))}
        </div>
      )}
    </section>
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
      <h2>Accounts</h2>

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

      {state.status === 'ready' &&
        ROLES.map((role) => {
          const actors = state.actors.filter((a) => a.role === role);
          if (actors.length === 0) return null;
          return (
            <div key={role} className="sign-in-group">
              <h3>{ROLE_LABELS[role]}</h3>
              <div className="actor-grid">
                {actors.map((actor) => (
                  <button
                    key={actor.id}
                    type="button"
                    className="actor-btn"
                    onClick={() => onSignIn(actor)}
                  >
                    <strong>{actor.displayName}</strong>
                    <span className="muted">
                      {actor.id}
                      {actor.schoolId ? ` · ${actor.schoolId}` : ''}
                      {actor.vanId ? ` · ${actor.vanId}` : ''}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          );
        })}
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
      <h3>Riders in Your Scope ({roster.riders.length})</h3>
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