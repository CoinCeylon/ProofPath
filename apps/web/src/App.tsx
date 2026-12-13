import { LanguageSwitch, useText } from './ui/language.js';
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
import { ResetPhoneButton } from './device/ResetPhoneButton.js';
import { ResetServerButton } from './device/ResetServerButton.js';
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
import { AppIcon, type IconName } from './ui/icons.js';
import { ModeProvider, type AppMode } from './ui/mode.js';
import { IconButton, Button, DetailHelp, StatusBadge } from './ui/primitives.js';
import { WalkthroughPage } from './walkthrough/WalkthroughPage.js';

// The QR handover test page signs with the fixture TEST keys, so it is only
// built into development builds.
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

const APP_VERSION = __APP_VERSION__;

const USER_ROLES: readonly { role: Role; label: string; subtitle: string }[] = [
  { role: 'guardian', label: 'Guardian', subtitle: 'Track & Confirm Pickup' },
  { role: 'driver', label: 'Driver', subtitle: 'Route, Stops & Gate' },
  { role: 'gate_staff', label: 'School Gate', subtitle: 'Arrival & Boarding' },
  { role: 'collector', label: 'Collector', subtitle: 'One-Time Pickup Pass' },
  { role: 'reviewer', label: 'Safeguarding', subtitle: 'Check Problems & Trips' },
];

const TOOL_ROUTES: readonly RouteKey[] = ['issuer', 'walkthrough', 'checks', 'handover'];

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

function parseRoute(hash: string): RouteKey {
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
  const t = useText();
  const [online, setOnline] = useState<boolean>(() => navigator.onLine);
  const [route, setRoute] = useState<RouteKey>(() => parseRoute(window.location.hash));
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
  const [mode, setMode] = useState<AppMode | null>(() => {
    if (TOOL_ROUTES.includes(parseRoute(window.location.hash))) return 'dev';
    const saved = localStorage.getItem(STORAGE_MODE_KEY);
    if (saved === 'user' || saved === 'dev') return saved;
    return localStorage.getItem(STORAGE_ACTOR_KEY) ? 'user' : null;
  });
  useEffect(() => {
    if (mode) localStorage.setItem(STORAGE_MODE_KEY, mode);
    else localStorage.removeItem(STORAGE_MODE_KEY);
  }, [mode]);
  const [pickedRole, setPickedRole] = useState<Role | null>(null);
  const [showDevAccounts, setShowDevAccounts] = useState(false);

  const currentActor =
    actorsState.status === 'ready'
      ? actorsState.actors.find((a) => a.id === actorId) ?? null
      : null;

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

  useEffect(() => {
    const onHash = () => {
      const next = parseRoute(window.location.hash);
      setRoute(next);
      if (TOOL_ROUTES.includes(next)) setMode('dev');
      if (isInviteHash(window.location.hash)) setInviteHash(window.location.hash);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  function navigate(next: RouteKey) {
    if (isAckPath()) {
      window.location.assign(`/#/${next}`);
      return;
    }
    window.location.hash = `#/${next}`;
    setRoute(next);
  }

  function navButton(key: RouteKey, label: string, icon: IconName) {
    return (
      <button
        key={key}
        type="button"
        className={route === key ? 'nav-btn active' : 'nav-btn'}
        aria-current={route === key ? 'page' : undefined}
        onClick={() => {
          setShowDevAccounts(false);
          navigate(key);
        }}
      >
        <AppIcon name={icon} size={18} />
        {label}
      </button>
    );
  }

  const devMode = mode === 'dev' || TOOL_ROUTES.includes(route);

  function chooseMode(next: AppMode | null) {
    setMode(next);
    setPickedRole(null);
    setShowDevAccounts(false);
    if (next === 'dev') {
      if (!TOOL_ROUTES.includes(route) && route !== 'enrol') {
        navigate('checks');
      }
    } else if (next === 'user') {
      if (TOOL_ROUTES.includes(route)) {
        navigate(currentActor?.role ?? 'guardian');
      }
    } else {
      navigate('guardian');
    }
  }

  function enterDeveloperMode() {
    chooseMode('dev');
  }

  function exitDeveloperMode() {
    if (currentActor) {
      chooseMode('user');
      navigate(currentActor.role);
    } else {
      chooseMode('user');
      navigate('guardian');
    }
  }

  function backToStart() {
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
    const [only] = accounts;
    if (only && accounts.length === 1) signIn(only, stayOn);
    else setPickedRole(role);
  }

  function signInFlow(stayOn?: RouteKey) {
    if (devMode) {
      if (showDevAccounts) return null;
      return (
        <section className="card">
          <h2>{stayOn === 'enrol' ? t('My Phone') : t('Role View')}</h2>
          <p className="muted">{t("Choose an account from the session bar to continue.")}</p>
        </section>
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
    setShowDevAccounts(false);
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
              ? t('You have no pickup pass yet.')
              : t('No trips today.'),
        });
        return;
      }

      const roster = await fetchRoster(currentActor, activeTrip.id);
      if (roster.riders.length === 0) {
        setRosterState({
          status: 'empty',
          reason: t('No children on this trip for you.'),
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
    if (
      currentActor &&
      currentActor.role === route &&
      !['guardian', 'driver', 'gate_staff', 'collector', 'reviewer'].includes(route)
    ) {
      void loadRoleRoster();
    }
  }, [route, currentActor, loadRoleRoster]);

  const mismatch = health.status === 'ok' && health.protocolVersion !== PROTOCOL_VERSION;

  return (
    <ModeProvider value={{ mode: devMode ? 'dev' : mode, isDev: devMode }}>
      <div className={`app-shell ${devMode ? 'app-shell-dev' : ''}`.trim()}>
        <header className="top-bar">
          <button type="button" className="brand" onClick={backToStart} aria-label={t("ProofPath. Back To Start")} title={t("Back To Start")}>
            <img className="brand-mark" src="/favicon.svg" alt="" width={32} height={32} />
            <span className="brand-name">ProofPath</span>
            <span className="version-chip">V{APP_VERSION}</span>
          </button>
          <div className="top-right">
            {devMode ? (
              <span className="mode-pill">Developer</span>
            ) : mode === 'user' ? (
              <span className="mode-pill">{t("Families")}</span>
            ) : null}
            <LanguageSwitch />
            <DetailHelp label={t("About ProofPath")}>
              <p>{t("ProofPath keeps a safe record each time your child is handed between home, the van and school, so everyone knows who has them.")}</p>
              <p className="muted">Version {APP_VERSION}</p>
            </DetailHelp>
          </div>
        </header>

        {!online && (
          <div className="banner banner-offline" role="status">
            <span>{t("No Connection. Handovers Are Saved And Will Send Later.")}</span>
          </div>
        )}
        {health.status === 'error' && (
          <div className="banner banner-error" role="alert">
            <span>{t("Can't Connect Right Now.")}</span>
            <Button size="compact" variant="secondary" onClick={() => void loadBootstrap()}>
              {t("Retry")}
            </Button>
          </div>
        )}
        {mismatch && (
          <div className="banner banner-error" role="alert">
            <span>{t("A New Version Is Ready. Reload This Page.")}</span>
          </div>
        )}

        {/* Navigation: completely separate tab sets for End User vs Developer */}
        {!ackLink && devMode && (
          <>
            <nav className="role-nav" aria-label={t("Developer navigation")}>
              {navButton('checks', t('Checks'), 'checks')}
              {navButton('issuer', 'Issuer', 'issuer')}
              {navButton('walkthrough', 'Log', 'records')}
              {navButton('enrol', t('Device'), 'device')}
              {HandoverTest && navButton('handover', 'QR Test', 'handover')}
            </nav>

            <div className="health-grid" aria-label={t("Developer Session")}>
              <div className={`health-tile ${health.status === 'ok' ? 'health-ok' : health.status === 'loading' ? 'health-info' : 'health-bad'}`}>
                <span className="eyebrow">Server</span>
                <strong>{health.status === 'ok' ? 'Online' : health.status === 'loading' ? t('Connecting') : 'Offline'}</strong>
              </div>
              <div className={`health-tile ${mismatch ? 'health-bad' : 'health-info'}`}>
                <span className="eyebrow">Protocol</span>
                <strong>{health.status === 'ok' ? `V${health.protocolVersion}` : '—'}</strong>
              </div>
              <div className={`health-tile ${currentActor ? 'health-ok' : 'health-warn'}`}>
                <span className="eyebrow">{t("Account")}</span>
                <strong>{currentActor ? currentActor.displayName : t('None')}</strong>
              </div>
            </div>

            <div className={currentActor ? 'btn-grid-2' : ''}>
              {currentActor && (
                <Button
                  size="grid"
                  variant={route === currentActor.role ? 'accent' : 'secondary'}
                  onClick={() => {
                    setShowDevAccounts(false);
                    navigate(currentActor.role);
                  }}
                >
                  {t("Role View")}
                </Button>
              )}
              <Button
                size="grid"
                variant={showDevAccounts ? 'accent' : 'primary'}
                aria-expanded={showDevAccounts}
                onClick={() => setShowDevAccounts((v) => !v)}
              >
                {showDevAccounts ? t('Close Accounts') : t('Switch Account')}
              </Button>
            </div>

            {showDevAccounts && (
              <SignInCard
                state={actorsState}
                onSignIn={(a) => signIn(a, route === 'issuer' || route === 'walkthrough' || route === 'enrol' ? route : a.role)}
                onRetry={() => void loadBootstrap()}
              />
            )}
          </>
        )}

        {!ackLink && !devMode && currentActor && (
          <nav className="role-nav" aria-label={t("Main navigation")}>
            {navButton(currentActor.role, t('Home'), 'home')}
            {navButton('records', t('History'), 'records')}
            {navButton('enrol', t('My Phone'), 'device')}
          </nav>
        )}

        {/* Who is signed in; the key state is the coloured lock square */}
        {!ackLink && !devMode && currentActor && (
          <div className="session-bar">
            <span className="session-role"><AppIcon name={currentActor.role} size={20} /></span>
            <div className="session-who">
              <span className="session-name">{currentActor.displayName}</span>
              <span className="muted">{t(ROLE_LABELS[currentActor.role])}</span>
            </div>
            <div className="session-actions">
              <button
                type="button"
                className={`key-btn ${signer ? 'unlocked' : 'locked'}`}
                aria-label={signer ? t('Unlocked. Tap To Lock') : t('Locked. Tap To Enter Your PIN')}
                title={signer ? t('Unlocked · Tap To Lock') : t('Locked · Tap To Enter Your PIN')}
                onClick={() => (signer ? lockActiveSigner() : navigate('enrol'))}
              >
                <AppIcon name={signer ? 'unlock' : 'lock'} size={18} />
              </button>
              <button type="button" className="session-switch-btn" onClick={signOut}>
                {t("Switch")}
              </button>
            </div>
          </div>
        )}

        {/* Not on My Phone itself: that page shows the link and approval status live. */}
        {!ackLink && currentActor && signer && route !== 'enrol' && (
          <KeyRegistrationNotice
            key={`keycheck-${currentActor.id}`}
            actor={currentActor}
            publicKey={signer.publicKey}
            recheckToken={route}
            onOpenSetup={() => navigate('enrol')}
          />
        )}
        {!ackLink && !devMode && currentActor && <AlertsCard key={currentActor.id} actor={currentActor} />}
        {!ackLink && currentActor && (
          <OutboxBar
            key={`outbox-${currentActor.id}`}
            actor={currentActor}
            onOpenRecords={() => navigate('records')}
          />
        )}

        <main>
          {ackLink ? (
            <AckPage />
          ) : route === 'checks' ? (
            <PhoneChecks />
          ) : route === 'handover' ? (
            HandoverTest ? (
              <Suspense fallback={<section className="card">{t("Loading test page…")}</section>}>
                <HandoverTest />
              </Suspense>
            ) : (
              <section className="card">QR Handover Test is only available in development builds.</section>
            )
          ) : route === 'collector' ? (
            <CollectorPage inviteHash={inviteHash} />
          ) : route === 'records' ? (
            <RecordsPage actor={currentActor} />
          ) : route === 'walkthrough' ? (
            <>
              <WalkthroughPage key={currentActor?.id ?? 'none'} actor={currentActor} />
              <section className="card compact">
                <div className="inline-heading">
                  <h3>Standard Custody Path</h3>
                  <DetailHelp label="Standard Custody Path">
                    <ol className="phase-list">
                      {PHASES.map((p) => (
                        <li key={p}>
                          <strong>{p}</strong> {PHASE_RULES[p].name} ({PHASE_RULES[p].giver.join('/')} →{' '}
                          {PHASE_RULES[p].receiver.join('/')})
                        </li>
                      ))}
                    </ol>
                  </DetailHelp>
                </div>
              </section>
            </>
          ) : route === 'issuer' ? (
            <IssuerPage actor={currentActor} />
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
              <h2>{t(ROLE_LABELS[route])}</h2>
              <p className="muted">{t`Choose a ${t(ROLE_LABELS[route])} account:`}</p>
              <div className="actor-grid">
                {actorsState.status === 'ready' &&
                  actorsState.actors
                    .filter((a) => a.role === route)
                    .map((a) => (
                      <AccountChoice key={a.id} actor={a} onSignIn={signIn} developer={devMode} />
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
        </main>

        {!ackLink && (mode !== null || devMode || route === 'collector') && (
          <footer className="app-footer">
            {devMode ? (
              <div className="check-list">
                <ResetPhoneButton />
                <ResetServerButton />
                <Button size="full" variant="dev" onClick={exitDeveloperMode}>
                  {t("Exit Developer Mode")}
                </Button>
              </div>
            ) : (
              <div className={currentActor ? 'btn-grid-2' : ''}>
                <Button size="full" variant="ghost" onClick={enterDeveloperMode}>
                  <AppIcon name="mode-dev" size={18} />
                  Developer
                </Button>
                {currentActor && (
                  <Button size="full" variant="ghost" onClick={backToStart}>
                    {t("Back To Start")}
                  </Button>
                )}
              </div>
            )}
          </footer>
        )}
      </div>
    </ModeProvider>
  );
}

function ModePicker({ onPick }: { onPick: (mode: AppMode) => void }) {
  const t = useText();
  return (
    <section className="workspace-picker" aria-labelledby="workspace-heading">
      <div>
        <span className="eyebrow">{t("Welcome")}</span>
        <h2 id="workspace-heading">{t("Choose Your Workspace")}</h2>
      </div>
      <div className="mode-grid">
        <button type="button" className="mode-tile mode-tile-user" onClick={() => onPick('user')}>
          <img className="workspace-art" src="/school-run.svg" alt="" />
          <span className="tile-bottom">
            <span className="tile-text">
              <span className="tile-v">{t("Families & Staff")}</span>
              <span className="tile-description">{t("Track And Confirm Every Handover")}</span>
            </span>
            <AppIcon name="arrow" className="tile-arrow" size={28} />
          </span>
        </button>
        <button type="button" className="mode-tile" onClick={() => onPick('dev')}>
          <img className="workspace-art" src="/developer.svg" alt="" />
          <span className="tile-bottom">
            <span className="tile-text">
              <span className="tile-v">Developer</span>
              <span className="tile-description">{t("Test Devices And Inspect Records")}</span>
            </span>
            <AppIcon name="arrow" className="tile-arrow" size={28} />
          </span>
        </button>
      </div>
    </section>
  );
}

function RolePicker({ onPick, onBack }: { onPick: (role: Role) => void; onBack: () => void }) {
  const t = useText();
  return (
    <section className="check-list">
      <div className="section-head">
        <IconButton icon="back" label={t("Back")} onClick={onBack} />
        <span className="eyebrow">{t("Families & Staff")}</span>
      </div>
      <h2>{t("Choose Your Role")}</h2>
      <div className="tile-grid">
        {USER_ROLES.map(({ role, label, subtitle }) => (
          <button key={role} type="button" className="role-tile" onClick={() => onPick(role)}>
            <span className="role-tile-icon"><AppIcon name={role} size={26} /></span>
            <span className="role-tile-text">
              <span className="role-tile-title">{t(label)}</span>
              <span className="role-tile-sub">{t(subtitle)}</span>
            </span>
            <AppIcon name="arrow" size={20} />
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
  const t = useText();
  const label = USER_ROLES.find((r) => r.role === role)?.label ?? ROLE_LABELS[role];
  const accounts = state.status === 'ready' ? state.actors.filter((a) => a.role === role) : [];
  return (
    <section className="check-list">
      <div className="section-head">
        <IconButton icon="back" label={t("Back")} onClick={onBack} />
        <span className="eyebrow">{t("Choose Account")}</span>
      </div>
      <div className="session-id">
        <span className="role-tile-icon"><AppIcon name={role} size={26} /></span>
        <h2>{t(label)}</h2>
      </div>

      {state.status === 'loading' && <p className="state-box">{t("Loading accounts…")}</p>}

      {state.status === 'error' && (
        <div className="state-box state-error check-list">
          <p>{t("Could not load accounts:")} {t(state.message)}</p>
          <Button size="action" variant="secondary" onClick={onRetry}>
            {t("Retry")}
          </Button>
        </div>
      )}

      {state.status === 'ready' && accounts.length === 0 && (
        <p className="state-box">{t("No accounts available for this role.")}</p>
      )}

      {state.status === 'ready' && accounts.length > 0 && (
        <div className="actor-grid">
          {accounts.map((actor) => (
            <AccountChoice key={actor.id} actor={actor} onSignIn={onSignIn} />
          ))}
        </div>
      )}
    </section>
  );
}

function AccountChoice({ actor, onSignIn, developer = false }: {
  actor: Actor;
  onSignIn: (actor: Actor) => void;
  developer?: boolean;
}) {
  const t = useText();
  return (
    <div className="account-choice">
      <button type="button" className="actor-btn" onClick={() => onSignIn(actor)}>
        <strong>{actor.displayName}</strong><AppIcon name="arrow" size={17} />
      </button>
      {(developer || actor.schoolId || actor.vanId) && (
        <DetailHelp label={t`Account Details for ${actor.displayName}`}>
          {developer && <p>{t("Account ·")} {actor.id}</p>}
          {actor.schoolId && <p>{t("School ·")} {actor.schoolId}</p>}
          {actor.vanId && <p>{t("Van ·")} {actor.vanId}</p>}
        </DetailHelp>
      )}
    </div>
  );
}

interface SignInCardProps {
  state: ActorsState;
  onSignIn: (actor: Actor) => void;
  onRetry: () => void;
}

function SignInCard({ state, onSignIn, onRetry }: SignInCardProps) {
  const t = useText();
  return (
    <section className="card">
      <h2>{t("Demo Accounts")}</h2>

      {state.status === 'loading' && <p className="state-box">{t("Loading demo accounts…")}</p>}

      {state.status === 'error' && (
        <div className="state-box state-error check-list">
          <p>{t("Could not load accounts:")} {t(state.message)}</p>
          <Button size="action" variant="secondary" onClick={onRetry}>
            {t("Retry")}
          </Button>
        </div>
      )}

      {state.status === 'ready' && state.actors.length === 0 && (
        <p className="state-box">{t("No demo accounts returned by the coordinator.")}</p>
      )}

      {state.status === 'ready' &&
        ROLES.map((role) => {
          const actors = state.actors.filter((a) => a.role === role);
          if (actors.length === 0) return null;
          return (
            <div key={role} className="sign-in-group">
              <h3>{t(ROLE_LABELS[role])}</h3>
              <div className="actor-grid">
                {actors.map((actor) => (
                  <AccountChoice key={actor.id} actor={actor} onSignIn={onSignIn} developer />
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
  const t = useText();
  if (state.status === 'idle' || state.status === 'loading') {
    return (
      <section className="card">
        <h2>{t(ROLE_LABELS[role])}</h2>
        <p className="state-box">{t("Loading trip and roster…")}</p>
      </section>
    );
  }

  if (state.status === 'error') {
    return (
      <section className="card">
        <h2>{t(ROLE_LABELS[role])}</h2>
        <div className="state-box state-error check-list">
          <p>{t("Failed to load roster:")} {t(state.message)}</p>
          <Button size="action" variant="secondary" onClick={onRetry}>
            {t("Retry")}
          </Button>
        </div>
      </section>
    );
  }

  if (state.status === 'empty') {
    return (
      <section className="card">
        <h2>{t(ROLE_LABELS[role])}</h2>
        <div className="state-box check-list">
          <p>{t(state.reason)}</p>
          <IconButton icon="refresh" label={t("Refresh")} onClick={onRetry} />
        </div>
      </section>
    );
  }

  const { trips, roster } = state;
  const schoolNames = new Map(roster.schools.map((s) => [s.id, s.name]));

  return (
    <section className="card">
      <div className="trip-header">
        <div className="trip-title-block">
          <h2>{roster.trip.vanLabel}</h2>
          <p className="muted">{roster.trip.date}</p>
        </div>
        <div className="trip-actions">
          {trips.length > 1 && (
            <select
              aria-label={t("Select trip")}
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
          <IconButton icon="refresh" label={t("Refresh")} onClick={onRetry} />
        </div>
      </div>

      <ul className="roster-list">
        {roster.riders.map((rider) => (
          <li key={rider.id} className="roster-row">
            <div className="roster-row-info">
              <strong>
                {rider.displayName} <span className="muted">({rider.grade})</span>
              </strong>
              <span className="muted">{schoolNames.get(rider.schoolId) ?? rider.schoolId}</span>
            </div>
            <span className={`holder-pill holder-${rider.currentHolder}`}>{rider.currentHolder}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}