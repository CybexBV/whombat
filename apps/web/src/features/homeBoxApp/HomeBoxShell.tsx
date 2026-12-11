/**
 * A shared Home box's frame in the web app (docs/decisions/home.md): the sidebar with the name's menu (the Home box
 * ticked), its places, Home, People and Settings, and at its foot the person as this Home box knows them, and the
 * page. The page reads the Home box over this browser's own sealed session, which goes straight to the Home box's own
 * address, and through one of the person's Whombats only as the last way in; while it isn't open the page says why in
 * one line, and the last values stay where the session was open before. On app.whombat.com it is never inside a
 * Whombat's pages: a Whombat's router that lands here hands the address to the app, which opens the Home box's own.
 */
import { type QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Link, Outlet, useParams, useRouterState } from '@tanstack/react-router';
import { initialsFor, toneFor } from '@whombat/avatars';
import { HumanAvatar } from '@whombat/avatars/react';
import type { HomeBoxEntry } from '@whombat/client/home-box/v2';
import {
  fillWords,
  type HomeBoxAppWords,
  type HomeConnection,
  homeBoxAppWords,
  homeBoxName,
  homeBoxPath,
  homeConnectionView,
  homeNotifySpoken,
} from '@whombat/client/home-box-app';
import {
  useHomeBoxQueryClient,
  useHomeConnectionState,
  useHomeJoins,
  useHomeMe,
  useHomePasskeySignIn,
} from '@whombat/client/home-box-app/react';
import { House, RotateCw, Settings, Users } from 'lucide-react';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { useAppServices } from '../../app/providers';
import side from '../../app/shell/AssistantSidebar.module.css';
import { ShellLayout } from '../../app/shell/ShellLayout';
import { WhombatSwitcher } from '../../app/shell/WhombatSwitcher';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { StatusDot } from '../../components/StatusDot';
import { useWebI18n } from '../../i18n/provider';
import { PASSKEYS, webAuthnExists } from '../../managed/passkeyEnv';
import {
  HomeBoxProvider,
  homeBoxOpener,
  useHomeAppApi,
  useHomeBoxEntries,
  useHomeBoxHere,
  useHomeHub,
} from './context';
import styles from './HomeBoxShell.module.css';
import { HomeNotifyBackground } from './HomeNotifyParts';
import type { HomeBoxHub } from './hub';
import { pageHomePasskeyRpId } from './passkey';

export function HomeBoxShell() {
  const { box } = useParams({ strict: false }) as { box: string };
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const entry = entries.find((e) => e.box === box) ?? null;
  const services = useAppServices();
  const { tag } = useWebI18n();
  const w = homeBoxAppWords(tag);
  // Inside a Whombat's pages on app.whombat.com: the app opens the Home box's own pages at this address instead.
  const handOver = homeBoxOpener(services.managed) === 'app';
  const pathname = useRouterState({ select: (s) => s.location.pathname });

  useEffect(() => {
    if (!handOver) return;
    const base = homeBoxPath(box);
    const rest = (pathname.startsWith(base) ? pathname.slice(base.length) : '') + window.location.search;
    if (hub && services.managed?.unified) hub.open(box, rest);
    else window.dispatchEvent(new Event('whombat:navigate'));
  }, [handOver, hub, box, pathname, services.managed]);

  const connection = useMemo(() => (hub && entry ? hub.connection(entry.box) : null), [hub, entry]);
  const name = entry ? homeBoxName(entry) : w.nav.home;
  // The Home box's own answers, shared by the page and the frame's foot (the person's name there, joins waiting).
  const client = useHomeBoxQueryClient(box);

  if (handOver) return null;
  // The wall screen fills the tablet: the Home box's session and page, without the menu around them.
  if (pathname === `${homeBoxPath(box)}/wall`)
    return hub && entry && connection ? (
      <HomeBoxProvider key={entry.box} hub={hub} entry={entry} connection={connection} client={client}>
        <HomeBoxPage key={entry.box} entry={entry} hub={hub} w={w} />
      </HomeBoxProvider>
    ) : (
      <Notice tone="bad" line={w.session.notFound} />
    );
  return (
    <ShellLayout
      sidebar={
        <HomeBoxSidebar
          box={box}
          name={name}
          w={w}
          here={entry && connection ? { entry, connection, client } : null}
        />
      }
      navKey={pathname}
    >
      {hub && entry && connection ? (
        <HomeBoxProvider key={entry.box} hub={hub} entry={entry} connection={connection} client={client}>
          <HomeBoxPage key={entry.box} entry={entry} hub={hub} w={w} />
          <HomeNotifyHere />
        </HomeBoxProvider>
      ) : (
        <Notice tone="bad" line={w.session.notFound} />
      )}
    </ShellLayout>
  );
}

/** Phone messages beside the pages, from 2.8: this browser given again, and a tapped message opened. */
function HomeNotifyHere() {
  const here = useHomeBoxHere();
  if (!here || !homeNotifySpoken(here.version)) return null;
  return <HomeNotifyBackground here={here} />;
}

function HomeBoxSidebar({
  box,
  name,
  w,
  here,
}: {
  box: string;
  name: string;
  w: HomeBoxAppWords;
  here: FootProps['here'] | null;
}) {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const base = homeBoxPath(box);
  const places = [
    { id: 'people', href: `${base}/people`, label: w.nav.people, icon: Users },
    { id: 'settings', href: `${base}/settings`, label: w.nav.settings, icon: Settings },
  ];
  const elsewhere = places.some((p) => pathname === p.href || pathname.startsWith(`${p.href}/`));
  const rows = [{ id: 'home', href: base, label: w.nav.home, icon: House }, ...places];
  return (
    <aside className={side.side} aria-label={w.nav.label}>
      <WhombatSwitcher burrowName={name} homeBox={box} />
      <div className={side.lists}>
        <nav className={side.nav} aria-label={w.nav.label}>
          {rows.map((row) => {
            const on =
              row.id === 'home' ? !elsewhere : pathname === row.href || pathname.startsWith(`${row.href}/`);
            return (
              <Link
                key={row.id}
                to={row.href as never}
                className={cx(side.navRow, on && side.on)}
                aria-current={on ? 'page' : undefined}
                data-nav={row.id}
              >
                <Icon icon={row.icon} size={20} />
                <span className={side.navLabel}>{row.label}</span>
                {row.id === 'people' && here ? <JoinCount here={here} w={w} /> : null}
              </Link>
            );
          })}
        </nav>
      </div>
      {here ? <HomeBoxMe here={here} home={name} base={base} w={w} /> : null}
    </aside>
  );
}

interface FootProps {
  here: { entry: HomeBoxEntry; connection: HomeConnection; client: QueryClient };
  w: HomeBoxAppWords;
}

/** Who the person is here: their name and role as the Home box knows them, the session's when it's open. */
function useYouHere({ entry, connection }: FootProps['here']) {
  const app = useHomeAppApi(connection);
  const state = useHomeConnectionState(connection);
  const open = state.phase === 'open';
  const me = useHomeMe(app, open);
  const you = me.data ?? (open ? state.you : entry.you);
  return { app, open, you };
}

/** People's red count of joins waiting, for the owner only: no one else decides on them. */
function JoinCount({ here, w }: FootProps) {
  return (
    <QueryClientProvider client={here.client}>
      <JoinCountIn here={here} w={w} />
    </QueryClientProvider>
  );
}

function JoinCountIn({ here, w }: FootProps) {
  const { app, open, you } = useYouHere(here);
  const joins = useHomeJoins(app, open && you?.role === 'owner');
  const count = you?.role === 'owner' ? (joins.data?.joins.length ?? 0) : 0;
  if (count === 0) return null;
  return (
    <span className={cx(side.count, side.badge)} data-home-join-count={count}>
      <span aria-hidden="true">{count}</span>
      <span className={styles.srOnly}>{w.nav.waiting(count)}</span>
    </span>
  );
}

/** The frame's foot: the person's face, the name they have on this Home box and their role there; opens People. */
function HomeBoxMe({ here, home, base, w }: FootProps & { home: string; base: string }) {
  return (
    <QueryClientProvider client={here.client}>
      <HomeBoxMeIn here={here} home={home} base={base} w={w} />
    </QueryClientProvider>
  );
}

function HomeBoxMeIn({ here, home, base, w }: FootProps & { home: string; base: string }) {
  const { you } = useYouHere(here);
  if (!you) return null;
  const role = w.roles[you.role];
  return (
    <div className={side.me}>
      <Link
        to={`${base}/people` as never}
        className={cx(side.user, styles.meLink)}
        aria-label={fillWords(w.nav.you, { name: you.name, role, home })}
        data-homebox-me=""
        data-role={you.role}
      >
        <HumanAvatar initials={initialsFor(you.name)} tone={toneFor(you.person)} size={32} />
        <span className={side.userText}>
          <b>{you.name}</b>
          <small>{role}</small>
        </span>
      </Link>
    </div>
  );
}

/** The page, or why the Home box can't be read now. */
function HomeBoxPage({ entry, hub, w }: { entry: HomeBoxEntry; hub: HomeBoxHub; w: HomeBoxAppWords }) {
  const { tag } = useWebI18n();
  const connection = hub.connection(entry.box);
  const state = useHomeConnectionState(connection);
  const hadOpen = useRef(false);
  if (state.phase === 'open') hadOpen.current = true;
  const home = homeBoxName(entry);

  if (entry.state === 'waiting')
    return <Notice tone="wait" line={w.join.waitingTitle} detail={w.join.waitingLeave} />;

  const view = homeConnectionView(
    state,
    {
      home,
      viaName: () => null,
      hadOpen: hadOpen.current,
      ways: entry.reach.length,
      app: 'web',
    },
    tag,
  );
  const retry = view.retry ? () => connection?.retry() : null;
  if (!view.readable)
    return (
      <Notice
        tone={view.tone}
        line={view.line}
        detail={view.detail}
        onRetry={retry}
        retryLabel={w.session.retry}
        action={
          view.notYours && webAuthnExists() ? (
            <PasskeySignIn connection={connection} home={home} w={w} />
          ) : null
        }
      />
    );
  return (
    <>
      {state.phase === 'open' ? null : (
        <div className={styles.bar} role="status" data-home-connection={state.phase}>
          <StatusDot
            tone={view.tone === 'wait' ? 'mut' : view.tone === 'bad' ? 'bad' : 'warn'}
            size={8}
            label={null}
          />
          <span>{view.line}</span>
          {retry ? (
            <button type="button" className={styles.barButton} onClick={retry}>
              <Icon icon={RotateCw} size={14} />
              {w.session.retry}
            </button>
          ) : null}
        </div>
      )}
      <Outlet />
    </>
  );
}

/**
 * “Sign in with your passkey” on a Home box that doesn't know this browser yet: the person's own passkey, checked by the
 * Home box itself over its own challenge. Once it lets the browser in, the connection opens and the pages show.
 */
function PasskeySignIn({
  connection,
  home,
  w,
}: {
  connection: HomeConnection | null;
  home: string;
  w: HomeBoxAppWords;
}) {
  const { tag } = useWebI18n();
  const signIn = useHomePasskeySignIn({
    connection,
    platform: PASSKEYS,
    home,
    rpIds: [pageHomePasskeyRpId()],
    locale: tag,
  });
  return (
    <div className={styles.noticePasskey} data-home-passkey-sign-in="">
      <Button
        variant="primary"
        size="lg"
        iconStart={<Icon name="key" size={15} />}
        disabled={signIn.busy || !connection}
        onClick={() => void signIn.run()}
      >
        {signIn.busy ? w.passkey.signingIn : w.passkey.signIn}
      </Button>
      <p className={styles.noticeDetail}>{fillWords(w.passkey.signInLine, { home })}</p>
      {signIn.problem ? (
        <p className={styles.noticeProblem} role="alert">
          {signIn.problem}
        </p>
      ) : null}
    </div>
  );
}

function Notice({
  tone,
  line,
  detail,
  onRetry,
  retryLabel,
  action,
}: {
  tone: 'ok' | 'wait' | 'warn' | 'bad';
  line: string;
  detail?: ReactNode;
  onRetry?: (() => void) | null;
  retryLabel?: string;
  /** What the person can do about it, under the line. */
  action?: ReactNode;
}) {
  return (
    <div className={styles.notice} data-home-connection={tone}>
      <div className={styles.noticeCard} role={tone === 'bad' ? 'alert' : 'status'}>
        <span className={styles.noticeMark} aria-hidden="true">
          <Icon icon={House} size={22} />
        </span>
        <p className={styles.noticeLine}>{line}</p>
        {detail ? <p className={styles.noticeDetail}>{detail}</p> : null}
        {action}
        {onRetry && retryLabel ? (
          <button type="button" className={styles.noticeButton} onClick={onRetry}>
            {retryLabel}
          </button>
        ) : null}
      </div>
    </div>
  );
}
