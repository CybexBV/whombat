/**
 * A shared Home box's routines and scenes on the web (Home API 2.1; the design in
 * docs/design-handoff/home-automations/): the list with the move's line while Home Assistant still runs some, its
 * groups and each routine as a sentence with its last run, where it stands with Home Assistant and its switch, on the
 * Routines page (`HouseholdRoutines.tsx`) and below Home API 2.13 on the Automations tab; a routine's own page; a
 * room's routines; and the Scenes card in a room and on Rooms. Everything here
 * reads the Home box over the person's own session (`useHomeBoxHere().app`), so a Whombat's own Home (Home API 1)
 * never shows any of it.
 */

import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import {
  type HomeBoxApi,
  type HomeRuleNames,
  type HomeRulePageRunView,
  type HomeRulesOptions,
  type HomeRulesShow,
  type HomeRunMark,
  type HomeViewOptions,
  homeMediaScenesSpoken,
  homeRoomRulesCount,
  homeRoutineFolded,
  homeRoutinesListView,
  homeRoutinesPaged,
  homeRoutineWords,
  homeRuleBurstAllows,
  homeRuleBurstView,
  homeRuleCheckLine,
  homeRuleChecksSpoken,
  homeRuleEditable,
  homeRuleEditorWords,
  homeRuleHaLine,
  homeRuleLockView,
  homeRuleNames,
  homeRulePageView,
  homeRuleProblemNote,
  homeRuleRowView,
  homeRuleSettingsLine,
  homeRulesClosing,
  homeRulesMayChange,
  homeRulesMoveLine,
  homeRulesSpoken,
  homeRulesStanding,
  homeRulesWords,
  homeSceneLine,
  keepRoutineFolds,
  keptRoutineFolds,
  NO_RULE_NAMES,
  type Overview,
} from '@whombat/client/home-box';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import {
  fillWords,
  homeAppError,
  homeBoxName,
  homeFlowsShown,
  homeFlowsWords,
  homeMoveAiSpoken,
  homeOperationReviewsMay,
  homeOperationReviewsSpoken,
  homeOperationWords,
} from '@whombat/client/home-box-app';
import {
  type HomeRuleSwitching,
  type HomeRulesAll,
  homeRuleOwnershipDoubt,
  homeTakeOverPausedSpoken,
  useHomeMoveAiHolding,
  useHomeRule,
  useHomeRuleDelete,
  useHomeRuleRuns,
  useHomeRuleSwitch,
  useHomeRules,
  useHomeSceneApply,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import {
  ArrowLeftRight,
  Bell,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleMinus,
  Clock,
  Info,
  Lock,
  type LucideIcon,
  Pause,
  Pencil,
  Plus,
  Search,
  Settings,
  SlidersVertical,
  Sparkle,
  TriangleAlert,
  Workflow,
  Zap,
} from 'lucide-react';
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/localeWords';
import { useWebI18n } from '../../i18n/provider';
import { AccessAllowCards } from '../homeAccess/AccessStep';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeMigrateRulesLine } from '../homeBoxApp/HomeMigrateParts';
import { HomeAsk } from '../homeBoxApp/HomeQuestion';
import c from './HomeControls.module.css';
import { HomeFlowsArea } from './HomeFlows';
import { HomeGroups } from './HomeGroups';
import { RuleLighting, SwitchOverLighting } from './HomeLightingRepair';
import { RuleMedia } from './HomeMediaGrant';
import {
  homeOperationReviewsHere,
  ImportGapsCard,
  RuleOperationsCard,
  SwitchReviewHere,
} from './HomeOperationReview';
import { RuleBurstCard, RuleBurstNote, RuleBurstWhy, useRuleBurstIds } from './HomeRuleBurst';
import b from './HomeRuleBurst.module.css';
import { SceneEditorDialog } from './HomeRuleEditor';
import { AlarmRuleWaits } from './HomeRuleEditorAlarm';
import { homeRuleReuseShown, RuleReuse } from './HomeRuleReuse';
import x from './HomeRules.module.css';
import {
  SceneAskDialog,
  SceneMediaMark,
  SceneMediaOutcomes,
  sceneMarkId,
  useHomeScenePressOptions,
  useSceneMediaNames,
} from './HomeSceneMedia';
import styles from './HomeSection.module.css';
import { HomeSuggestions } from './HomeSuggestions';
import { CheckNeededHere, OwnershipHere, RuleOwnershipNote } from './HomeTakeOver';
import t from './HomeTakeOver.module.css';
import {
  HomeWorkshopArea,
  HomeWorkshopJump,
  RuleSkipped,
  RuleWorkshop,
  RunDeliveries,
  useWorkshopHere,
} from './HomeWorkshop';
import ws from './HomeWorkshop.module.css';
import { HomeWorkshopHelpers } from './HomeWorkshopHelpers';
import { useHomeControls } from './homeControls';
import {
  HomeLink,
  homeRuleEditPath,
  homeRulePath,
  Problem,
  ShadowLine,
  Template,
  type Words,
} from './homeParts';
import { type HomeRulesHere, RulesContext, RulesDemandContext, useHomeRulesHere } from './homeRulesContext';
import d from './RoomCards.module.css';

const NO_DEVICES: never[] = [];

/* What every automation screen shares ----------------------------------------------------------------------------- */

export { useHomeRulesHere };

/** The words around Home's own routines: “automation” on a Home box that keeps its Automations tab. */
function useRoutineWords() {
  const { tag } = useWebI18n();
  const here = useHomeBoxHere();
  const minor = here?.version?.minor ?? null;
  return useMemo(() => homeRoutineWords(tag, minor), [tag, minor]);
}

/** Where every routine is listed: Routines, or the Automations tab of a Home box below 2.13. */
function rulesListPath(r: Pick<HomeRulesHere, 'base' | 'minor'>): string {
  return `${r.base}/${homeRoutinesPaged(r.minor) ? 'routines' : 'automations'}`;
}

/** Whether the Home box open now runs automations and scenes (Home API 2.1). */
export function useHomeRulesSpoken(): boolean {
  const here = useHomeBoxHere();
  return !!here && homeRulesSpoken(here.version);
}

/** Every device the Home box reads, for the names an automation's lines use (“the garden door was open”). */
function useHomeDeviceNames(api: HomeBoxApi, enabled: boolean) {
  return useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows = [];
      let after: string | undefined;
      for (let page = 0; page < 8; page++) {
        const out = await api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    enabled,
    staleTime: 5 * 60_000,
  });
}

/**
 * Holds what the automation screens share while a shared Home box's pages are open: every automation (so the groups,
 * the counts and the move's line are whole), the names their lines use, the switch's waiting and refusals (so a switch
 * still waits when the page changes) and the person's assistant, if they have one here.
 */
export function HomeRulesProvider({
  overview,
  o,
  eager = true,
  children,
}: {
  burrow?: string;
  overview: Overview | undefined;
  o: HomeViewOptions;
  /** Whether to fetch devices and rules immediately on mount; false defers until a child consumes them. */
  eager?: boolean;
  children: ReactNode;
}) {
  const here = useHomeBoxHere();
  const spoken = !!here && homeRulesSpoken(here.version);
  const app = spoken && here ? here.app : null;
  const homeBox = useHomeApi();
  const [demanded, setDemanded] = useState(eager);
  const requestLoad = useCallback(() => {
    setDemanded(true);
  }, []);
  useEffect(() => {
    if (eager) setDemanded(true);
  }, [eager]);
  // From 2.28 switching on shows what it sends first, to the owners and admins who switch.
  const reviews = !!here && homeOperationReviewsSpoken(here.version) && homeOperationReviewsMay(here.role);
  const minor = here?.version?.minor ?? null;
  const switching = useHomeRuleSwitch(app, { reviews, minor });
  const canFetch =
    spoken &&
    (eager ||
      demanded ||
      switching.checkNeeded !== null ||
      switching.ownershipNeeded !== null ||
      switching.review !== null) &&
    here?.state.phase !== 'connecting';
  const devices = useHomeDeviceNames(homeBox, canFetch);
  const rules = useHomeRules(app, { enabled: canFetch });
  const home = here ? homeBoxName(here.entry) : '';
  const role = here?.role ?? null;
  const may = homeRulesMayChange(role);
  const toast = useToast();
  const rw = useLocaleWords(homeRulesWords);
  // Said once per refusal: the refusal stays until the next switch, while the page renders again and again.
  const failedText = useRef(rw.note.failed);
  failedText.current = rw.note.failed;
  const show = useRef(toast.show);
  show.current = toast.show;
  const error = switching.error;
  useEffect(() => {
    if (error) show.current(failedText.current);
  }, [error]);

  let value: HomeRulesHere | null = null;
  if (here && app) {
    const rooms = overview?.floors.flatMap((f) => f.rooms) ?? [];
    const names: HomeRuleNames = homeRuleNames(devices.data?.rows ?? [], rooms);
    value = {
      app,
      base: here.base,
      role,
      minor: here.version?.minor ?? 1,
      may,
      home,
      o: { ...o, names, agent: null, minor: here.version?.minor ?? 1 },
      roomOrder: rooms.map((r) => r.id),
      rooms,
      devices: devices.data?.rows ?? NO_DEVICES,
      rules,
      switching,
    };
  }
  return (
    <RulesDemandContext.Provider value={requestLoad}>
      <RulesContext.Provider value={value}>
        {children}
        {value && homeRuleChecksSpoken(here?.version) ? <CheckNeededHere r={value} /> : null}
        {value && homeTakeOverPausedSpoken(minor) ? <OwnershipHere r={value} /> : null}
        {value && reviews ? <SwitchReviewHere r={value} /> : null}
      </RulesContext.Provider>
    </RulesDemandContext.Provider>
  );
}

/**
 * The line under Rooms and a room for a Home box that runs automations: Home Assistant still runs those Home hasn't
 * taken over, until it runs none (said while the list loads); undefined where no Home box at 2.1 is open.
 */
export function useHomeSectionNoteRules(): { stillInHa: boolean } | undefined {
  const r = useHomeRulesHere();
  if (!r) return undefined;
  const all = r.rules.data?.rules;
  return { stillInHa: all ? homeRulesStanding(all).counts.still > 0 : true };
}

/* Small parts ---------------------------------------------------------------------------------------------------- */

const MARKS: Record<Exclude<HomeRunMark, 'partly' | 'failed'>, LucideIcon> = {
  done: Check,
  not_met: CircleMinus,
  paused: Pause,
  never: Clock,
};

/** A run's mark by how it went, never colour alone: a tick, a dash, a triangle, two bars, a clock. */
function MarkIcon({ mark, size }: { mark: HomeRunMark; size: number }) {
  const icon = mark === 'partly' || mark === 'failed' ? TriangleAlert : MARKS[mark];
  return <Icon icon={icon} size={size} />;
}

/**
 * The switch: acts at once both ways; while the Home box switches Home Assistant's version it waits, hollow. A rule
 * that can't go on (`heldOn`, the id of why: its burst) keeps its switch off, focusable and described by why; it still
 * goes off.
 */
function RuleSwitch({
  rule,
  on,
  label,
  switching,
  heldOn = null,
}: {
  rule: string;
  on: boolean;
  label: string;
  switching: HomeRuleSwitching;
  heldOn?: string | null;
}) {
  const pending = switching.pending.get(rule) ?? null;
  const shown = pending ? pending === 'on' : on;
  const held = !on && !pending && heldOn !== null;
  return (
    <button
      type="button"
      role="switch"
      className={cx(c.toggle, pending && c.pend, held && b.blocked)}
      aria-checked={shown}
      aria-label={label}
      aria-busy={pending ? true : undefined}
      aria-disabled={held ? true : undefined}
      aria-describedby={held && heldOn ? heldOn : undefined}
      onClick={() => {
        if (!pending && !held) void switching.set(rule, !on);
      }}
      data-home-rule-switch={rule}
      data-home-rule-switch-held={held ? '' : undefined}
    />
  );
}

/** Where Edit to fix goes: the editor, for those who change this rule here; null for anyone else. */
function burstEditTo(
  r: HomeRulesHere,
  row: Pick<HomeRulesAll['rules'][number], 'rule' | 'kind' | 'editable'>,
) {
  return r.may && row.kind === 'steps' && homeRuleEditable(row) ? homeRuleEditPath(r.base, row.rule) : null;
}

/** Edit: the automation's editor, for owners and admins; a program of the Home box's own has none. */
function EditLink({ rule, label }: { rule: string; label: string }) {
  const r = useHomeRulesHere() as HomeRulesHere;
  const ew = useLocaleWords(homeRuleEditorWords);
  return (
    <Link
      to={homeRuleEditPath(r.base, rule) as never}
      className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
      aria-label={`${ew.open.edit} ${label}`}
      data-home-rule-edit={rule}
    >
      <Icon icon={Pencil} size={15} />
      {ew.open.edit}
    </Link>
  );
}

/* A row ---------------------------------------------------------------------------------------------------------- */

/**
 * One automation as its sentence, with its last run and why, where it stands with Home Assistant, and its switch.
 * `haSaid`: what the list already says of Home Assistant above its rows.
 */
function RuleRow({
  row,
  first,
  haSaid,
}: {
  row: HomeRulesAll['rules'][number];
  first: boolean;
  haSaid?: HomeRulesOptions['haSaid'];
}) {
  const r = useHomeRulesHere() as HomeRulesHere;
  const rw = useLocaleWords(homeRulesWords);
  const pending = r.switching.pending.get(row.rule) ?? null;
  const failed = r.switching.failed.has(row.rule);
  const view = homeRuleRowView(row, { ...r.o, switching: pending, failed, ...(haSaid && { haSaid }) });
  // A Take over Home paused (2.46): its own note says why and what next, in place of the problem's or the refusal's.
  const doubt = homeRuleOwnershipDoubt(row, r.minor);
  // Handed back and not taken yet: the note says where it stands, so the Home Assistant line would only repeat it.
  const ha = row.problem?.problem === 'counterpart' ? null : view.ha;
  const lock = homeRuleLockView(row, r.o);
  // Too many commands at once (2.37): the note says what to do, and the switch can't go on meanwhile.
  const burst = homeRuleBurstView(row, { ...r.o, may: r.may });
  const burstIds = useRuleBurstIds();
  const heldOn = burst && !homeRuleBurstAllows(row, true) ? burstIds.why : null;
  return (
    <div className={cx(x.rule, first && x.first)} data-home-rule={row.rule} data-home-rule-on={row.on}>
      <Link to={homeRulePath(r.base, row.rule) as never} className={x.name}>
        {view.name}
        {lock ? (
          <span className={t.lockMark} title={lock.locked} data-home-rule-locked="">
            <Icon icon={Lock} size={14} aria-label={lock.locked} />
          </span>
        ) : null}
      </Link>
      {view.where ? <div className={x.where}>{view.where}</div> : null}
      <p className={x.says}>{view.says}</p>
      <div className={x.meta}>
        {pending ? (
          <span className={x.why} data-home-rule-line="switching">
            <i className={c.spin} aria-hidden="true" />
            {view.ha}
          </span>
        ) : (
          <>
            <span
              className={cx(x.why, view.run.mark === 'done' && x.ok, view.run.warn && x.warn)}
              data-home-rule-run={view.run.mark}
            >
              <MarkIcon mark={view.run.mark} size={14} />
              {view.run.text}
            </span>
            {ha ? (
              <span className={x.why} data-home-rule-line="ha">
                <Icon icon={ArrowLeftRight} size={14} />
                {ha}
              </span>
            ) : null}
          </>
        )}
      </div>
      <div className={x.side}>
        {r.may && row.kind === 'steps' && homeRuleEditable(row) ? (
          <EditLink rule={row.rule} label={row.name} />
        ) : null}
        {r.may ? (
          <>
            <RuleSwitch
              rule={row.rule}
              on={row.on}
              label={view.switchLabel}
              switching={r.switching}
              heldOn={heldOn}
            />
            {burst ? <RuleBurstWhy id={burstIds.why} view={burst} /> : null}
          </>
        ) : (
          <span className={cx(styles.val, !row.on && styles.off)} data-home-rule-word={row.on ? 'on' : 'off'}>
            {row.on ? rw.tab.on : rw.tab.off}
          </span>
        )}
      </div>
      {doubt ? (
        <RuleOwnershipNote r={r} doubt={doubt} />
      ) : view.note ? (
        <p className={x.note} data-home-rule-note="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{view.note}</span>
        </p>
      ) : null}
      {burst ? (
        <RuleBurstNote id={burstIds.note} view={burst} name={row.name} editTo={burstEditTo(r, row)} />
      ) : null}
    </div>
  );
}

/* The list ------------------------------------------------------------------------------------------------------- */

/** The Automations tab of a Home box below Home API 2.13: the list and what makes routines, as one page. */
export function AutomationsTab({ w }: { w: Words }) {
  return (
    <>
      <RoutinesList w={w} />
      <RoutinesMore />
    </>
  );
}

/** Whether Flows and Scripts show for this person, exactly as their cards decide it; the way to them follows it. */
function useFlowsHere(r: HomeRulesHere | null): boolean {
  const here = useHomeBoxHere();
  return (
    !!r &&
    !!here &&
    homeFlowsShown({ minor: r.minor, role: r.role, connected: here.state.phase === 'open' }).view === 'shown'
  );
}

/**
 * Every routine by room, with the move's line, Find, All · On · Off and the ways to templates, flows and a new one. On
 * the Routines page (2.13) a room's heading folds it, a long list starts folded, and the Home Assistant line many
 * routines share is said once above them. `quiet`: the page says itself that Home didn't reply.
 */
export function RoutinesList({ w, quiet = false }: { w: Words; quiet?: boolean }) {
  const r = useHomeRulesHere();
  const rw = useRoutineWords();
  const fw = useLocaleWords(homeFlowsWords);
  const [find, setFind] = useState('');
  const [show, setShow] = useState<HomeRulesShow>('all');
  const app = r?.app ?? null;
  const [folds, setFolds] = useState(() => keptRoutineFolds(app));
  const flows = useFlowsHere(r);
  if (!r) return null;
  // The Routines page says when what it shows is a saved read, so the list stays; the Automations tab says it failed.
  if (r.rules.isError && !(r.rules.data && homeRoutinesPaged(r.minor)))
    return quiet ? null : <Problem w={w} text={rw.tab.loadError} onRetry={() => void r.rules.refetch()} />;
  const all = r.rules.data?.rules;
  if (!all) return null;
  const move = homeRulesMoveLine(all, { ...r.o, role: r.role });
  const view = homeRoutinesListView(all, { ...r.o, show, find, roomOrder: r.roomOrder, folds });
  const fold = (group: string, open: boolean) => {
    const next = homeRoutineFolded(folds, group, open, { show, find });
    keepRoutineFolds(r.app, next);
    setFolds(next);
  };
  const option = (value: HomeRulesShow, label: string, count: number) => ({
    value,
    label: (
      <>
        {label}
        <small>{count}</small>
      </>
    ),
  });
  return (
    <>
      {move ? <HomeMigrateRulesLine base={r.base} view={move} /> : null}
      <div className={x.tools}>
        <label className={x.search}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            value={find}
            placeholder={rw.tab.find}
            aria-label={rw.tab.find}
            onChange={(e) => setFind(e.target.value)}
            data-home-rules-find=""
          />
        </label>
        <SegmentedControl
          label={rw.tab.show}
          role="radiogroup"
          className={x.seg}
          value={show}
          onChange={setShow}
          options={[
            option('all', rw.tab.all, view.counts.all),
            option('on', rw.tab.on, view.counts.on),
            option('off', rw.tab.off, view.counts.off),
          ]}
        />
        {r.may ? (
          <span className={x.toolsEnd}>
            <HomeWorkshopJump />
            {flows ? <FlowsJump label={fw.card.jump} /> : null}
            <HomeAsk start={{ kind: 'rule' }} />
            <Link
              to={homeRuleEditPath(r.base, null) as never}
              className={cx(styles.btn, x.pri)}
              data-home-rule-new=""
            >
              <Icon icon={Plus} size={16} />
              {rw.newRule}
            </Link>
          </span>
        ) : null}
      </div>
      <HomeSuggestions rules={r} />
      {view.shared.length ? (
        <div className={x.shared} data-home-rules-shared="">
          {view.shared.map((s) => (
            <p key={s.line} data-home-rules-said={s.line}>
              <Icon icon={ArrowLeftRight} size={16} />
              <span>{s.text}</span>
            </p>
          ))}
        </div>
      ) : null}
      {all.length === 0 ? (
        <section className={styles.card}>
          <div className={styles.notice}>
            <span>{rw.tab.none}</span>
          </div>
        </section>
      ) : view.empty && find.trim() ? (
        <section className={styles.card}>
          <div className={styles.notice}>
            <span role="status">{fillWords(rw.tab.noneFound, { find: find.trim() })}</span>
          </div>
        </section>
      ) : null}
      {view.groups.map((g) => (
        <section
          key={g.key}
          className={view.folds ? x.fold : styles.stack}
          aria-labelledby={`home-rules-${g.key}`}
          data-home-rules-open={view.folds ? g.open : undefined}
        >
          {view.folds ? (
            <h2 className={x.foldHead}>
              <button
                type="button"
                id={`home-rules-${g.key}`}
                aria-expanded={g.open}
                aria-controls={g.open ? `home-rules-in-${g.key}` : undefined}
                onClick={() => fold(g.key, !g.open)}
                data-home-rules-fold={g.key}
              >
                <span className={x.foldWords}>
                  <span>{g.title}</span> <small>{g.count}</small>
                </span>
                <Icon icon={ChevronDown} size={18} />
              </button>
            </h2>
          ) : (
            <div className={styles.floor}>
              <h2 id={`home-rules-${g.key}`}>{g.title}</h2>
              <span>{g.count}</span>
            </div>
          )}
          {g.open ? (
            <div id={`home-rules-in-${g.key}`} className={styles.card} data-home-rules-group={g.key}>
              {g.rules.map((row, i) => (
                <RuleRow key={row.rule} row={row} first={i === 0} haSaid={view.haSaid} />
              ))}
            </div>
          ) : null}
        </section>
      ))}
    </>
  );
}

/** After the list: templates, helpers and groups, flows and scripts, what Bring in left, and the closing line. */
export function RoutinesMore() {
  const r = useHomeRulesHere();
  const fw = useLocaleWords(homeFlowsWords);
  const ow = useLocaleWords(homeOperationWords);
  const [importsOpen, setImportsOpen] = useState(false);
  const flows = useFlowsHere(r);
  if (!r?.rules.data || (r.rules.isError && !homeRoutinesPaged(r.minor))) return null;
  return (
    <>
      <HomeWorkshopArea
        helpers={
          <>
            <HomeWorkshopHelpers />
            <HomeGroups />
          </>
        }
      />
      {flows ? (
        <section id={FLOWS_ANCHOR} tabIndex={-1} aria-label={fw.card.jump} className={x.flowsPlace}>
          <HomeFlowsArea />
        </section>
      ) : null}
      {r.may && homeOperationReviewsHere(r) ? (
        <>
          <button
            type="button"
            className={cx(styles.btn, styles.ghost, ws.jump)}
            data-home-import-review=""
            aria-expanded={importsOpen}
            onClick={() => setImportsOpen(!importsOpen)}
          >
            {ow.gaps.title}
          </button>
          {importsOpen ? (
            <>
              <ImportGapsCard r={r} />
              <SwitchOverLighting r={r} />
            </>
          ) : null}
        </>
      ) : null}
      <ShadowLine text={homeRulesClosing(r.role, null, r.home, r.o)} icon={Info} />
    </>
  );
}

/** Where the way to Flows and Scripts lands: their two cards, taking the keyboard together. */
const FLOWS_ANCHOR = 'home-flows-place';

/**
 * Flows and scripts, beside Templates and helpers. They come after every automation, Templates, helpers and Groups, so
 * this takes owners and admins straight there and gives the keyboard to the cards, as the way to Templates does.
 */
function FlowsJump({ label }: { label: string }) {
  return (
    <a
      href={`#${FLOWS_ANCHOR}`}
      className={cx(styles.btn, styles.ghost, ws.jump)}
      data-home-flows-jump=""
      onClick={(e) => {
        const to = document.getElementById(FLOWS_ANCHOR);
        if (!to) return;
        e.preventDefault();
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ?? false;
        to.scrollIntoView?.({ block: 'start', behavior: still ? 'auto' : 'smooth' });
        to.focus({ preventScroll: true });
      }}
    >
      <Icon icon={Workflow} size={16} />
      {label}
    </a>
  );
}

/* A room's automations ------------------------------------------------------------------------------------------- */

/** Routines here, at the end of a room's page: that room's routines as the list shows them, and All routines. */
export function RoomRules({ room }: { room: string }) {
  const r = useHomeRulesHere();
  const rw = useRoutineWords();
  const q = useHomeRules(r?.app ?? null, { room, enabled: !!r });
  if (!r || !q.data?.rules.length) return null;
  const rows = [...q.data.rules].sort((a, b) => a.name.localeCompare(b.name, r.o.locale ?? undefined));
  return (
    <section className={styles.card} data-home-room-rules={room}>
      <div className={styles.ch}>
        <span className={styles.ic} aria-hidden="true">
          <Icon icon={Zap} size={18} />
        </span>
        <div className={styles.chText}>
          <h3>{rw.room.title}</h3>
          <small>{homeRoomRulesCount(rows, r.o)}</small>
        </div>
        <div className={x.chEnd}>
          <Link to={rulesListPath(r) as never} className={cx(styles.btn, styles.small, styles.ghost)}>
            {rw.room.all}
          </Link>
        </div>
      </div>
      {rows.map((row, i) => (
        <RuleRow key={row.rule} row={row} first={i === 0} />
      ))}
    </section>
  );
}

/* An automation's page ------------------------------------------------------------------------------------------- */

/**
 * The names an automation's page uses, with every value of the devices it sets: the devices list names only each
 * device's own values, so a value only its page lists (the car charger's current) would otherwise show its id.
 */
function useRulePageNames(api: HomeBoxApi, names: HomeRuleNames, devices: readonly string[]): HomeRuleNames {
  const pages = useQueries({
    queries: devices.map((device) => ({
      queryKey: homeBoxQueryKey('device', { device }),
      queryFn: () => api.call('device', { device }),
      staleTime: 60_000,
    })),
  });
  const more = new Map<string, { name: string; device: string | null; unit: string | null }>();
  for (const page of pages) {
    const data = page.data;
    if (!data) continue;
    for (const v of data.values) {
      const unit = v.reading?.kind === 'number' ? v.reading.unit : null;
      more.set(v.id, { name: v.name, device: data.device.name, unit });
    }
  }
  if (!more.size) return names;
  return { ...names, value: (id) => names.value(id) ?? more.get(id) ?? null };
}

function RunRow({ run, first, extra }: { run: HomeRulePageRunView; first: boolean; extra?: ReactNode }) {
  return (
    <div className={cx(x.run, first && x.first)} data-home-rule-page-run={run.mark}>
      <span className={x.runTime}>{run.time}</span>
      <div>
        <div className={cx(x.runLine, run.mark === 'done' && x.ok, run.warn && x.warn)}>
          <MarkIcon mark={run.mark} size={15} />
          <span>{run.said}</span>
        </div>
        {run.sent.map((s) => (
          <div key={`${s.lead}${s.wanted}`} className={x.sent}>
            <Template text={s.lead} name="wanted" value={<span className={x.mono}>{s.wanted}</span>} /> ·{' '}
            <span className={cx(s.warn && styles.warnText)}>{s.state}</span>
          </div>
        ))}
        {extra}
      </div>
    </div>
  );
}

/** A card's head: its icon, title and the line under it. */
function CardHead({
  icon,
  title,
  sub,
  warn = false,
  end,
  endClass,
}: {
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  warn?: boolean;
  end?: ReactNode;
  /** How the end lays out its buttons, where a card has more than fit beside its title. */
  endClass?: string;
}) {
  return (
    <div className={styles.ch}>
      <span className={cx(styles.ic, warn && x.icWarn)} aria-hidden="true">
        <Icon icon={icon} size={18} />
      </span>
      <div className={styles.chText}>
        <h3>{title}</h3>
        {sub ? <small>{sub}</small> : null}
      </div>
      {end ? <div className={cx(x.chEnd, endClass)}>{end}</div> : null}
    </div>
  );
}

export function RulePage({ rule, w, banner }: { rule: string; w: Words; banner: ReactNode }) {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const { language } = useWebI18n();
  const rw = useRoutineWords();
  const navigate = useNavigate();
  const [all, setAll] = useState(false);
  const [asking, setAsking] = useState(false);
  const detail = useHomeRule(r?.app ?? null, rule, !!r);
  const runs = useHomeRuleRuns(r?.app ?? null, rule, { all, enabled: !!r });
  const remove = useHomeRuleDelete(r?.app ?? null);
  const toast = useToast();
  const d = detail.data;
  const setDevices = [
    ...new Set([
      ...(d?.sets ?? []).map((v) => v.slice(0, v.lastIndexOf('.'))),
      ...(runs.data?.runs ?? []).flatMap((run) => run.sent.map((s) => s.device)),
    ]),
  ];
  const names = useRulePageNames(useHomeApi(), r?.o.names ?? NO_RULE_NAMES, setDevices);
  const workshop = useWorkshopHere();
  const burstIds = useRuleBurstIds();
  // A Home box without checks says a rule waits only for what holds it: the AI move's suggestion for it.
  const holding = useHomeMoveAiHolding(
    r?.app ?? null,
    !!r &&
      !!d &&
      r.may &&
      !d.on &&
      !d.check &&
      d.takesOver.length > 0 &&
      homeMoveAiSpoken({ major: 2, minor: r.minor }),
  );
  if (!r) return null;
  // The runs whose messages the workshop can say who got.
  const notified = new Set(
    (runs.data?.runs ?? []).filter((run) => 'notified' in run && run.notified?.length).map((run) => run.run),
  );
  const o = { ...r.o, names };
  const view = d ? homeRulePageView(d, { ...o, ...(runs.data ? { runs: runs.data.runs } : {}) }) : null;
  const pending = r.switching.pending.get(rule) ?? null;
  const failed = r.switching.failed.has(rule);
  const busyLine = pending && d ? homeRuleHaLine(d, { ...o, switching: pending }) : null;
  // A Take over Home paused (2.46): its note says why and what next, in place of the refusal's and the problem's.
  const doubt = d ? homeRuleOwnershipDoubt(d, r.minor) : null;
  const failedNote = failed && !doubt ? rw.note.notTaken : null;
  const problem = d && !doubt ? homeRuleProblemNote(d, o) : null;
  const gone = detail.isError && homeAppError(detail.error)?.code === 'not_found';
  const lock = d ? homeRuleLockView(d, o) : null;
  const checkLine = d ? homeRuleCheckLine(d, { ...o, holding }) : null;
  // Too many commands at once (2.37): its card comes first, and the switch can't go on meanwhile.
  const burst = d && r ? homeRuleBurstView(d, { ...o, may: r.may }) : null;
  const heldOn = d && burst && !homeRuleBurstAllows(d, true) ? burstIds.why : null;
  // Copy to another room: owners and admins, live with a Home box that copies, any automation made of steps.
  const reuse =
    d && here
      ? homeRuleReuseShown({
          may: r.may,
          minor: r.minor,
          live: here.state.phase === 'open' && here.state.route !== 'whombat',
          kind: d.kind,
        })
      : false;
  return (
    <>
      <Link to={rulesListPath(r) as never} className={styles.back} data-home-rule-back="">
        <Icon icon={ChevronLeft} size={16} />
        {rw.page.back}
      </Link>
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{d?.name ?? ' '}</h1>
        {d ? (
          <div className={x.pageActs}>
            {r.may && d.kind === 'steps' && !lock ? <EditLink rule={d.rule} label={d.name} /> : null}
            {r.may ? (
              <span className={x.switchWord}>
                <span aria-hidden="true">
                  {(pending ? pending === 'on' : d.on) ? rw.page.on : rw.page.off}
                </span>
                <RuleSwitch rule={d.rule} on={d.on} label={d.name} switching={r.switching} heldOn={heldOn} />
                {burst ? <RuleBurstWhy id={burstIds.why} view={burst} /> : null}
              </span>
            ) : (
              <span
                className={cx(styles.chip, d.on ? styles.chipOk : styles.chipPlain)}
                data-home-rule-word=""
              >
                {d.on ? <span className={cx(styles.st, styles.stOk)} aria-hidden="true" /> : null}
                {d.on ? rw.page.on : rw.page.off}
              </span>
            )}
          </div>
        ) : null}
      </div>
      {view ? (
        <p className={styles.sub}>
          {lock ? (
            <span className={t.locked} data-home-rule-locked="">
              <Icon icon={Lock} size={15} />
              {lock.locked}
            </span>
          ) : null}
          <span>{view.where}</span>
          <span>{view.made}</span>
        </p>
      ) : null}
      <div className={styles.body}>
        {banner}
        {detail.isError ? (
          gone ? (
            <section className={styles.card}>
              <div className={styles.notice}>
                <span>{rw.page.gone}</span>
              </div>
            </section>
          ) : (
            <Problem w={w} text={rw.page.loadError} onRetry={() => void detail.refetch()} />
          )
        ) : d && view ? (
          <>
            {busyLine || failedNote ? (
              <p
                className={cx(styles.shadow, failedNote && x.warn)}
                role="status"
                data-home-rule-page-state=""
              >
                {busyLine ? (
                  <i className={c.spin} aria-hidden="true" />
                ) : (
                  <Icon icon={TriangleAlert} size={18} />
                )}
                <span>{busyLine ?? failedNote}</span>
              </p>
            ) : null}
            {burst ? (
              <RuleBurstCard id={burstIds.note} view={burst} name={d.name} editTo={burstEditTo(r, d)} />
            ) : null}
            <section className={styles.card}>
              <p className={x.sayBig}>
                {d.says}
                <small>{rw.page.sentenceNote}</small>
              </p>
              {lock ? (
                <>
                  <div className={t.steps}>{lock.more}</div>
                  <div className={t.lockline} data-home-rule-lock="">
                    <Icon icon={Lock} size={18} />
                    <div>
                      <b>{lock.locked}</b>
                      <p>{lock.text}</p>
                    </div>
                  </div>
                </>
              ) : null}
            </section>
            {checkLine ? (
              <p className={styles.shadow} data-home-rule-check="">
                <Icon icon={Clock} size={18} />
                <Link to={`${r.base}/migrate` as never} className={t.checkLink}>
                  {checkLine}
                </Link>
              </p>
            ) : null}
            <AlarmRuleWaits app={r.app} minor={r.minor} body={d.body} locale={language} />
            {doubt ? <RuleOwnershipNote r={r} doubt={doubt} page /> : null}
            {problem ? (
              <p className={cx(x.note, styles.notice)} data-home-rule-note="">
                <Icon icon={TriangleAlert} size={15} />
                <span>{problem}</span>
              </p>
            ) : null}
            {reuse && here ? (
              <RuleReuse
                key={`${here.box}:${d.rule}`}
                app={r.app}
                rule={d.rule}
                locale={language}
                onOpenRule={(created) => void navigate({ to: homeRulePath(r.base, created) } as never)}
              />
            ) : null}
            <AccessAllowCards rule={d.rule} body={d.body} />
            {r.may && homeOperationReviewsHere(r) ? (
              <RuleOperationsCard
                key={`operations:${d.rule}`}
                r={r}
                rule={d.rule}
                on={d.on}
                burstEffect={burst?.effect ?? null}
              />
            ) : null}
            {here ? (
              <RuleLighting
                key={`lighting:${here.box}:${here.state.phase === 'open' ? here.state.you.person : ''}:${d.rule}`}
                r={r}
                rule={d.rule}
                kind={d.kind}
              />
            ) : null}
            {here ? (
              <RuleMedia
                key={`media:${here.box}:${here.state.phase === 'open' ? here.state.you.person : ''}:${d.rule}`}
                r={r}
                rule={d.rule}
                kind={d.kind}
                body={d.body}
              />
            ) : null}
            {workshop ? (
              <RuleWorkshop
                key={`workshop:${workshop.box}:${d.rule}`}
                at={workshop}
                rule={d.rule}
                name={d.name}
                says={d.says}
                body={d.body}
              />
            ) : null}
            <div className={styles.two}>
              <section className={styles.card} data-home-rule-runs="">
                <CardHead icon={Clock} title={rw.page.lately} sub={rw.page.latelySub} />
                {view.runs.length ? (
                  view.runs.map((run, i) => (
                    <RunRow
                      key={run.run}
                      run={run}
                      first={i === 0}
                      extra={
                        workshop && notified.has(run.run) ? (
                          <RunDeliveries at={workshop} rule={d.rule} run={run.run} time={run.time} />
                        ) : null
                      }
                    />
                  ))
                ) : (
                  <div className={styles.notice}>
                    <span>{rw.page.noRuns}</span>
                  </div>
                )}
                <div className={cx(styles.tfoot, x.foot)}>
                  {!all && runs.data?.more ? (
                    <button
                      type="button"
                      className={cx(styles.btn, styles.small, styles.ghost, x.ghostStart)}
                      onClick={() => setAll(true)}
                      data-home-rule-all-runs=""
                    >
                      {rw.page.showAll}
                    </button>
                  ) : (
                    <span />
                  )}
                  <span>{rw.page.kept}</span>
                </div>
              </section>
              <div className={styles.stack}>
                {view.takesOver.length ? (
                  <section className={styles.card}>
                    <CardHead icon={ArrowLeftRight} title={rw.page.takesOver} sub={rw.page.takesOverSub} />
                    {view.takesOver.map((t, i) => (
                      <div key={t.entity} className={cx(styles.lr, x.hrow, i === 0 && styles.first)}>
                        <div className={styles.tx}>
                          <b>{t.name}</b>
                          <small>
                            <span className={x.mono}>{t.entity}</span>
                          </small>
                          <p className={x.hv}>{t.state}</p>
                        </div>
                      </div>
                    ))}
                    <div className={styles.tfoot}>
                      <span>{rw.page.takesOverFoot}</span>
                    </div>
                  </section>
                ) : null}
                {view.alerts.length ? (
                  <section className={styles.card} data-home-rule-alerts="">
                    <CardHead icon={Bell} title={rw.page.alerts} sub={rw.page.alertsSub} />
                    {view.alerts.map((a, i) => (
                      <div key={a.at} className={cx(styles.lr, x.hrow, i === 0 && styles.first)}>
                        <div className={styles.tx}>
                          <b>{a.title}</b>
                          <small>{a.line}</small>
                          <p className={x.hv}>{a.detail}</p>
                          {a.answers ? <p className={x.hv}>{a.answers}</p> : null}
                        </div>
                      </div>
                    ))}
                  </section>
                ) : null}
                {view.sets.length ? (
                  <section className={styles.card}>
                    <CardHead icon={SlidersVertical} title={rw.page.sets} sub={rw.page.setsSub} />
                    {view.sets.map((s, i) => (
                      <HomeLink
                        key={s.value}
                        target={{ kind: 'device', device: s.device }}
                        className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}
                      >
                        <div className={styles.tx}>
                          <b>{names.device(s.device) ?? s.text}</b>
                          {names.value(s.value) ? <small>{names.value(s.value)?.name}</small> : null}
                        </div>
                        <Icon icon={ChevronRight} size={16} />
                      </HomeLink>
                    ))}
                  </section>
                ) : null}
                {view.settings.length ? (
                  <section className={styles.card}>
                    <CardHead icon={Settings} title={rw.page.settings} sub={view.settingsSub} />
                    {view.settings.map((s, i) => (
                      <div key={s.word} className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}>
                        <div className={styles.tx}>
                          <b>{s.name}</b>
                          <small>{s.range}</small>
                        </div>
                        <span className={x.figure}>{s.value}</span>
                      </div>
                    ))}
                    <div className={styles.tfoot}>
                      <span>{homeRuleSettingsLine(r.role, null, r.home, o)}</span>
                    </div>
                  </section>
                ) : null}
                {workshop ? (
                  <RuleSkipped
                    key={`skipped:${workshop.box}:${d.rule}`}
                    at={workshop}
                    rule={d.rule}
                    body={d.body}
                  />
                ) : null}
              </div>
            </div>
            {r.may ? (
              <div className={x.actionBar}>
                <button
                  type="button"
                  className={cx(styles.btn, x.danger)}
                  onClick={() => setAsking(true)}
                  data-home-rule-delete=""
                >
                  {rw.page.delete}
                </button>
                <span className={x.actionNote}>{view.deleteNote}</span>
              </div>
            ) : null}
            <Modal open={asking} onOpenChange={(open) => !open && setAsking(false)}>
              <ModalTitle className={x.askTitle}>{view.deleteAsk}</ModalTitle>
              <div className={x.askActs}>
                <button
                  type="button"
                  className={cx(styles.btn, x.dangerConfirm)}
                  disabled={remove.isPending}
                  onClick={() =>
                    remove.mutate(d.rule, {
                      onSuccess: () => {
                        setAsking(false);
                        void navigate({ to: rulesListPath(r) } as never);
                      },
                      onError: () => toast.show(rw.note.failed),
                    })
                  }
                  data-home-rule-delete-yes=""
                >
                  {rw.page.deleteYes}
                </button>
                <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
                  {rw.page.cancel}
                </button>
              </div>
            </Modal>
          </>
        ) : null}
      </div>
    </>
  );
}

/* Scenes --------------------------------------------------------------------------------------------------------- */

/**
 * A room's scene buttons (its page's `scenes`), or the whole home's on Rooms (`room` null): pressing one sets it, the
 * button waits with a spinner, and a line under the buttons says how it went. While control is paused the buttons
 * grey. Without scenes there is no card, except for an owner or admin with an assistant here, who may ask for some.
 * From 2.40 a scene may also play on players and screens: its button says so to screen readers, a press whose steps ask
 * this person asks first, and the line names the players whose steps didn't go, with each step's outcome below it.
 */
export function ScenesCard({
  room,
  roomName,
  scenes,
  dusk = false,
}: {
  room: string | null;
  roomName: string | null;
  scenes: readonly { scene: string; name: string }[];
  /** In a room's dusk header (RoomCards): the same buttons, editor and line, without the card around them. */
  dusk?: boolean;
}) {
  const r = useHomeRulesHere();
  const rw = useLocaleWords(homeRulesWords);
  const ew = useLocaleWords(homeRuleEditorWords);
  const { ctx } = useHomeControls();
  const pressOptions = useHomeScenePressOptions();
  const { press, apply, clear, ask, answer } = useHomeSceneApply(r?.app ?? null, pressOptions);
  const spoken = homeMediaScenesSpoken(pressOptions.minor);
  // Owners and admins change the scenes here: Edit scenes turns the buttons into their editors, New scene adds one.
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<{ scene: string | null } | null>(null);
  // From 2.40 the rows say which scenes play on players and screens and which ask first, so everyone reads them.
  const rows = useHomeScenes(r?.app ?? null, room, !!r && (spoken || (r.may && (editing || open !== null))));
  const listId = useId();
  const shown = useMemo(() => {
    if (!spoken || !rows.data) return scenes;
    // A scene of player steps only may be missing from a room's page; the scenes' own list has it.
    const extra = rows.data.filter((row) => row.media && !scenes.some((s) => s.scene === row.scene));
    return extra.length ? [...scenes, ...extra] : scenes;
  }, [spoken, rows.data, scenes]);
  const rowOf = (scene: string) => (spoken ? (rows.data?.find((s) => s.scene === scene) ?? null) : null);
  const media = spoken && (rows.data?.some((s) => s.media) ?? false);
  const names = useSceneMediaNames(media);
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const line =
    press && press.state !== 'sending'
      ? homeSceneLine(
          shown.find((s) => s.scene === press.scene)?.name ?? '',
          press.state === 'done'
            ? press.output
            : press.state === 'paused'
              ? { paused: true }
              : { failed: true },
          { ...(r?.o ?? {}), player: names.player },
        )
      : null;
  const after = line?.clearAfterMs ?? null;
  // A good press says so for a few seconds; one that went partly stays until the next press.
  useEffect(() => {
    if (after === null) return;
    const timer = setTimeout(() => clearRef.current(), after);
    return () => clearTimeout(timer);
  }, [after]);
  if (!r) return null;
  if (!shown.length && !r.may) return null;
  const opened = open?.scene ? (rows.data?.find((s) => s.scene === open.scene) ?? null) : null;
  const off = ctx.paused || !ctx.reachable;
  const outcome = press?.state === 'done' ? press.output.outcome : null;
  const k = dusk ? DUSK_SCENES : CARD_SCENES;
  const tools = r.may ? (
    <>
      {shown.length ? (
        <button
          type="button"
          className={dusk ? d.sceneTool : cx(styles.btn, styles.small, styles.ghost, x.edit)}
          aria-pressed={editing}
          onClick={() => setEditing((on) => !on)}
          data-home-scenes-edit=""
        >
          <Icon icon={Pencil} size={15} />
          {ew.open.editScenes}
        </button>
      ) : null}
      <button
        type="button"
        className={dusk ? d.sceneTool : cx(styles.btn, styles.small, styles.ghost)}
        onClick={() => setOpen({ scene: null })}
        data-home-scene-new=""
      >
        <Icon icon={Plus} size={16} />
        {ew.open.newScene}
      </button>
    </>
  ) : null;
  return (
    <section className={dusk ? d.scenesHere : styles.card} data-home-scenes={room ?? 'home'}>
      {dusk ? null : (
        <CardHead
          icon={Sparkle}
          title={rw.scenes.title}
          sub={room ? rw.scenes.sub : rw.scenes.wholeHome}
          end={tools}
          endClass={x.sceneTools}
        />
      )}
      <div className={dusk ? d.scenesBody : styles.pad}>
        {shown.length ? (
          <fieldset className={k.scenes} aria-label={rw.scenes.label}>
            {shown.map((s) => {
              const row = rowOf(s.scene);
              const markId = sceneMarkId(listId, s.scene);
              const marked = !!row?.media;
              const mine = press?.scene === s.scene;
              const busy = mine && press?.state === 'sending';
              const done = mine && line && (outcome === 'confirmed' || outcome === 'on_its_way');
              const part = mine && line?.warn;
              return editing ? (
                <button
                  key={s.scene}
                  type="button"
                  className={k.scene}
                  aria-label={fillWords(ew.scene.edit, { name: s.name })}
                  onClick={() => setOpen({ scene: s.scene })}
                  data-home-scene-open={s.scene}
                >
                  <Icon icon={Pencil} size={15} />
                  {s.name}
                </button>
              ) : (
                <button
                  key={s.scene}
                  type="button"
                  className={cx(k.scene, busy && k.sceneBusy, done && k.sceneDone, part && k.scenePart)}
                  disabled={off}
                  aria-busy={busy || undefined}
                  aria-describedby={marked ? markId : undefined}
                  onClick={() => {
                    if (!busy) void apply({ scene: s.scene, name: s.name, row });
                  }}
                  data-home-scene={s.scene}
                >
                  {busy ? <i className={c.spin} aria-hidden="true" /> : null}
                  {done ? <Icon icon={Check} size={16} /> : null}
                  {part ? <Icon icon={TriangleAlert} size={16} /> : null}
                  {s.name}
                  {marked ? <SceneMediaMark id={markId} row={row} o={r.o} /> : null}
                </button>
              );
            })}
          </fieldset>
        ) : (
          <p className={k.sceneNone}>{rw.scenes.none}</p>
        )}
        {dusk && tools ? <div className={d.sceneTools}>{tools}</div> : null}
        <div aria-live="polite" data-home-scene-line="" className={dusk ? d.sceneLineHere : undefined}>
          {line ? (
            <p className={cx(k.sceneLine, outcome === 'confirmed' && k.ok, line.warn && k.warn)}>
              {line.warn ? (
                <Icon icon={TriangleAlert} size={15} />
              ) : outcome === 'confirmed' ? (
                <Icon icon={Check} size={15} />
              ) : outcome === 'on_its_way' ? (
                <i className={c.spin} aria-hidden="true" />
              ) : null}
              <span>{line.text}</span>
            </p>
          ) : null}
        </div>
        {line?.warn && press?.state === 'done' ? (
          <SceneMediaOutcomes
            media={press.output.media}
            steps={press.steps}
            names={names}
            o={r.o}
            dusk={dusk}
          />
        ) : null}
      </div>
      <SceneAskDialog ask={ask} answer={answer} names={names} o={r.o} />
      {r.may ? (
        <SceneEditorDialog
          open={open !== null && (open.scene === null || opened !== null)}
          onClose={() => setOpen(null)}
          scene={opened}
          room={room}
          roomName={roomName}
        />
      ) : null}
    </section>
  );
}

/** A scenes card's look: its own card, or a room's dusk header (RoomCards). */
const CARD_SCENES = {
  scenes: x.scenes,
  scene: x.scene,
  sceneBusy: x.sceneBusy,
  sceneDone: x.sceneDone,
  scenePart: x.scenePart,
  sceneNone: x.sceneNone,
  sceneLine: x.sceneLine,
  ok: x.ok,
  warn: x.warn,
};
const DUSK_SCENES: typeof CARD_SCENES = {
  scenes: d.scenes,
  scene: d.scene,
  sceneBusy: d.sceneBusy,
  sceneDone: d.sceneDone,
  scenePart: d.scenePart,
  sceneNone: d.sceneNone,
  sceneLine: d.sceneLine,
  ok: d.ok,
  warn: d.warn,
};

/** The whole home's scenes, on Rooms under the tiles. */
export function HomeScenesCard() {
  const r = useHomeRulesHere();
  const q = useHomeScenes(r?.app ?? null, null, !!r);
  if (!r || !q.data) return null;
  return <ScenesCard room={null} roomName={null} scenes={q.data} />;
}
