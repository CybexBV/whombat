/**
 * The move from Home Assistant on a Home box (`/homebox/<key>/migrate`; docs/decisions/home.md, its design reference
 * `docs/design-handoff/home-migrate/`): which Home Assistant, Bring in, rooms and devices, then Shadow or Take over;
 * Shadow as it goes and Take over are in HomeMigrateRun.tsx. Where it stands lives on the Home box, so any owner or admin
 * leaves it with Later and finds it there again. A member reads why it isn't theirs.
 */

import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  useHomeBringIn,
  useHomeCompareMap,
  useHomeDevices,
  useHomeMapping,
  useHomeOverview,
} from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeMigrateBringInView,
  type HomeMigrateIcon,
  type HomeMigratePickRow,
  type HomeMigratePickView,
  type HomeMigrateSplit,
  type HomeMigrateWords,
  homeBoxName,
  homeClearImportMayRun,
  homeClearImportSpoken,
  homeDiscoverySpoken,
  homeMigrateBringInView,
  homeMigrateCanPreviewTakeOver,
  homeMigrateGuessesView,
  homeMigrateHaAutomations,
  homeMigrateMatchView,
  homeMigrateMayChangeHa,
  homeMigrateMayRun,
  homeMigratePickView,
  homeMigrateProblemText,
  homeMigrateRoomsView,
  homeMigrateScoreless,
  homeMigrateScreen,
  homeMigrateTokenLine,
  homeMigrateWords,
  homeMigrationSpoken,
  homeMoveAiShown,
  homeMoveAiWaiting,
  homeMoveInBringInView,
  homeMoveInSourcesView,
  homeMoveInSpoken,
  type Migration,
  type MigrationStep,
} from '@whombat/client/home-box-app';
import {
  HomeAssistantConnectError,
  HomeHandOverError,
  type HomeMigrateWhombat,
  useHomeAssistantConnect,
  useHomeDevicePlace,
  useHomeHaCandidates,
  useHomeHandOver,
  useHomeImportReview,
  useHomeMigration,
  useHomeMigrationSet,
  useHomeMoveAi,
  useHomeMoveAiProposals,
  useHomeMoveRestart,
  useHomePlace,
  useHomeReviewCheck,
} from '@whombat/client/home-box-app/react';
import {
  ArrowLeftRight,
  BatteryFull,
  Cable,
  Check,
  CircleHelp,
  Droplet,
  Ear,
  GitCompareArrows,
  GitMerge,
  Home as HomeIcon,
  Info,
  KeyRound,
  Layers,
  Lightbulb,
  type LucideIcon,
  Plug,
  RefreshCw,
  Sparkle,
  Sparkles,
  Thermometer,
  TriangleAlert,
  Zap,
} from 'lucide-react';
import { type KeyboardEvent, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import hb from '../homeBox/HomeBox.module.css';
import { ImportOperationsNote } from '../homeBox/HomeOperationReview';
import { WhombatMark } from '../unified/WhombatMark';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import { ClearImport } from './HomeClearImport';
import m from './HomeMigrate.module.css';
import { Chip, type Ctx, Frame, HaMark, RestartConfirm, StepsHead, WizFoot } from './HomeMigrateBits';
import { MoveInShadowScreen, ShadowScreen, TakeOverScreen } from './HomeMigrateRun';
import { SortStep } from './HomeMigrateSort';
import sortCss from './HomeMigrateSort.module.css';
import {
  LIVE,
  MoveInReadProblem,
  type MoveInSource,
  MoveInSources,
  MoveInStarts,
  sameSource,
  useMoveInFolder,
} from './HomeMoveIn';
import x from './HomeMoveIn.module.css';
import { MoveInEntry, MoveInStatus } from './HomeMoveInStatus';

const ICONS: Record<HomeMigrateIcon, LucideIcon> = {
  cable: Cable,
  plug: Plug,
  battery: BatteryFull,
  zap: Zap,
  drop: Droplet,
  help: CircleHelp,
  alert: TriangleAlert,
  sparkles: Sparkles,
  swap: ArrowLeftRight,
  ear: Ear,
  check: Check,
};

/** A sentence with one part set apart in mono (an address). */
function Split({ s }: { s: HomeMigrateSplit }) {
  return (
    <>
      {s.before}
      {s.hole ? <span className={m.mono}>{s.hole}</span> : null}
      {s.after}
    </>
  );
}

export function HomeMigratePage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return <Migrate here={here} />;
}

function Migrate({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const w = useMemo(() => homeMigrateWords(tag), [tag]);
  const placeSpoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const timeZone = useHomePlace(here.app, placeSpoken).data?.timeZone;
  const o = useMemo<HomeViewOptions>(
    () => (timeZone ? { locale: tag, timeZone } : { locale: tag }),
    [tag, timeZone],
  );
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as MigrateSearch;
  const home = homeBoxName(here.entry);
  const can = homeMigrateMayRun(here.role);
  const spoken = homeMigrationSpoken(here.version);
  const migration = useHomeMigration(here.app, can && spoken);
  // Sort it out, Home's AI answering the move's questions, is step 3 of 5 for owners and admins from Home API 2.14.
  const sort = can && spoken && homeMoveAiShown(here.version, here.role);
  const later = () => void navigate({ to: here.base as never });
  const ctx: Ctx = { here, home, o, w, later, sort };
  const picked = () =>
    void navigate({ to: `${here.base}/migrate` as never, search: {} as never, replace: true });
  const toSort = () =>
    void navigate({ to: `${here.base}/migrate` as never, search: { sort: true } as never });
  // The familiar move-in (Home API 2.22): the start screens right after Bring in, where each thing stands, and Bring in
  // or the guesses again from there.
  const moveIn = spoken && homeMoveInSpoken(here.version);
  const go = (next: MigrateSearch, replace = false) =>
    void navigate({ to: `${here.base}/migrate` as never, search: next as never, replace });
  // The URL owns a preview. Back closes it without changing the box's actual takeover state.
  const previewTakeOver = () => go({ take: true });
  const toStarts = () => go({ starts: true }, true);
  // After the start screens: Home's AI next when it is a step here (with Home Assistant's dashboards alone ticked to
  // improve them), else Rooms and devices.
  const afterStarts = (improve: boolean) =>
    sort ? go(improve ? { sort: true, improve: true } : { sort: true }) : picked();

  if (!can || !spoken)
    return (
      <Frame>
        <p className={m.kick}>
          <HaMark size={14} />
          {w.kick}
        </p>
        <section className={cx(m.card, m.notice)} data-home-migrate="not-yours">
          {fillWords(can ? w.older : w.member, { home })}
        </section>
      </Frame>
    );
  if (search.clear && homeClearImportSpoken(here.version) && homeClearImportMayRun(here.role))
    return <ClearImport key={here.box} ctx={ctx} done={picked} />;
  const data = migration.data;
  if (!data) return <Frame>{null}</Frame>;
  const screen = homeMigrateScreen(data);
  if (moveIn && search.restart && data.state !== 'not_started')
    return (
      <Restart
        key={here.box}
        ctx={ctx}
        migration={data}
        done={picked}
        cancel={() => void navigate({ to: `${here.base}/settings` as never, replace: true })}
      />
    );
  if (moveIn && search.status)
    return (
      <Frame wide>
        <MoveInStatus ctx={{ ...ctx, after: true }} onBack={picked} />
      </Frame>
    );
  if (moveIn && search.starts && screen !== 'home_assistant')
    return (
      <Frame>
        <MoveInStarts ctx={ctx} onNext={afterStarts} />
      </Frame>
    );
  if (moveIn && search.bring && screen !== 'home_assistant')
    return (
      <Frame>
        <BringInStep
          ctx={{ ...ctx, after: true }}
          m={data}
          onSort={toSort}
          onBrought={toStarts}
          again={{ done: () => go({ status: true }, true), back: () => go({ status: true }, true) }}
        />
      </Frame>
    );
  if (moveIn && search.review && screen !== 'home_assistant')
    return (
      <Frame>
        <RoomsStep ctx={{ ...ctx, after: true }} onSort={toSort} onDone={() => go({ status: true }, true)} />
      </Frame>
    );
  const showTakeOver =
    screen === 'take_over' || (search.take && homeMigrateCanPreviewTakeOver(screen, data.takeOver, moveIn));
  // Change in Settings: another Home Assistant, then back to where the move stands; never while Home runs part of
  // the home, since Hand back must reach the Home Assistant it took over from.
  if (search.pick && screen !== 'home_assistant' && homeMigrateMayChangeHa(data))
    return (
      <Frame>
        <PickStep ctx={ctx} m={data} onPicked={picked} />
      </Frame>
    );
  // Sort it out opens from Bring in's Continue, Rooms' Back, its notice or a link; the Home box's own step stays
  // Rooms and devices meanwhile, so leaving it there changes nothing.
  if (sort && search.sort && (!showTakeOver || moveIn) && screen !== 'home_assistant')
    return (
      <Frame wide>
        <SortStep
          ctx={showTakeOver || screen === 'shadow' || screen === 'choose' ? { ...ctx, after: true } : ctx}
          m={data}
          onNext={picked}
          {...(moveIn && search.improve ? { parts: ['dashboards'] as const } : {})}
        />
      </Frame>
    );
  return (
    <Frame>
      {showTakeOver ? (
        <TakeOverScreen ctx={ctx} m={data} onHandedBack={picked} />
      ) : screen === 'shadow' ? (
        // From 2.22, and wherever Shadow needs no good days, it only pauses control: no score, no week, no wait.
        moveIn || homeMigrateScoreless(data.shadow) ? (
          <MoveInShadowScreen ctx={ctx} m={data} onTakeOver={previewTakeOver} onSort={toSort} />
        ) : (
          <ShadowScreen ctx={ctx} m={data} onTakeOver={previewTakeOver} onSort={toSort} />
        )
      ) : (
        <Wizard
          ctx={ctx}
          m={data}
          step={screen}
          onSort={toSort}
          onTakeOver={previewTakeOver}
          onBrought={moveIn ? toStarts : null}
          moveIn={moveIn}
        />
      )}
      {/* Below the screen, so the move's own pages keep their place; only once the home is brought in. */}
      {moveIn &&
      data.takeOver &&
      (showTakeOver || screen === 'shadow' || screen === 'choose' || screen === 'rooms') ? (
        <div className={m.body}>
          <MoveInEntry
            ctx={ctx}
            onStatus={() => go({ status: true })}
            onStarts={() => go({ starts: true })}
            onLedger={() => go({ status: true, ledger: true })}
            onEntities={() => go({ status: true, entities: true })}
          />
        </div>
      ) : null}
    </Frame>
  );
}

/** The move page's search: where in the move to open (`routes.tsx` keeps only these). */
interface MigrateSearch {
  restart?: true;
  clear?: true;
  take?: true;
  pick?: true;
  sort?: true;
  /** 2.22: the start screens, after Bring in or from where the move stands. */
  starts?: true;
  /** 2.22: where each thing stands; with `ledger` (2.24) its automations, with `entities` (2.27) its entries. */
  status?: true;
  ledger?: true;
  entities?: true;
  /** 2.22: Bring in again, from where each thing stands. */
  bring?: true;
  /** 2.22: Bring in's guesses, from where each thing stands. */
  review?: true;
  /** 2.22: Home's AI after Improve it with AI, Home Assistant's dashboards alone ticked. */
  improve?: true;
}

/* The wizard's four steps --------------------------------------------------------------------------------------- */

function Wizard({
  ctx,
  m: mig,
  step,
  onSort,
  onTakeOver,
  onBrought,
  moveIn,
}: {
  ctx: Ctx;
  m: Migration;
  step: MigrationStep;
  onSort: () => void;
  onTakeOver: () => void;
  /** 2.22: after Bring in, the start screens; null on an older Home box. */
  onBrought: (() => void) | null;
  /** The Home box speaks 2.22: Shadow has no score and nothing to wait for. */
  moveIn: boolean;
}) {
  switch (step) {
    case 'home_assistant':
      return <PickStep ctx={ctx} m={mig} />;
    case 'bring_in':
      return <BringInStep ctx={ctx} m={mig} onSort={onSort} onBrought={onBrought} />;
    case 'rooms':
      return <RoomsStep ctx={ctx} onSort={onSort} />;
    default:
      return <ChooseStep ctx={ctx} m={mig} onTakeOver={onTakeOver} moveIn={moveIn} />;
  }
}

function WizHead({ ctx, step, title, lead }: { ctx: Ctx; step: MigrationStep; title: string; lead: string }) {
  return <StepsHead ctx={ctx} step={step} title={title} lead={lead} />;
}

/* Step 1: which Home Assistant --------------------------------------------------------------------------------- */

/** How often the page asks the app to keep its sessions with the person's Whombats open while step 1 shows. */
const HOLD_WHOMBATS_MS = 20_000;

/**
 * Step 1: the Home Assistants the person's own Whombats reach, each tested live, and the Whombat that reaches the one
 * picked makes the Home box a token of its own. Without a Whombat that reaches one, or when the person would rather,
 * they give the Home box an address and a token themselves.
 */
function PickStep({ ctx, m: mig, onPicked }: { ctx: Ctx; m: Migration; onPicked?: () => void }) {
  const { here, home, o } = ctx;
  const hub = here.hub;
  const whombats = useSyncExternalStore(hub.subscribe, hub.haWhombats, hub.haWhombats);
  const looking = useSyncExternalStore(hub.subscribe, hub.haLooking, hub.haLooking);
  useEffect(() => {
    hub.holdWhombats();
    const timer = setInterval(() => hub.holdWhombats(), HOLD_WHOMBATS_MS);
    return () => clearInterval(timer);
  }, [hub]);
  const { answers, again, testing } = useHomeHaCandidates(whombats);
  const view = homeMigratePickView(answers, home, o);
  const [own, setOwn] = useState(false);
  const asking = testing || (looking && view.rows.length === 0);
  const listed = view.rows.length > 0 || asking;
  if (listed && !own)
    return (
      <PickFromWhombats
        ctx={ctx}
        m={mig}
        whombats={whombats}
        view={view}
        testing={asking}
        again={again}
        onOwn={() => setOwn(true)}
        {...(onPicked && { onPicked })}
      />
    );
  return (
    <PickDirect
      ctx={ctx}
      m={mig}
      none={whombats.length > 0 && !asking && view.rows.length === 0 ? view.none : null}
      onWhombats={view.rows.length > 0 ? () => setOwn(false) : null}
      {...(onPicked && { onPicked })}
    />
  );
}

function PickFromWhombats({
  ctx,
  m: mig,
  whombats,
  view,
  testing,
  again,
  onOwn,
  onPicked,
}: {
  ctx: Ctx;
  m: Migration;
  whombats: readonly HomeMigrateWhombat[];
  view: HomeMigratePickView;
  testing: boolean;
  again: () => void;
  onOwn: () => void;
  onPicked?: () => void;
}) {
  const { here, home, o, w } = ctx;
  const toast = useToast();
  const [picked, setPicked] = useState<string | null>(null);
  const chosen =
    view.rows.find((r) => r.key === picked && r.state === 'works') ??
    view.rows.find((r) => r.key === view.first);
  const handOver = useHomeHandOver(here.app, here.box, home, whombats);
  const set = useHomeMigrationSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);
  const listRef = useRef<HTMLDivElement>(null);

  const go = () => {
    if (!chosen) return;
    setProblem(null);
    // The Home box already reads this Home Assistant with a token of its own: no second token.
    if (mig.homeAssistant && (mig.homeAssistant.ha ?? mig.homeAssistant.url) === (chosen.ha ?? chosen.url)) {
      if (onPicked) return onPicked();
      set.mutate(
        { do: 'step', step: 'bring_in' },
        { onError: (e) => toast.show(homeMigrateProblemText(e, o)) },
      );
      return;
    }
    const via = chosen.via.find((v) => v.works) ?? chosen.via[0];
    if (!via) return;
    handOver.mutate(
      { via, ha: chosen.ha },
      {
        onSuccess: () => onPicked?.(),
        onError: (e) =>
          setProblem(
            e instanceof HomeHandOverError && e.step === 'set'
              ? w.pick.setFailed
              : fillWords(w.pick.handOverFailed, { whombat: via.whombat }),
          ),
      },
    );
  };

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    const usable = view.rows.filter((r) => r.state === 'works');
    if (!usable.length || !chosen) return;
    e.preventDefault();
    const at = usable.findIndex((r) => r.key === chosen.key);
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    const next = usable[(at + step + usable.length) % usable.length];
    if (!next) return;
    setPicked(next.key);
    listRef.current?.querySelector<HTMLElement>(`[data-home-migrate-ha="${CSS.escape(next.key)}"]`)?.focus();
  };

  return (
    <div data-home-migrate-step="home_assistant">
      <WizHead ctx={ctx} step="home_assistant" title={view.title} lead={view.lead} />
      <div className={m.body}>
        <section className={m.card}>
          <div className={cx(m.ch, m.chWrap)}>
            <div>
              <h3>{view.list}</h3>
              {view.tested ? <small>{view.tested}</small> : testing ? <small>{w.pick.testing}</small> : null}
            </div>
            <button
              type="button"
              className={cx(m.btn, m.sm, m.ghost, m.chAside)}
              onClick={onOwn}
              data-home-migrate-direct=""
            >
              {w.pick.directOwn}
            </button>
          </div>
          <div role="radiogroup" aria-label={view.list} ref={listRef} onKeyDown={onKey}>
            {view.rows.map((r, i) => (
              <PickRow
                key={r.key}
                r={r}
                first={i === 0}
                checked={chosen?.key === r.key}
                onPick={() => r.state === 'works' && setPicked(r.key)}
                w={w}
              />
            ))}
            {view.rows.length === 0 && testing ? (
              <div className={cx(m.lr, m.lrFirst)}>
                <Chip tone="plain" busy>
                  {w.pick.testing}
                </Chip>
              </div>
            ) : null}
          </div>
          <div className={m.belowlist}>
            <span>{view.notHere}</span>
            <button
              type="button"
              className={cx(m.btn, m.sm)}
              onClick={again}
              disabled={testing}
              data-home-migrate-test-again=""
            >
              <Icon icon={RefreshCw} size={15} />
              {view.testAgain}
            </button>
          </div>
        </section>
        {chosen ? (
          <section className={cx(m.card, m.lkline)}>
            <span className={m.ic}>
              <Icon icon={KeyRound} size={18} />
            </span>
            <div className={m.tx}>
              <b>{w.pick.tokenTitle}</b>
              <p>{homeMigrateTokenLine(chosen, home, o)}</p>
            </div>
          </section>
        ) : null}
        {problem ? (
          <p className={m.problem} role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <WizFoot
        ctx={ctx}
        step="home_assistant"
        primary={{ label: handOver.isPending ? w.pick.handingOver : w.continue, onClick: go }}
        busy={handOver.isPending || set.isPending}
        disabled={!chosen}
      />
    </div>
  );
}

function PickRow({
  r,
  first,
  checked,
  onPick,
  w,
}: {
  r: HomeMigratePickRow;
  first: boolean;
  checked: boolean;
  onPick: () => void;
  w: HomeMigrateWords;
}) {
  const usable = r.state === 'works';
  const lead = r.via[0];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a radio row with its own layout, as the reference draws it
    <div
      className={cx(m.pk, first && m.pkFirst)}
      role="radio"
      aria-checked={checked}
      aria-disabled={!usable || undefined}
      tabIndex={checked ? 0 : -1}
      onClick={onPick}
      onKeyDown={(e) => {
        if (e.key === ' ' || e.key === 'Enter') {
          e.preventDefault();
          onPick();
        }
      }}
      data-home-migrate-ha={r.key}
      data-home-migrate-ha-state={r.state}
    >
      <span className={m.rd} aria-hidden="true" />
      <span className={m.haMark}>
        <HaMark size={24} />
      </span>
      <div className={m.nm}>
        <b>{r.name}</b>
        <small>
          <Split s={r.at} />
        </small>
        <span className={m.via}>
          {lead ? <WhombatMark name={lead.whombat} small /> : null}
          {r.through}
        </span>
      </div>
      {r.state === 'testing' ? (
        <div className={m.test}>
          <Chip tone="plain" busy>
            {w.pick.testing}
          </Chip>
        </div>
      ) : (
        <div className={cx(m.test, !usable && m.testWarn)}>
          <Chip tone={usable ? 'ok' : 'warn'}>{r.chip}</Chip>
          <span>{r.line}</span>
        </div>
      )}
    </div>
  );
}

/** The Home box connects to Home Assistant with an address and an administrator's token the person gives it. */
function PickDirect({
  ctx,
  m: mig,
  none,
  onWhombats,
  onPicked,
}: {
  ctx: Ctx;
  m: Migration;
  /** Why the list isn't there: none of the person's Whombats reaches a Home Assistant; null when none was asked. */
  none: string | null;
  /** Back to the Home Assistants the person's Whombats reach; null when they reach none. */
  onWhombats: (() => void) | null;
  onPicked?: () => void;
}) {
  const { here, home, o, w } = ctx;
  const toast = useToast();
  const id = useId();
  const [url, setUrl] = useState(mig.homeAssistant?.url ?? '');
  const [token, setToken] = useState('');
  const connect = useHomeAssistantConnect(here.app, home);
  const set = useHomeMigrationSet(here.app);
  const [problem, setProblem] = useState<string | null>(null);

  const trimmedUrl = url.trim();
  const trimmedToken = token.trim();
  const keepingExisting = Boolean(
    mig.homeAssistant && trimmedUrl === mig.homeAssistant.url && trimmedToken === '',
  );

  const go = () => {
    setProblem(null);
    if (keepingExisting) {
      if (onPicked) return onPicked();
      set.mutate(
        { do: 'step', step: 'bring_in' },
        { onError: (e) => toast.show(homeMigrateProblemText(e, o)) },
      );
      return;
    }
    if (!/^https?:\/\/\S+$/i.test(trimmedUrl)) {
      setProblem(w.pick.directInvalidUrl);
      return;
    }
    if (trimmedToken.length < 16) {
      setProblem(w.pick.directShortToken);
      return;
    }
    connect.mutate(
      { url: trimmedUrl, token: trimmedToken },
      {
        onSuccess: () => onPicked?.(),
        onError: (e) => {
          if (e instanceof HomeAssistantConnectError) {
            if (e.problem === 'unreachable') return setProblem(w.pick.directUnreachable);
            if (e.problem === 'refused') return setProblem(w.pick.directRefused);
            if (e.problem === 'not_admin') return setProblem(w.pick.directNotAdmin);
          }
          setProblem(w.pick.setFailed);
        },
      },
    );
  };

  return (
    <div data-home-migrate-step="home_assistant">
      <WizHead
        ctx={ctx}
        step="home_assistant"
        title={fillWords(w.pick.h1, { home })}
        lead={w.pick.directLead}
      />
      <div className={m.body}>
        <section className={m.card}>
          <div style={{ padding: 20, display: 'flex', flexDirection: 'column', gap: 16 }}>
            {none ? (
              <p className={hb.dialogStatus} data-home-migrate-none="">
                {none}
              </p>
            ) : null}
            {mig.homeAssistant ? (
              <p className={hb.dialogStatus} data-home-migrate-current-ha="">
                {fillWords(w.pick.directCurrent, { address: mig.homeAssistant.url })}
              </p>
            ) : null}
            <div className={hb.field}>
              <label className={hb.fieldLabel} htmlFor={`${id}-url`}>
                {w.pick.directUrl}
              </label>
              <Input
                id={`${id}-url`}
                value={url}
                placeholder={w.pick.directUrlPlaceholder}
                autoComplete="off"
                spellCheck={false}
                onChange={(e) => {
                  setUrl(e.target.value);
                  if (problem) setProblem(null);
                }}
                data-home-migrate-ha-url=""
              />
            </div>
            <div className={hb.field}>
              <label className={hb.fieldLabel} htmlFor={`${id}-token`}>
                {w.pick.directToken}
              </label>
              <Input
                id={`${id}-token`}
                type="password"
                value={token}
                autoComplete="off"
                spellCheck={false}
                aria-describedby={`${id}-token-hint`}
                onChange={(e) => {
                  setToken(e.target.value);
                  if (problem) setProblem(null);
                }}
                data-home-migrate-ha-token=""
              />
              <span className={hb.fieldHint} id={`${id}-token-hint`}>
                {w.pick.directTokenHint}
              </span>
            </div>
          </div>
        </section>
        {onWhombats ? (
          <div>
            <button
              type="button"
              className={cx(m.btn, m.sm, m.ghost)}
              onClick={onWhombats}
              data-home-migrate-from-whombats=""
            >
              {w.pick.fromWhombats}
            </button>
          </div>
        ) : null}
        {problem ? (
          <p className={m.problem} role="alert">
            {problem}
          </p>
        ) : null}
      </div>
      <WizFoot
        ctx={ctx}
        step="home_assistant"
        primary={{ label: connect.isPending ? w.pick.directChecking : w.continue, onClick: go }}
        busy={connect.isPending || set.isPending}
        disabled={!keepingExisting && (!trimmedUrl || !trimmedToken)}
      />
    </div>
  );
}

/* Step 2: Bring in ---------------------------------------------------------------------------------------------- */

/**
 * Step 2: Bring in, read from the Home box's own connection as the step opens. On a Home box at 2.22 the person may read
 * Home Assistant's folder through one of their Whombats too, alone or with the connection in one preview; when both
 * can't go, the one that can is offered, never read by itself. `onBrought` (2.22) opens the start screens next.
 */
function BringInStep({
  ctx,
  m: mig,
  onSort,
  onBrought,
  again,
}: {
  ctx: Ctx;
  m: Migration;
  onSort: () => void;
  onBrought: (() => void) | null;
  /**
   * 2.22: Bring in again from where each thing stands, past this step: the move's own step is left as it is, `done`
   * follows Bring in and `back` returns.
   */
  again?: { done: () => void; back: () => void };
}) {
  const { here, o, w } = ctx;
  const toast = useToast();
  const { preview, commit } = useHomeBringIn(here.api, null);
  const set = useHomeMigrationSet(here.app);
  const folder = useMoveInFolder(here, mig, onBrought !== null);
  const [pick, setPick] = useState<MoveInSource>(LIVE);
  const [from, setFrom] = useState<MoveInSource>(LIVE);
  const live = preview.mutate;
  const { stop } = folder;
  const readFrom = (source: MoveInSource) => {
    setFrom(source);
    setPick(source);
    commit.reset();
    if (source.kind === 'live') {
      stop();
      live({ kind: 'home_assistant' });
      return;
    }
    const c = folder.choices.find((f) => f.key === source.key && f.ready);
    if (!c) return;
    preview.reset();
    folder.read.mutate({ device: c.device, connection: c.connection, combines: source.both });
  };
  // Opening the step reads Home Assistant at once: reading changes nothing there.
  useEffect(() => {
    live({ kind: 'home_assistant' });
  }, [live]);
  const fromFolder = from.kind === 'folder';
  const choice = fromFolder ? folder.choices.find((c) => c.key === from.key) : undefined;
  const shown = fromFolder ? folder.read.data : preview.data;
  const reading = preview.isPending || folder.read.isPending;
  const asRead = shown
    ? homeMigrateBringInView(shown as Parameters<typeof homeMigrateBringInView>[0], o)
    : null;
  // With the start screens next (2.22), dashboards aren't what stays behind in Home Assistant.
  const view: HomeMigrateBringInView | null = asRead && onBrought ? homeMoveInBringInView(asRead, o) : asRead;
  const sources = onBrought && shown ? homeMoveInSourcesView(shown as never, o) : null;
  // What it read: the values and, from 2.22, which sources it read them from.
  const readLine =
    view && sources && shown
      ? `${w.bringIn.values((shown as { values: number }).values)} · ${sources.sub}`
      : (view?.read ?? '');
  // The Home box's next step is Rooms and devices; at 2.22 the start screens come first, then where Sort it out is a
  // step, it shows.
  const next = () =>
    again
      ? again.done()
      : set.mutate(
          { do: 'step', step: 'rooms' },
          {
            onSuccess: onBrought ?? (ctx.sort ? onSort : undefined),
            onError: (e) => toast.show(homeMigrateProblemText(e, o)),
          },
        );
  const bring = () => {
    if (!shown || !sameSource(pick, from)) return;
    if (!view?.submit || (commit.isSuccess && commit.variables === shown.preview)) return next();
    commit.mutate(shown.preview as Parameters<typeof commit.mutate>[0], {
      onSuccess: next,
      onError: (e) => toast.show(homeMigrateProblemText(e, o)),
    });
  };
  const offer = onBrought !== null && folder.choices.length > 0;
  return (
    <div data-home-migrate-step="bring_in">
      <WizHead ctx={ctx} step="bring_in" title={w.bringIn.h1} lead={w.bringIn.lead} />
      <div className={m.body}>
        <section className={m.card} aria-busy={reading || undefined}>
          {view ? (
            <>
              <div className={m.biHead}>
                <div>
                  <h2>{view.title}</h2>
                  <p>{readLine}</p>
                  {sources && sources.lines.length > 0 ? (
                    <ul className={x.lines} data-home-move-in-from-files="">
                      {sources.lines.map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  ) : null}
                </div>
                <button
                  type="button"
                  className={cx(m.btn, m.sm)}
                  onClick={() => readFrom(from)}
                  disabled={reading || commit.isPending}
                  data-home-migrate-read-again=""
                >
                  <Icon icon={RefreshCw} size={15} />
                  {w.bringIn.readAgain}
                </button>
              </div>
              {view.groups.map((g) => (
                <div key={g.key} data-home-migrate-group={g.key}>
                  <div className={m.grp}>{g.label}</div>
                  {g.rows.map((r) => (
                    <div key={r.key} className={cx(m.lr, g.quiet && m.lrQuiet)}>
                      {r.icon ? (
                        <span className={cx(m.gl, r.tone === 'warn' && m.glWarn, r.tone === 'ok' && m.glOk)}>
                          <Icon icon={ICONS[r.icon]} size={16} />
                        </span>
                      ) : null}
                      <div className={m.tx}>
                        <b>{r.title}</b>
                        <small>
                          {r.lines.map((l, i) => (
                            <span key={l}>
                              {i > 0 ? <br /> : null}
                              {l}
                            </span>
                          ))}
                          {r.mono ? (
                            <>
                              <br />
                              <Split s={r.mono} />
                            </>
                          ) : null}
                        </small>
                      </div>
                      {r.count ? <span className={m.n}>{r.count}</span> : null}
                    </div>
                  ))}
                </div>
              ))}
              <ImportOperationsNote answer={shown} locale={o.locale ?? null} />
            </>
          ) : (
            <div className={cx(m.lr, m.lrFirst)}>
              {fromFolder && folder.read.isError ? (
                <MoveInReadProblem
                  folder={folder}
                  choice={choice}
                  onLive={() => readFrom(LIVE)}
                  onFolderAlone={() => from.kind === 'folder' && readFrom({ ...from, both: false })}
                />
              ) : !fromFolder && preview.isError ? (
                <>
                  <span className={cx(m.tx, m.problem)}>{w.bringIn.readFailed}</span>
                  <button type="button" className={cx(m.btn, m.sm)} onClick={() => readFrom(from)}>
                    <Icon icon={RefreshCw} size={15} />
                    {w.bringIn.readAgain}
                  </button>
                </>
              ) : (
                <Chip tone="plain" busy>
                  {w.bringIn.reading}
                </Chip>
              )}
            </div>
          )}
        </section>
        {offer ? (
          <MoveInSources
            folder={folder}
            pick={pick}
            onPick={setPick}
            onRead={() => readFrom(pick)}
            reading={reading || commit.isPending}
          />
        ) : null}
      </div>
      <WizFoot
        ctx={ctx}
        step="bring_in"
        primary={
          view
            ? {
                label: commit.isPending ? w.bringIn.bringing : (view.submit ?? w.continue),
                onClick: bring,
              }
            : null
        }
        note={view ? (view.submit ? view.until : view.nothingNew) : null}
        busy={commit.isPending || set.isPending}
        disabled={!sameSource(pick, from)}
        {...(again ? { onBack: again.back } : {})}
      />
    </div>
  );
}

/* Step 3: rooms and devices ------------------------------------------------------------------------------------- */

const GUESS_ICONS = {
  room: Lightbulb,
  floor: Layers,
  merge: GitMerge,
  sensor: Thermometer,
  note: Info,
} as const;

/**
 * Step 3. `onDone` (2.22): opened to check Bring in's guesses from where each thing stands, past this step: Continue and
 * Back return there and the move's own step is left as it is.
 */
function RoomsStep({
  ctx,
  onSort,
  onDone,
  onBack,
}: {
  ctx: Ctx;
  onSort: () => void;
  onDone?: () => void;
  onBack?: () => void;
}) {
  const { here, o, w } = ctx;
  const toast = useToast();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const aiNote =
    ai.data?.state === 'running'
      ? { text: w.ai.workTitle, open: w.ai.workOpen, key: 'running' }
      : homeMoveAiWaiting(ai.data, proposals.data)
        ? { text: w.ai.done, open: w.ai.doneOpen, key: 'ready' }
        : null;
  const overview = useHomeOverview(here.api);
  const review = useHomeImportReview(here.app);
  const devices = useHomeDevices(here.api, { limit: 200 });
  const mapping = useHomeMapping(here.api, { unmapped: true });
  const check = useHomeReviewCheck(here.app);
  const place = useHomeDevicePlace(here.app);
  const map = useHomeCompareMap(here.api);
  const set = useHomeMigrationSet(here.app);
  const [changing, setChanging] = useState<string | null>(null);
  const you = here.state.phase === 'open' ? (here.state.you?.name ?? null) : null;
  const rows = useMemo(() => new Map((devices.data?.rows ?? []).map((d) => [d.id, d])), [devices.data]);
  const roomsView = overview.data ? homeMigrateRoomsView(overview.data, review.data ?? null, o) : null;
  const roomDevices = useMemo(() => {
    const out = new Map<string, number>();
    for (const f of overview.data?.floors ?? []) for (const r of f.rooms) out.set(r.id, r.devices);
    return out;
  }, [overview.data]);
  const guesses = review.data
    ? homeMigrateGuessesView(review.data, {
        ...o,
        you,
        where: (id) => {
          const d = rows.get(id);
          if (!d) return null;
          return { where: homeWhere(d.maker, d.where), noRoom: d.room === null };
        },
        devicesIn: (room) => roomDevices.get(room) ?? null,
      })
    : null;
  const page = mapping.data?.pages[0] ?? null;
  const match = page ? homeMigrateMatchView(page, page, o) : null;
  const fail = (e: unknown) => toast.show(homeMigrateProblemText(e, o));
  const allRooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ id: r.id, name: r.name, floor: f.name })),
  );

  return (
    <div data-home-migrate-step="rooms">
      <WizHead ctx={ctx} step="rooms" title={w.rooms.h1} lead={w.rooms.lead} />
      <div className={m.body}>
        {aiNote ? (
          <p className={sortCss.rnote} role="status" data-home-move-ai-note={aiNote.key}>
            <Icon icon={Sparkle} size={16} />
            <span>{aiNote.text}</span>
            <button
              type="button"
              className={cx(m.btn, m.sm, sortCss.go)}
              onClick={onSort}
              data-home-move-ai-open=""
            >
              {aiNote.open}
            </button>
          </p>
        ) : null}
        <div className={m.two}>
          <section className={m.card} data-home-migrate-rooms="">
            <div className={m.ch}>
              <span className={m.ic}>
                <Icon icon={HomeIcon} size={18} />
              </span>
              <div>
                <h3>{w.rooms.rooms}</h3>
                {roomsView ? <small>{roomsView.sub}</small> : null}
              </div>
            </div>
            {roomsView?.floors.map((f, fi) => (
              <div key={f.key}>
                <div className={cx(m.flr, fi === 0 && m.flrFirst)}>
                  <b>{f.name}</b>
                  <span>{f.line}</span>
                </div>
                {f.rooms.map((r) => (
                  <div key={r.room} className={m.rmrow}>
                    <span>{r.name}</span>
                    {r.guessed ? (
                      <span className={cx(m.chip, m.chipWarn)}>
                        <Icon icon={CircleHelp} size={14} />
                        {r.guessed}
                      </span>
                    ) : null}
                    <span className={m.rmCount}>{r.devices}</span>
                  </div>
                ))}
              </div>
            ))}
            <div style={{ height: 8 }} />
          </section>
          <div className={m.col}>
            <section className={m.card} data-home-migrate-guesses="">
              <div className={m.ch}>
                <span className={cx(m.ic, m.icWarn)}>
                  <Icon icon={CircleHelp} size={18} />
                </span>
                <div>
                  <h3>{w.rooms.guesses}</h3>
                  {guesses ? <small>{guesses.sub}</small> : null}
                </div>
              </div>
              {guesses?.empty ? (
                <div className={cx(m.lr, m.lrFirst)}>
                  <span className={m.tx}>
                    <small>{guesses.empty}</small>
                  </span>
                </div>
              ) : null}
              {guesses?.rows.map((g, i) => (
                <div key={g.item} className={cx(m.gs, i === 0 && m.gsFirst)} data-home-migrate-guess={g.item}>
                  <span className={cx(m.gl, g.checked && m.glOk)}>
                    <Icon icon={GUESS_ICONS[g.icon]} size={16} />
                  </span>
                  <div>
                    <b>{g.title}</b>
                    {g.what ? (
                      <small>
                        <Split s={g.what} />
                      </small>
                    ) : null}
                    <p className={m.says}>{g.says}</p>
                  </div>
                  <div className={m.ga}>
                    {g.checked ? (
                      <span className={m.done}>
                        <Icon icon={Check} size={15} />
                        {g.checked.text} {g.checked.small ? <small>{g.checked.small}</small> : null}
                      </span>
                    ) : g.actions === 'merge' ? (
                      <>
                        <button
                          type="button"
                          className={cx(m.btn, m.sm)}
                          disabled={check.isPending}
                          onClick={() => check.mutate({ item: g.item, answer: 'right' }, { onError: fail })}
                        >
                          {w.rooms.keepOne}
                        </button>
                        <button
                          type="button"
                          className={cx(m.btn, m.sm, m.ghost)}
                          disabled={check.isPending}
                          onClick={() =>
                            check.mutate({ item: g.item, answer: 'keep_apart' }, { onError: fail })
                          }
                        >
                          {w.rooms.keepApart}
                        </button>
                      </>
                    ) : changing === g.item && g.device ? (
                      <label className={m.via}>
                        {w.rooms.pickRoom}
                        <select
                          className={m.select}
                          defaultValue={g.room ?? ''}
                          disabled={place.isPending}
                          onChange={(e) => {
                            const room = e.target.value || null;
                            place.mutate(
                              { device: g.device as string, room, item: g.item },
                              { onSuccess: () => setChanging(null), onError: fail },
                            );
                          }}
                          data-home-migrate-room-pick=""
                        >
                          <option value="">{w.rooms.noRoom}</option>
                          {allRooms.map((r) => (
                            <option key={r.id} value={r.id}>
                              {r.name} · {r.floor}
                            </option>
                          ))}
                        </select>
                      </label>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={cx(m.btn, m.sm)}
                          disabled={check.isPending}
                          onClick={() => check.mutate({ item: g.item, answer: 'right' }, { onError: fail })}
                          data-home-migrate-right=""
                        >
                          <Icon icon={Check} size={15} />
                          {w.rooms.right}
                        </button>
                        {g.device ? (
                          <button
                            type="button"
                            className={cx(m.btn, m.sm, m.ghost)}
                            onClick={() => setChanging(g.item)}
                          >
                            {w.change}
                          </button>
                        ) : null}
                      </>
                    )}
                    {g.checked && g.device ? (
                      <button
                        type="button"
                        className={cx(m.btn, m.sm, m.ghost)}
                        onClick={() => setChanging(g.item)}
                      >
                        {w.change}
                      </button>
                    ) : null}
                  </div>
                </div>
              ))}
            </section>
            {match ? (
              <section className={m.card} data-home-migrate-match="">
                <div className={m.ch}>
                  <span className={m.ic}>
                    <Icon icon={GitCompareArrows} size={18} />
                  </span>
                  <div>
                    <h3>{w.rooms.match}</h3>
                    {homeMoveInSpoken(here.version) ? null : <small>{w.rooms.matchSub}</small>}
                  </div>
                </div>
                <div className={m.mstat}>
                  <div>
                    <b>{match.bringIn}</b>
                    <span>{w.rooms.mBringIn}</span>
                  </div>
                  <div className={m.mstatWarn}>
                    <b>{match.guess}</b>
                    <span>{w.rooms.mGuess}</span>
                  </div>
                  <div>
                    <b>{match.none}</b>
                    <span>{w.rooms.mNone}</span>
                  </div>
                </div>
                {match.suggestions.slice(0, 2).map((sg) => (
                  <div key={sg.value} className={m.lr}>
                    <div className={m.tx}>
                      <b>{sg.name}</b>
                      <small>
                        {sg.device} · <Split s={splitEntity(w.rooms.suggested, sg.entity)} />
                      </small>
                    </div>
                    <button
                      type="button"
                      className={cx(m.btn, m.sm)}
                      disabled={map.isPending}
                      onClick={() => map.mutate([{ value: sg.value, entity: sg.entity }], { onError: fail })}
                    >
                      {w.rooms.useIt}
                    </button>
                  </div>
                ))}
                {match.suggestions.length ? (
                  <div className={m.belowlist}>
                    <Link
                      to={`${here.base}/compare/setup` as never}
                      className={cx(m.btn, m.sm, m.ghost, m.belowLeft)}
                    >
                      {w.rooms.oneByOne}
                    </Link>
                    {match.allLabel ? (
                      <button
                        type="button"
                        className={cx(m.btn, m.sm)}
                        disabled={map.isPending}
                        onClick={() =>
                          map.mutate(
                            match.suggestions.map((sg) => ({ value: sg.value, entity: sg.entity })),
                            { onError: fail },
                          )
                        }
                      >
                        {match.allLabel}
                      </button>
                    ) : null}
                  </div>
                ) : null}
              </section>
            ) : null}
          </div>
        </div>
      </div>
      <WizFoot
        ctx={ctx}
        step="rooms"
        onBack={onBack ?? onDone ?? (ctx.sort ? onSort : undefined)}
        primary={{
          label: w.continue,
          onClick: onDone ?? (() => set.mutate({ do: 'step', step: 'choose' }, { onError: fail })),
        }}
        note={w.rooms.footNote}
        busy={set.isPending}
      />
    </div>
  );
}

/** `KNX 1/3/2`, `Shelly Plug S · 10.100.20.64`: where a device is, as Devices says it. */
function homeWhere(maker: string, where: string): string {
  const name = maker === 'knx' ? 'KNX' : maker.charAt(0).toUpperCase() + maker.slice(1);
  if (where.toLowerCase().startsWith(name.toLowerCase())) return where;
  return `${name} ${where}`;
}

function splitEntity(text: string, entity: string): HomeMigrateSplit {
  const at = text.indexOf('{entity}');
  if (at < 0) return { before: text, hole: '', after: '' };
  return { before: text.slice(0, at), hole: entity, after: text.slice(at + 8) };
}

/* Step 4: Shadow or Take over ----------------------------------------------------------------------------------- */

/**
 * Step 4. `moveIn` (2.22): Shadow is control paused with no score and no week to wait out, and Take over at once warns
 * only that Home switches the devices from its first step, since Shadow checks nothing either.
 */
function ChooseStep({
  ctx,
  m: mig,
  onTakeOver,
  moveIn,
}: {
  ctx: Ctx;
  m: Migration;
  onTakeOver: () => void;
  moveIn: boolean;
}) {
  const { here, o, w } = ctx;
  const { t } = useWebI18n();
  const toast = useToast();
  const set = useHomeMigrationSet(here.app);
  const automations = homeMigrateHaAutomations(mig);
  const li = (text: string) => (
    <li key={text}>
      <Icon icon={Check} size={16} />
      <span>{text}</span>
    </li>
  );
  return (
    <div data-home-migrate-step="choose">
      <WizHead ctx={ctx} step="choose" title={w.choose.h1} lead={w.choose.lead} />
      <div className={m.choice}>
        <section className={cx(m.card, m.opt, m.optRec)} data-home-migrate-option="shadow">
          <div className={m.oh}>
            <span className={m.ic}>
              <Icon icon={Ear} size={18} />
            </span>
            <h2>{w.choose.shadow}</h2>
            <Chip tone="plain">{w.choose.startHere}</Chip>
          </div>
          <p>{moveIn ? t('hmi.choose.shadowText') : w.choose.shadowText}</p>
          <ul>
            {li(w.choose.s1)}
            {li(w.choose.s2(automations ?? 0))}
            {li(moveIn ? t('hmi.choose.s3') : w.choose.s3)}
            {li(moveIn ? t('hmi.choose.s4') : w.choose.s4)}
          </ul>
          <div className={m.go}>
            <button
              type="button"
              className={cx(m.btn, m.lg, m.pri)}
              disabled={set.isPending}
              aria-busy={set.isPending || undefined}
              onClick={() =>
                set.mutate({ do: 'shadow' }, { onError: (e) => toast.show(homeMigrateProblemText(e, o)) })
              }
              data-home-migrate-start-shadow=""
            >
              {w.choose.startShadow}
            </button>
          </div>
        </section>
        <section className={cx(m.card, m.opt)} data-home-migrate-option="take_over">
          <div className={m.oh}>
            <span className={m.ic}>
              <Icon icon={ArrowLeftRight} size={18} />
            </span>
            <h2>{w.choose.take}</h2>
          </div>
          <p>{w.choose.takeText}</p>
          <ul>
            {[w.choose.t1, w.choose.t2, w.choose.t3].map((t, i) => (
              <li key={t}>
                <span className={m.nb}>{i + 1}</span>
                <span>{t}</span>
              </li>
            ))}
          </ul>
          <p className={cx(m.rnote, m.rnoteWarn)}>
            <Icon icon={TriangleAlert} size={15} />
            <span>{moveIn ? t('hmi.choose.takeWarn') : w.choose.takeWarn}</span>
          </p>
          <div className={m.go}>
            <button
              type="button"
              className={cx(m.btn, m.lg)}
              onClick={onTakeOver}
              disabled={!mig.takeOver}
              data-home-migrate-choose-take=""
            >
              {w.choose.take}
            </button>
          </div>
        </section>
      </div>
      <WizFoot ctx={ctx} step="choose" primary={null} note={w.choose.foot} />
    </div>
  );
}

function Restart({
  ctx,
  migration,
  done,
  cancel,
}: {
  ctx: Ctx;
  migration: Migration;
  done: () => void;
  cancel: () => void;
}) {
  const toast = useToast();
  const flow = useHomeMoveRestart(ctx.here.app, migration, done, (e) =>
    toast.show(homeMigrateProblemText(e, ctx.o)),
  );
  const sort = (improve = false) => (ctx.sort ? flow.sort(improve) : flow.rooms());
  switch (flow.page) {
    case 'confirm':
      return (
        <Frame>
          <RestartConfirm ctx={ctx} flow={flow} cancel={cancel} />
        </Frame>
      );
    case 'pick':
      return (
        <Frame>
          <PickStep ctx={ctx} m={migration} onPicked={flow.picked} />
        </Frame>
      );
    case 'bring':
      return (
        <Frame>
          <BringInStep
            ctx={ctx}
            m={migration}
            onBrought={flow.brought}
            onSort={sort}
            again={{ done: flow.brought, back: flow.back }}
          />
        </Frame>
      );
    case 'starts':
      return (
        <Frame>
          <MoveInStarts ctx={ctx} restart onNext={sort} />
        </Frame>
      );
    case 'sort':
      return (
        <Frame wide>
          <SortStep
            ctx={ctx}
            m={migration}
            onNext={flow.rooms}
            {...(flow.improve && { parts: ['dashboards'] as const })}
          />
        </Frame>
      );
    case 'rooms':
      return (
        <Frame>
          <RoomsStep
            ctx={ctx}
            onSort={() => flow.sort()}
            onBack={() => (ctx.sort ? flow.sort() : flow.starts())}
            onDone={flow.finish}
          />
        </Frame>
      );
  }
}
