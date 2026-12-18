/**
 * Your passkey on the account page (docs/decisions/multi-box.md): the person's, not one box's, so it is set up, linked
 * everywhere and removed here, and each box's Settings only points here. The page holds no Whombat of its own: it opens
 * one of the person's Whombats in this browser for it (the one used last), and links the others and their homes with
 * the same touch. Someone with only homes sets it up over their home's own session. Nothing reachable: it says so.
 */
import { createClient, myRoleIn } from '@whombat/client';
import { homeBoxName, homeBoxPath, missingHomeBoxes } from '@whombat/client/home-box-app';
import { useHomePasskeySetup } from '@whombat/client/home-box-app/react';
import {
  type ApplianceRegistry,
  accountPageWords,
  type ControlApi,
  type KnownAppliance,
  type YourKeyHint,
} from '@whombat/client/managed';
import {
  type ApplianceSession,
  createSecureSession,
  type PasskeysList,
  sessionOps,
} from '@whombat/client/session';
import type { WhombatPoolSnapshot } from '@whombat/client/unified';
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { Button } from '../components/Button';
import { Icon } from '../components/Icon';
import { ToastProvider } from '../components/Toast';
import { homeOnlyHub } from '../features/homeBoxApp/homeOnly';
import type { HomeBoxHub } from '../features/homeBoxApp/hub';
import { pageHomePasskeyRpId } from '../features/homeBoxApp/passkey';
import settings from '../features/settings/SettingsScreen.module.css';
import { PasskeyRows, pagePasskeyRpId } from '../features/settings/YourPasskeySection';
import type { UnifiedSwitch } from '../features/unified/unifiedSwitch';
import { PERSONAL_PASSKEY_TEXT } from '../i18n/clientWords';
import { useWebI18n } from '../i18n/provider';
import { type ManagedEnvironment, WEB_CLIENT } from './connect';
import styles from './home.module.css';
import { browserLabel, type EndpointKey } from './keys';
import m from './managed.module.css';
import { PASSKEYS } from './passkeyEnv';
import { PERSONAL_LIST } from './personalPasskey';

/** The account page's place for your passkey: `/account#your-passkey` scrolls to it. */
export const ACCOUNT_PASSKEY_ID = 'your-passkey';

/**
 * The account page holds no pool of open Whombats, so it has no snapshots: always this same empty list, because a store
 * read whose answer is new each time draws the rows again and again until the page stops.
 */
const NO_SNAPSHOTS: readonly WhombatPoolSnapshot[] = [];

function openSession(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  a: KnownAppliance,
) {
  return createSecureSession({
    connector: env.connector({
      orgId: a.orgId,
      device: a.device,
      peerId: a.peerId,
      channel: 'app',
      key: keyPair,
      direct: () => registry.get(a.device)?.direct ?? a.direct,
      ownAddress: () => registry.get(a.device)?.ownAddress ?? a.ownAddress,
    }),
    client: WEB_CLIENT,
    expect: 'app',
  });
}

type Phase = 'connecting' | 'open' | 'closed';

/** A session to `known` for as long as the section shows, opened again on `attempt`. */
function useOpenedWhombat(
  env: ManagedEnvironment,
  keyPair: EndpointKey,
  registry: ApplianceRegistry,
  known: KnownAppliance | null,
  attempt: number,
): { session: ApplianceSession; phase: Phase } | null {
  const [held, setHeld] = useState<{ session: ApplianceSession; phase: Phase } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new session only for another Whombat or another try.
  useEffect(() => {
    if (!known) {
      setHeld(null);
      return;
    }
    const session = openSession(env, keyPair, registry, known);
    const phaseOf = (): Phase => {
      const status = session.state().status;
      return status === 'open' ? 'open' : status === 'closed' ? 'closed' : 'connecting';
    };
    setHeld({ session, phase: 'connecting' });
    const off = session.onState(() => setHeld({ session, phase: phaseOf() }));
    session.connect();
    return () => {
      off();
      session.close();
    };
  }, [known?.device, known?.peerId, attempt]);
  return held;
}

export function AccountPasskeySection({
  env,
  keyPair,
  registry,
  navigate,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  navigate: (to: string) => void;
}) {
  const { tag } = useWebI18n();
  const a = useMemo(() => accountPageWords(tag).passkey, [tag]);
  // The homes this browser keeps, reached at their own addresses, as a home's own pages reach them.
  const [hub] = useState<HomeBoxHub>(() =>
    homeOnlyHub({ open: (box, path) => navigate(homeBoxPath(box, path)), leave: () => {} }),
  );
  const entries = useSyncExternalStore(hub.subscribe, hub.entries, hub.entries);
  const enrolled = useMemo(() => registry.list().filter((k) => k.enrolled), [registry]);
  const last = registry.lastUsed();
  const chosen = enrolled.find((k) => k.device === last) ?? enrolled[0] ?? null;

  useEffect(() => {
    if (window.location.hash === `#${ACCOUNT_PASSKEY_ID}`)
      document.getElementById(ACCOUNT_PASSKEY_ID)?.scrollIntoView({ block: 'start' });
  }, []);

  let body: React.ReactNode;
  if (chosen)
    body = (
      <WhombatPasskey
        env={env}
        keyPair={keyPair}
        registry={registry}
        chosen={chosen}
        enrolled={enrolled}
        hub={hub}
        homes={entries.length}
        navigate={navigate}
      />
    );
  else if (entries.length > 0) body = <HomePasskey hub={hub} control={env.control} />;
  // Nothing to set it up on: a sentence like the page's others, not a short status line in the mono type.
  else
    body = (
      <p className={styles.about} data-account-passkey="none">
        {a.nothingHere}
      </p>
    );
  // The account page has no Whombat's app around it, so this section brings its own toasts: your passkey's rows say
  // “Removed” in one.
  return (
    <ToastProvider>
      <section
        className={styles.section}
        aria-labelledby="account-passkey"
        id={ACCOUNT_PASSKEY_ID}
        data-account-passkey-section=""
      >
        <h2 id="account-passkey" className={styles.sectionLabel}>
          {a.section}
        </h2>
        {body}
      </section>
    </ToastProvider>
  );
}

function WhombatPasskey({
  env,
  keyPair,
  registry,
  chosen,
  enrolled,
  hub,
  homes,
  navigate,
}: {
  env: ManagedEnvironment;
  keyPair: EndpointKey;
  registry: ApplianceRegistry;
  chosen: KnownAppliance;
  enrolled: readonly KnownAppliance[];
  hub: HomeBoxHub;
  homes: number;
  navigate: (to: string) => void;
}) {
  const { tag } = useWebI18n();
  const a = useMemo(() => accountPageWords(tag).passkey, [tag]);
  const [attempt, setAttempt] = useState(0);
  const opened = useOpenedWhombat(env, keyPair, registry, chosen, attempt);
  const [list, setList] = useState<PasskeysList | null>(null);
  const [read, setRead] = useState(0);
  const session = opened?.phase === 'open' ? opened.session : null;
  // Whether the person is the Whombat's own there: only theirs arms its backups with the same touch.
  const [owner, setOwner] = useState<boolean | null>(null);
  useEffect(() => {
    setOwner(null);
    if (!session) return;
    let live = true;
    createClient({ session })
      .me.get({ deadlineMs: 8_000 })
      .then(
        (me) => live && setOwner(myRoleIn(me, me.memberships[0]?.burrowSlug ?? '').role === 'owner'),
        () => live && setOwner(false),
      );
    return () => {
      live = false;
    };
  }, [session]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `read` reads the list again after a change.
  useEffect(() => {
    if (!session) return;
    let live = true;
    sessionOps.passkeysList(session).then(
      (l) => live && setList(l),
      () => live && setList(null),
    );
    return () => {
      live = false;
    };
  }, [session, read]);
  // The person's other Whombats, linked with the same touch: the account page's own ways to them.
  const unified = useMemo<UnifiedSwitch>(
    () => ({
      subscribe: () => () => {},
      snapshots: () => NO_SNAPSHOTS,
      openAll: () => navigate('/all'),
      open: (device) => navigate(`/?box=${encodeURIComponent(device)}`),
      targets: () =>
        enrolled.map((k) => ({
          device: k.device,
          peerId: k.peerId,
          name: k.name,
          connect: () => openSession(env, keyPair, registry, k),
        })),
    }),
    [enrolled, env, keyPair, registry, navigate],
  );
  const name = chosen.name ?? chosen.device;
  if (!opened || opened.phase === 'connecting' || (session && owner === null))
    return (
      <p className={m.hint} role="status" data-account-passkey="reaching">
        {a.reaching(name)}
      </p>
    );
  if (!session)
    return (
      <div data-account-passkey="away">
        <p className={m.hint} role="status">
          {a.noWhombat}
        </p>
        <div className={m.actions}>
          <Button variant="secondary" size="sm" onClick={() => setAttempt((n) => n + 1)}>
            {a.tryAgain}
          </Button>
        </div>
      </div>
    );
  const kinds = { whombats: enrolled.length, homes };
  const state = session.state();
  const protocol = state.status === 'open' ? state.info.protocol : null;
  return (
    <div className={settings.card} data-account-passkey="whombat">
      <PasskeyRows
        here={{
          session,
          appliance: chosen.peerId,
          name: chosen.name,
          endpoint: keyPair.peerId,
          control: env.control,
          personalPasskeys: env.control,
          unified,
          hub,
          pageRpId: pagePasskeyRpId(window.location.hostname, protocol),
          words: {
            opens: a.opens(kinds),
            none: a.none(kinds),
            removeConfirm: a.removeConfirm(name, kinds),
            removeLabel: a.removeFrom(name),
          },
        }}
        list={list}
        onChanged={() => setRead((n) => n + 1)}
        member={!owner}
        accountTheirs
      />
    </div>
  );
}

/**
 * Someone with only homes: their passkey set up over their home's own session (the first home it doesn't open yet),
 * and once it opens them all, one row that says so.
 */
function HomePasskey({ hub, control }: { hub: HomeBoxHub; control: ControlApi }) {
  const { tag } = useWebI18n();
  const a = useMemo(() => accountPageWords(tag).passkey, [tag]);
  const P = PERSONAL_PASSKEY_TEXT.settings;
  const entries = useSyncExternalStore(hub.subscribe, hub.entries, hub.entries);
  const [rev, setRev] = useState(0);
  const [yourKey, setYourKey] = useState<YourKeyHint | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    if (!control.yourKey) setYourKey(null);
    else
      void control.yourKey().then(
        (k) => live && setYourKey(k),
        () => live && setYourKey(null),
      );
    return () => {
      live = false;
    };
  }, [control]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `rev` reads the kept list again after a set-up.
  const { next, linked } = useMemo(() => {
    const list = PERSONAL_LIST.get();
    const ready = entries.filter((e) => e.state === 'ready');
    const missing = list ? missingHomeBoxes(ready, list, PERSONAL_LIST.unlinked()) : ready.map((e) => e.box);
    return {
      next: ready.find((e) => missing.includes(e.box)) ?? null,
      linked: ready.length - missing.length,
    };
  }, [entries, rev]);
  const connection = next ? hub.connection(next.box) : null;
  const home = next ? homeBoxName(next) : '';
  const ps = useHomePasskeySetup({
    connection,
    platform: PASSKEYS,
    box: next?.box ?? '',
    home,
    name: browserLabel(),
    list: PERSONAL_LIST,
    rpId: pageHomePasskeyRpId(),
    hasExistingKey: yourKey === undefined ? null : yourKey !== null,
    credentialId: yourKey?.credentialId ?? null,
    locale: tag,
    onDone: () => setRev((n) => n + 1),
  });
  const [phase, setPhase] = useState(() => connection?.state().phase ?? 'closed');
  useEffect(() => {
    if (!connection) return;
    setPhase(connection.state().phase);
    return connection.subscribe(() => setPhase(connection.state().phase));
  }, [connection]);
  const make = ps.way === 'make';
  const kinds = { whombats: 0, homes: entries.length };
  return (
    <div className={settings.card} data-account-passkey="home">
      {linked > 0 ? (
        <div className={settings.row} data-row="personal-passkey">
          <span className={settings.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={settings.rowMain}>
            <span className={settings.rowTitle}>{P.title}</span>
            <span className={settings.rowMeta}>{a.opens({ whombats: 0, homes: linked })}</span>
          </span>
        </div>
      ) : null}
      {next ? (
        <div className={settings.row} data-row="personal-passkey" data-personal-passkey={ps.way}>
          <span className={settings.passkeySet} aria-hidden="true">
            <Icon name="key" size={18} />
          </span>
          <span className={settings.rowMain}>
            <span className={settings.rowTitle}>{P.none}</span>
            <span className={settings.rowMeta}>{a.none(kinds)}</span>
            {phase === 'closed' ? (
              <span className={settings.rowMeta} role="status">
                {a.noHome(home)}
              </span>
            ) : ps.prompt || ps.problem || ps.done ? (
              <span className={settings.rowMeta} role="status">
                {ps.problem ?? ps.prompt ?? ps.done}
              </span>
            ) : null}
          </span>
          <Button variant="link" disabled={ps.busy} onClick={make ? ps.again : ps.makeNew}>
            {make ? PERSONAL_PASSKEY_TEXT.setup.again : PERSONAL_PASSKEY_TEXT.setup.makeInstead}
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={ps.busy || phase !== 'open'}
            onClick={() => void ps.run()}
          >
            {make ? PERSONAL_PASSKEY_TEXT.here.make : P.setUp}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
