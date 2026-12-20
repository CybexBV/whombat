/**
 * What needs the person at home, in a Whombat's Inbox and in All Whombats' (docs/contracts/home-inbox.md). Off until
 * the person turns it on in this browser; then an At home card lists the homes their passkey list names, each with
 * Check. A check is one read of that home, on that tap, with a touch made for it alone: the Inbox never
 * asks for the passkey by itself, opens no session with the home and keeps what it said only while it shows. Each issue
 * opens the home's own page for it; nothing here acts on the house, and nothing adds to a badge (Home sends the
 * household's notifications). A home too old for the read offers its own pages instead, where the person signs in.
 */
import { WhombatLogo } from '@whombat/brand/logo';
import type {
  HomeInboxRead,
  HomeRouteOpener,
  ReadHomeInboxSummaryOptions,
} from '@whombat/client/home-box/v2';
import type { PasskeyPlatform } from '@whombat/client/managed';
import { allWhombatsWords } from '@whombat/client/unified';
import { interpolate } from '@whombat/core/i18n';
import { type PersonalPasskeyList, personalPasskeyRpIdFor } from '@whombat/protocol/session';
import { fingerprint } from '@whombat/secure-channel';
import { HardDrive, Pause, TriangleAlert, UserPlus } from 'lucide-react';
import {
  Fragment,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { webOpenRelays } from '../../managed/openRelays';
import { PASSKEYS } from '../../managed/passkeyEnv';
import { PERSONAL_LIST } from '../../managed/personalPasskey';
import home from '../home/Home.module.css';
import { useHomeBoxEntries, useHomeHub, useOpenHomeBox } from '../homeBoxApp/homeHubContext';
import { homeBoxUrl } from '../homeBoxApp/homeOnlyPath';
import { homeBoxDisplayName } from '../homeBoxApp/lazyHub';
import styles from '../needsYou/NeedsYouScreen.module.css';
import { HomeTag } from './allHomes';
import homesStyles from './allHomes.module.css';
import own from './allHomesIssues.module.css';
import {
  createHomeIssuesChoice,
  type HomeIssueRow,
  type HomeIssueState,
  type HomeIssuesChoice,
  type HomeIssueTarget,
  homeIssueRows,
  homeIssueSigner,
  homeIssueStateOf,
  homeIssueTargets,
} from './allHomesSummary';

/** What the card reads and asks with: the page's own by default, fakes in tests. */
export interface HomeIssuesDeps {
  /** The person's signed passkey list this browser keeps (checked against its owner's signature), or null. */
  list: () => PersonalPasskeyList | null;
  /** This page's RP ID for the person's passkey; null where it can't be used (a page on another address). */
  rpId: string | null;
  platform: Pick<PasskeyPlatform, 'get'>;
  read: (options: ReadHomeInboxSummaryOptions) => Promise<HomeInboxRead>;
  openRoute: HomeRouteOpener;
  choice: HomeIssuesChoice;
}

/** This browser's choice, one for every Inbox on the page. */
export const HOME_ISSUES_CHOICE = createHomeIssuesChoice(() => window.localStorage);

let pageDeps: HomeIssuesDeps | null = null;

/** The page's own: the kept list, this browser's passkeys, the home's own address straight from the browser. */
function webHomeIssuesDeps(): HomeIssuesDeps {
  pageDeps ??= {
    list: () => PERSONAL_LIST.get(),
    rpId: personalPasskeyRpIdFor(window.location.hostname),
    platform: PASSKEYS,
    read: (options) => import('@whombat/client/home-box/v2').then((m) => m.readHomeInboxSummary(options)),
    openRoute: (box, reach) =>
      import('@whombat/client/home-box-app').then((m) =>
        m.homeRouteOpener({ ownLink: { openRelays: webOpenRelays() } })(box, reach),
      ),
    choice: HOME_ISSUES_CHOICE,
  };
  return pageDeps;
}

const NONE: readonly string[] = [];

/**
 * The homes' issues in an Inbox. `exclude`: homes another overview on the page already shows (All Whombats' rows over
 * the browser's own sessions), so no home shows twice.
 */
export function HomeIssues({ exclude = NONE }: { exclude?: readonly string[] }) {
  const hub = useHomeHub();
  const entries = useHomeBoxEntries(hub);
  const open = useOpenHomeBox();
  const known = useMemo(
    () => new Map(entries.filter((e) => e.name).map((e) => [e.box, e.name as string])),
    [entries],
  );
  return <HomeIssuesView deps={webHomeIssuesDeps()} exclude={exclude} known={known} onOpen={open} />;
}

/** The kept list, read again when another tab changes this browser's storage (a sign-out clears it). */
function useKeptList(read: () => PersonalPasskeyList | null): PersonalPasskeyList | null {
  const [list, setList] = useState(read);
  useEffect(() => {
    const again = () => setList(read());
    window.addEventListener('storage', again);
    return () => window.removeEventListener('storage', again);
  }, [read]);
  return list;
}

const nameOf = (box: string, known: ReadonlyMap<string, string>): string => {
  const name = known.get(box);
  if (name) return name;
  try {
    return homeBoxDisplayName({ name: null, fingerprint: fingerprint(box) });
  } catch {
    return box.slice(-8);
  }
};

const IDLE: HomeIssueState = { kind: 'idle' };

export function HomeIssuesView({
  deps,
  exclude = NONE,
  known,
  onOpen,
}: {
  deps: HomeIssuesDeps;
  exclude?: readonly string[];
  /** Names the browser already knows for homes (its own Home list), before a check says one. */
  known: ReadonlyMap<string, string>;
  onOpen: (box: string, rest?: string) => void;
}) {
  const { t, tp, tag: locale } = useWebI18n();
  const offerId = `home-issues-offer-${useId().replace(/:/g, '')}`;
  const list = useKeptList(deps.list);
  const excludeKey = exclude.join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: the targets follow which homes are excluded (`excludeKey`), not each new array.
  const targets = useMemo(() => homeIssueTargets(list, exclude), [list, excludeKey]);
  const owner = list?.record.userHandle ?? null;
  const on = useSyncExternalStore(
    deps.choice.subscribe,
    () => (owner ? deps.choice.get(owner) : false),
    () => false,
  );
  const [states, setStates] = useState<ReadonlyMap<string, HomeIssueState>>(new Map());
  const running = useRef<{ box: string; stop: AbortController } | null>(null);
  const setState = useCallback(
    (box: string, state: HomeIssueState) =>
      setStates((cur) => {
        const next = new Map(cur);
        next.set(box, state);
        return next;
      }),
    [],
  );

  // A check stops with the Inbox: nothing is read while it doesn't show.
  useEffect(() => () => running.current?.stop.abort(), []);
  // A home no longer in the list (signed out, removed, shown by the other overview) shows nothing it said, and its
  // check stops.
  const targetKey = targets.map((x) => x.box).join('\n');
  // biome-ignore lint/correctness/useExhaustiveDependencies: follows which homes there are (`targetKey`).
  useEffect(() => {
    const boxes = new Set(targets.map((x) => x.box));
    if (running.current && !boxes.has(running.current.box)) running.current.stop.abort();
    setStates((cur) => {
      if ([...cur.keys()].every((box) => boxes.has(box))) return cur;
      return new Map([...cur].filter(([box]) => boxes.has(box)));
    });
  }, [targetKey]);
  // Turned off (here or in another tab): what it showed goes.
  useEffect(() => {
    if (on) return;
    running.current?.stop.abort();
    setStates((cur) => (cur.size === 0 ? cur : new Map()));
  }, [on]);

  const check = useCallback(
    async (target: HomeIssueTarget) => {
      if (running.current || !list || !deps.rpId) return;
      const stop = new AbortController();
      running.current = { box: target.box, stop };
      setState(target.box, { kind: 'checking', asking: false });
      const sign = homeIssueSigner(deps.platform, list.record.credentialId, deps.rpId);
      let read: HomeInboxRead;
      try {
        read = await deps.read({
          box: target.box,
          reach: target.reach,
          openRoute: deps.openRoute,
          signal: stop.signal,
          sign: (request) => {
            if (!stop.signal.aborted) setState(target.box, { kind: 'checking', asking: true });
            return sign(request);
          },
        });
      } catch {
        read = { kind: 'unreachable' };
      } finally {
        if (running.current?.stop === stop) running.current = null;
      }
      if (stop.signal.aborted) return;
      // Only the home asked may answer for itself.
      if (read.kind === 'summary' && read.box !== target.box) read = { kind: 'malformed' };
      setState(target.box, homeIssueStateOf(read));
    },
    [deps, list, setState],
  );

  if (!list || !owner || !deps.rpId || targets.length === 0) return null;

  if (!on) {
    return (
      <p className={cx(styles.unchecked, own.offer)} data-home-issues="off">
        <span id={offerId}>{t('homeIssues.offer')}</span>
        <button
          type="button"
          className={cx(styles.btn, styles.quiet)}
          aria-describedby={offerId}
          onClick={() => deps.choice.set(owner, true)}
        >
          {t('homeIssues.turnOn')}
        </button>
      </p>
    );
  }

  // One check at a time: the person touches one passkey prompt at once.
  const busy = [...states].find(([, s]) => s.kind === 'checking')?.[0] ?? null;
  return (
    <HomeIssuesCard
      targets={targets}
      states={states}
      busy={busy}
      known={known}
      locale={locale}
      t={t}
      tp={tp}
      onCheck={(target) => void check(target)}
      onOpen={onOpen}
      onTurnOff={() => deps.choice.set(owner, false)}
    />
  );
}

type Words = ReturnType<typeof useWebI18n>;

function HomeIssuesCard({
  targets,
  states,
  busy,
  known,
  locale,
  t,
  tp,
  onCheck,
  onOpen,
  onTurnOff,
}: {
  targets: readonly HomeIssueTarget[];
  states: ReadonlyMap<string, HomeIssueState>;
  busy: string | null;
  known: ReadonlyMap<string, string>;
  locale: string | undefined;
  t: Words['t'];
  tp: Words['tp'];
  onCheck: (target: HomeIssueTarget) => void;
  onOpen: (box: string, rest?: string) => void;
  onTurnOff: () => void;
}) {
  const id = `home-issues-${useId().replace(/:/g, '')}`;
  return (
    <section className={cx(home.card, styles.group)} aria-labelledby={id} data-home-issues="on">
      <header className={cx(styles.head, own.head)}>
        <h2 id={id}>{t('homeIssues.title')}</h2>
        <span className={styles.spacer} />
        <button
          type="button"
          className={cx(styles.btn, styles.quiet)}
          aria-describedby={id}
          onClick={onTurnOff}
        >
          {t('homeIssues.turnOff')}
        </button>
      </header>
      <p className={own.line}>{t('homeIssues.line')}</p>
      <div className={styles.rows}>
        {targets.map((target) => {
          const state = states.get(target.box) ?? IDLE;
          const name = state.kind === 'summary' && state.name ? state.name : nameOf(target.box, known);
          const rows =
            state.kind === 'summary' ? homeIssueRows({ box: target.box, name }, state.issues, locale) : [];
          return (
            <Fragment key={target.box}>
              <HomeLine
                target={target}
                name={name}
                state={state}
                count={rows.length}
                disabled={busy !== null && busy !== target.box}
                locale={locale}
                t={t}
                tp={tp}
                onCheck={onCheck}
                onOpen={onOpen}
              />
              {rows.map((row) => (
                <HomeIssueRowView key={row.key} row={row} onOpen={onOpen} />
              ))}
            </Fragment>
          );
        })}
      </div>
    </section>
  );
}

/** A home's own row: its name, how its check went, and Check (or Open, for a home that can't answer here). */
function HomeLine({
  target,
  name,
  state,
  count,
  disabled,
  locale,
  t,
  tp,
  onCheck,
  onOpen,
}: {
  target: HomeIssueTarget;
  name: string;
  state: HomeIssueState;
  count: number;
  disabled: boolean;
  locale: string | undefined;
  t: Words['t'];
  tp: Words['tp'];
  onCheck: (target: HomeIssueTarget) => void;
  onOpen: (box: string, rest?: string) => void;
}) {
  const headId = `home-issues-${target.box}`;
  const line =
    state.kind === 'idle'
      ? t('homeIssues.notChecked')
      : state.kind === 'checking'
        ? state.asking
          ? t('homeIssues.touch')
          : t('homeIssues.checking')
        : state.kind === 'summary'
          ? count > 0
            ? tp('homeIssues.some', count)
            : t('homeIssues.nothing')
          : state.kind === 'older'
            ? state.who === 'whombat'
              ? t('homeIssues.newer')
              : t('homeIssues.older')
            : state.kind === 'refused'
              ? t('homeIssues.refused')
              : t('homeIssues.unreachable');
  const href = homeBoxUrl(target.box);
  // What a screen reader says: the button's own words, then which home (“Check again, on Linden Lane”).
  const on = (words: string) =>
    interpolate(allWhombatsWords(locale).homes.rowOn, { label: words, home: name });
  const action =
    state.kind === 'older'
      ? t('homeIssues.open')
      : state.kind === 'checking'
        ? t('homeIssues.checking')
        : state.kind === 'summary'
          ? t('homeIssues.checkAgain')
          : t('homeIssues.check');
  const openHome = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpen(target.box);
  };
  return (
    <article
      className={styles.row}
      aria-labelledby={headId}
      data-home-issues-home={target.box}
      data-state={state.kind}
    >
      <div className={cx(styles.tile, own.houseTile)} aria-hidden="true">
        <WhombatLogo product="home" height={16} />
      </div>
      <div className={styles.text}>
        <h3 id={headId} className={styles.title}>
          {name}
        </h3>
        <p className={styles.body} role="status">
          {line}
        </p>
      </div>
      <div className={styles.actions}>
        {state.kind === 'older' ? (
          <a
            href={href}
            className={cx(styles.btn, own.linkButton)}
            aria-label={on(action)}
            onClick={openHome}
          >
            {action}
          </a>
        ) : (
          <button
            type="button"
            className={styles.btn}
            aria-label={on(action)}
            aria-busy={state.kind === 'checking' || undefined}
            disabled={disabled || state.kind === 'checking'}
            onClick={() => onCheck(target)}
          >
            {action}
          </button>
        )}
      </div>
    </article>
  );
}

const KIND_ICONS = {
  devices: TriangleAlert,
  joins: UserPlus,
  backup_late: HardDrive,
  paused: Pause,
} as const;

/** One issue in the Inbox's row look: its tile, its words, the home first on its line; its title opens the home's page. */
function HomeIssueRowView({
  row,
  onOpen,
}: {
  row: HomeIssueRow;
  onOpen: (box: string, rest?: string) => void;
}) {
  const path = row.kind === 'backup_late' ? '/settings?section=updates' : row.path;
  const headId = `need-${row.key.replace(/:/g, '-')}`;
  const open = (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    onOpen(row.box, path);
  };
  return (
    <article
      className={cx(styles.row, homesStyles.row)}
      aria-labelledby={headId}
      data-home-issue={row.kind}
      data-homebox={row.box}
      data-tone={row.tone === 'warn' ? 'warn' : undefined}
    >
      <div className={cx(styles.tile, row.tone === 'warn' && homesStyles.warnTile)} aria-hidden="true">
        <Icon icon={KIND_ICONS[row.kind]} size={16} />
      </div>
      <div className={styles.text}>
        <h3 id={headId} className={styles.title}>
          <a
            href={homeBoxUrl(row.box, path)}
            className={styles.titleLink}
            aria-label={row.label}
            title={row.hint}
            onClick={open}
          >
            {row.title}
          </a>
        </h3>
        {row.body ? <p className={styles.body}>{row.body}</p> : null}
        <p className={styles.meta}>
          <HomeTag name={row.home} />
        </p>
      </div>
    </article>
  );
}
