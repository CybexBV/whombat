/**
 * A shared Home box's automations and scenes on the web (Home API 2.1; the design in
 * docs/design-handoff/home-automations/): the Automations tab with its switch-over card, its groups and each
 * automation as a sentence with its last run, where it stands with Home Assistant and its switch; an automation's own
 * page; the switch-over page; a room's automations; and the Scenes card in a room and on Rooms. Everything here reads
 * the Home box over the person's own session (`useHomeBoxHere().app`), so a Whombat's own Home (Home API 1) never
 * shows any of it.
 */

import { useQueries, useQuery } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { BrandMark } from '@whombat/brand/react';
import {
  type HomeBoxApi,
  type HomeRuleNames,
  type HomeRulePageRunView,
  type HomeRulesShow,
  type HomeRunMark,
  type HomeSwitchOverView,
  type HomeViewOptions,
  homeRoomRulesCount,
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
  homeRulesSpoken,
  homeRulesTabView,
  homeRulesWords,
  homeSceneLine,
  homeSince,
  homeSwitchOverCard,
  homeSwitchOverView,
  homeTakeOverView,
  NO_RULE_NAMES,
  type Overview,
} from '@whombat/client/home-box';
import { homeBoxQueryKey } from '@whombat/client/home-box/react';
import {
  fillWords,
  type HomeAppApi,
  homeAppError,
  homeBoxName,
  homeFlowsShown,
  homeFlowsWords,
  homeMoveAiSpoken,
  homeOperationReviewsMay,
  homeOperationReviewsSpoken,
} from '@whombat/client/home-box-app';
import {
  type HomeRuleSwitching,
  type HomeRulesAll,
  homeAppQueryKey,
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
  ChevronRight,
  CircleMinus,
  Clock,
  Cloud,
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
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import { useHomeApi, useHomeBoxHere } from '../homeBoxApp/context';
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
import { SceneEditorDialog } from './HomeRuleEditor';
import { homeRuleReuseShown, RuleReuse } from './HomeRuleReuse';
import x from './HomeRules.module.css';
import styles from './HomeSection.module.css';
import { CheckNeededHere, TakeOverChecks } from './HomeTakeOver';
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
  BackLink,
  HomeLink,
  homeRuleEditPath,
  homeRulePath,
  homeSwitchOverPath,
  Problem,
  ShadowLine,
  Template,
  type Words,
} from './homeParts';
import { type HomeRulesHere, RulesContext, RulesDemandContext, useHomeRulesHere } from './homeRulesContext';

type RulesWords = ReturnType<typeof homeRulesWords>;

const NO_DEVICES: never[] = [];

/* What every automation screen shares ----------------------------------------------------------------------------- */

export { useHomeRulesHere };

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
 * the counts and the switch-over are whole), the names their lines use, the switch's waiting and refusals (so a switch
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
  const switching = useHomeRuleSwitch(app, { reviews });
  const canFetch =
    spoken &&
    (eager || demanded || switching.checkNeeded !== null || switching.review !== null) &&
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
      o: { ...o, names, agent: null },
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
  return { stillInHa: all ? homeSwitchOverView(all).counts.still > 0 : true };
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

/** The switch: acts at once both ways; while the Home box switches Home Assistant's version it waits, hollow. */
function RuleSwitch({
  rule,
  on,
  label,
  switching,
}: {
  rule: string;
  on: boolean;
  label: string;
  switching: HomeRuleSwitching;
}) {
  const pending = switching.pending.get(rule) ?? null;
  const shown = pending ? pending === 'on' : on;
  return (
    <button
      type="button"
      role="switch"
      className={cx(c.toggle, pending && c.pend)}
      aria-checked={shown}
      aria-label={label}
      aria-busy={pending ? true : undefined}
      onClick={() => {
        if (!pending) void switching.set(rule, !on);
      }}
      data-home-rule-switch={rule}
    />
  );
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

/** One automation as its sentence, with its last run and why, where it stands with Home Assistant, and its switch. */
function RuleRow({ row, first }: { row: HomeRulesAll['rules'][number]; first: boolean }) {
  const r = useHomeRulesHere() as HomeRulesHere;
  const rw = useLocaleWords(homeRulesWords);
  const pending = r.switching.pending.get(row.rule) ?? null;
  const failed = r.switching.failed.has(row.rule);
  const view = homeRuleRowView(row, { ...r.o, switching: pending, failed });
  // Handed back and not taken yet: the note says where it stands, so the Home Assistant line would only repeat it.
  const ha = row.problem?.problem === 'counterpart' ? null : view.ha;
  const lock = homeRuleLockView(row, r.o);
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
          <RuleSwitch rule={row.rule} on={row.on} label={view.switchLabel} switching={r.switching} />
        ) : (
          <span className={cx(styles.val, !row.on && styles.off)} data-home-rule-word={row.on ? 'on' : 'off'}>
            {row.on ? rw.tab.on : rw.tab.off}
          </span>
        )}
      </div>
      {view.note ? (
        <p className={x.note} data-home-rule-note="">
          <Icon icon={TriangleAlert} size={15} />
          <span>{view.note}</span>
        </p>
      ) : null}
    </div>
  );
}

/* The tab -------------------------------------------------------------------------------------------------------- */

/** The bar of the switch-over: Home runs, needs a look, Home Assistant still runs, off in both; its figures its label. */
function SwitchOverBar({ view }: { view: HomeSwitchOverView }) {
  const parts = [
    ['taken', x.done],
    ['look', x.look],
    ['still', x.ha],
    ['both', x.both],
  ] as const;
  return (
    <div className={x.prog} role="img" aria-label={view.barLabel} data-home-switchover-bar="">
      {parts.map(([key, cls]) =>
        view.counts[key] ? <i key={key} className={cls} style={{ flex: view.counts[key] }} /> : null,
      )}
    </div>
  );
}

export function AutomationsTab({ w }: { w: Words }) {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const rw = useLocaleWords(homeRulesWords);
  const ew = useLocaleWords(homeRuleEditorWords);
  const fw = useLocaleWords(homeFlowsWords);
  const [find, setFind] = useState('');
  const [show, setShow] = useState<HomeRulesShow>('all');
  if (!r) return null;
  if (r.rules.isError)
    return <Problem w={w} text={rw.tab.loadError} onRetry={() => void r.rules.refetch()} />;
  const all = r.rules.data?.rules;
  if (!all) return null;
  const card = homeSwitchOverCard(all, r.o);
  const view = homeRulesTabView(all, { ...r.o, show, find, roomOrder: r.roomOrder });
  // Flows and Scripts show for this person exactly as their cards decide it; the way to them follows the same rule.
  const flows =
    !!here &&
    homeFlowsShown({ minor: r.minor, role: r.role, connected: here.state.phase === 'open' }).view === 'shown';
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
      {card ? (
        <Link
          to={homeSwitchOverPath(r.base) as never}
          className={cx(styles.card, x.sov)}
          data-home-switchover-card=""
        >
          <span className={styles.ic} aria-hidden="true">
            <Icon icon={ArrowLeftRight} size={18} />
          </span>
          <span className={x.sovText}>
            <b>{rw.card.title}</b>
            <small>
              {card.line}
              {card.look ? <span className={styles.warnText}> {card.look}</span> : null}
            </small>
            <SwitchOverBar view={homeSwitchOverView(all, r.o)} />
          </span>
          <span className={x.go}>
            {rw.card.open}
            <Icon icon={ChevronRight} size={16} />
          </span>
        </Link>
      ) : null}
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
              {ew.open.newRule}
            </Link>
          </span>
        ) : null}
      </div>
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
        <section key={g.key} className={styles.stack} aria-labelledby={`home-rules-${g.key}`}>
          <div className={styles.floor}>
            <h2 id={`home-rules-${g.key}`}>{g.title}</h2>
            <span>{rw.tab.count(g.rules.length)}</span>
          </div>
          <div className={styles.card} data-home-rules-group={g.key}>
            {g.rules.map((row, i) => (
              <RuleRow key={row.rule} row={row} first={i === 0} />
            ))}
          </div>
        </section>
      ))}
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

/** Automations here, at the end of a room's page: that room's automations as the tab shows them, and All automations. */
export function RoomRules({ room }: { room: string }) {
  const r = useHomeRulesHere();
  const rw = useLocaleWords(homeRulesWords);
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
          <HomeLink
            target={{ kind: 'tab', tab: 'automations' }}
            className={cx(styles.btn, styles.small, styles.ghost)}
          >
            {rw.room.all}
          </HomeLink>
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
}: {
  icon: LucideIcon;
  title: string;
  sub?: string | null;
  warn?: boolean;
  end?: ReactNode;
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
      {end ? <div className={x.chEnd}>{end}</div> : null}
    </div>
  );
}

export function RulePage({ rule, w, banner }: { rule: string; w: Words; banner: ReactNode }) {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const { language } = useWebI18n();
  const rw = useLocaleWords(homeRulesWords);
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
  const failedNote = failed ? rw.note.notTaken : null;
  const problem = d ? homeRuleProblemNote(d, o) : null;
  const gone = detail.isError && homeAppError(detail.error)?.code === 'not_found';
  const lock = d ? homeRuleLockView(d, o) : null;
  const checkLine = d ? homeRuleCheckLine(d, { ...o, holding }) : null;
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
      <BackLink target={{ kind: 'tab', tab: 'automations' }} label={rw.page.back} />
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
                <RuleSwitch rule={d.rule} on={d.on} label={d.name} switching={r.switching} />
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
                <Link to={homeSwitchOverPath(r.base) as never} className={t.checkLink}>
                  {checkLine}
                </Link>
              </p>
            ) : null}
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
            {r.may && homeOperationReviewsHere(r) ? (
              <RuleOperationsCard key={`operations:${d.rule}`} r={r} rule={d.rule} on={d.on} />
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
                        void navigate({ to: `${r.base}/automations` } as never);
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

/* The switch-over page ------------------------------------------------------------------------------------------- */

const SECTION_ICONS: Record<HomeSwitchOverView['sections'][number]['section'], LucideIcon> = {
  look: TriangleAlert,
  still: Cloud,
  taken: Check,
  both: CircleMinus,
};

/** Whether Home Assistant answers the Home box now: an admin's read, so only owners and admins see it. */
function HaAnswers({ app, rw, o }: { app: HomeAppApi; rw: RulesWords; o: HomeViewOptions }) {
  const q = useQuery({
    queryKey: homeAppQueryKey('homeAssistant'),
    queryFn: () => app.call('homeAssistant', {}),
    staleTime: 30_000,
    retry: false,
  });
  const conn = q.data?.connection;
  if (!conn) return null;
  const ok = conn.state === 'ok';
  return (
    <span className={styles.live} data-home-ha-answers={ok ? 'yes' : 'no'}>
      <span className={cx(styles.st, ok ? styles.stOk : styles.stWarn)} aria-hidden="true" />
      {ok
        ? rw.switchOver.answers
        : fillWords(rw.switchOver.unreachable, { time: homeSince(conn.checked, o) })}
    </span>
  );
}

export function SwitchOverPage({ w, banner }: { w: Words; banner: ReactNode }) {
  const r = useHomeRulesHere();
  const rw = useLocaleWords(homeRulesWords);
  if (!r) return null;
  const all = r.rules.data?.rules;
  // From 2.14 a rule takes over only once its check matched: those still checked come first, with their checks.
  const take =
    all && homeRuleChecksSpoken({ major: 2, minor: r.minor })
      ? homeTakeOverView(all, { ...r.o, role: r.role })
      : null;
  const checking = take && take.rules.size > 0 ? take : null;
  const rest = all && checking ? all.filter((row) => !checking.rules.has(row.rule)) : all;
  const view = rest ? homeSwitchOverView(rest, { ...r.o, role: r.role, roomOrder: r.roomOrder }) : null;
  const s = rw.switchOver;
  return (
    <div className={checking ? t.movePage : undefined}>
      <BackLink target={{ kind: 'tab', tab: 'automations' }} label={rw.page.back} />
      {checking ? (
        <p className={t.kick}>
          <BrandMark mark="homeassistant" size={14} />
          {checking.kick}
        </p>
      ) : null}
      <div className={styles.top}>
        <h1 className={cx(styles.title, !checking && styles.titleSmall)}>
          {checking ? checking.title : s.title}
        </h1>
      </div>
      <p className={cx(styles.sub, checking && t.moveLead)}>
        <span>{checking ? checking.lead : s.sub}</span>
        {r.may ? <HaAnswers app={r.app} rw={rw} o={r.o} /> : null}
      </p>
      <div className={styles.body}>
        {banner}
        {r.rules.isError ? (
          <Problem w={w} text={rw.tab.loadError} onRetry={() => void r.rules.refetch()} />
        ) : view && view.total === 0 && !checking ? (
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{s.none}</span>
            </div>
          </section>
        ) : view ? (
          <>
            {checking ? <TakeOverChecks r={r} view={checking} /> : null}
            {checking ? null : (
              <section className={styles.card}>
                <div className={x.sovTop}>
                  <div>
                    <div className={x.sovFigure}>
                      {view.counts.taken}
                      <small>{fillWords(s.of, { count: String(view.total) })}</small>
                    </div>
                    <div className={x.sovLabel}>{s.runBy}</div>
                  </div>
                  <div className={x.bar}>
                    <SwitchOverBar view={view} />
                    <div className={x.key} aria-hidden="true">
                      <span>
                        <i className={x.done} />
                        {fillWords(s.keyTaken, { count: String(view.counts.taken) })}
                      </span>
                      <span>
                        <i className={x.look} />
                        {fillWords(s.keyLook, { count: String(view.counts.look) })}
                      </span>
                      <span>
                        <i className={x.ha} />
                        {fillWords(s.keyStill, { count: String(view.counts.still) })}
                      </span>
                      <span>
                        <i className={x.both} />
                        {fillWords(s.keyBoth, { count: String(view.counts.both) })}
                      </span>
                    </div>
                  </div>
                </div>
              </section>
            )}
            <ShadowLine text={checking ? checking.foot : s.explain} icon={checking ? ArrowLeftRight : Info} />
            {view.sections.map((sec) => (
              <section key={sec.section} className={styles.card} data-home-switchover-section={sec.section}>
                <CardHead
                  icon={SECTION_ICONS[sec.section]}
                  title={`${sec.title} · ${sec.rows.length}`}
                  sub={sec.sub}
                  warn={sec.section === 'look'}
                />
                {sec.groups.map((g) => (
                  <div key={g.key} data-home-switchover-room={g.key}>
                    <div className={x.sovRoom}>{g.title}</div>
                    {g.rows.map((row) => {
                      const pending = r.switching.pending.get(row.rule.rule) ?? null;
                      const note = sec.section === 'look' ? homeRuleProblemNote(row.rule, r.o) : null;
                      return (
                        <div
                          key={row.entity}
                          className={cx(styles.lr, x.hrow)}
                          data-home-switchover-row={row.entity}
                        >
                          <div className={styles.tx}>
                            <b>{row.name}</b>
                            <small>
                              <span className={x.mono}>{row.entity}</span> · {row.state}
                            </small>
                            <p className={x.hv}>
                              {s.homesVersion}{' '}
                              <Link to={homeRulePath(r.base, row.rule.rule) as never}>{row.rule.name}</Link>.{' '}
                              {row.rule.says}
                            </p>
                          </div>
                          {row.action ? (
                            <div className={x.act}>
                              <button
                                type="button"
                                className={cx(styles.btn, styles.small, !row.action.on && styles.ghost)}
                                disabled={pending !== null}
                                aria-busy={pending !== null || undefined}
                                onClick={() => void r.switching.set(row.rule.rule, row.action?.on ?? false)}
                                data-home-switchover-act={row.action.on ? 'on' : 'off'}
                              >
                                {pending ? <i className={c.spin} aria-hidden="true" /> : null}
                                {row.action.label}
                              </button>
                            </div>
                          ) : null}
                          {note ? (
                            <p className={x.note}>
                              <Icon icon={TriangleAlert} size={15} />
                              <span>{note}</span>
                            </p>
                          ) : null}
                        </div>
                      );
                    })}
                  </div>
                ))}
              </section>
            ))}
            <ShadowLine text={s.notBrought} icon={Info} />
            {r.may ? <ImportGapsCard r={r} /> : null}
            {r.may ? <SwitchOverLighting r={r} /> : null}
          </>
        ) : null}
      </div>
    </div>
  );
}

/* Scenes --------------------------------------------------------------------------------------------------------- */

/**
 * A room's scene buttons (its page's `scenes`), or the whole home's on Rooms (`room` null): pressing one sets it, the
 * button waits with a spinner, and a line under the buttons says how it went. While control is paused the buttons
 * grey. Without scenes there is no card, except for an owner or admin with an assistant here, who may ask for some.
 */
export function ScenesCard({
  room,
  roomName,
  scenes,
}: {
  room: string | null;
  roomName: string | null;
  scenes: readonly { scene: string; name: string }[];
}) {
  const r = useHomeRulesHere();
  const rw = useLocaleWords(homeRulesWords);
  const ew = useLocaleWords(homeRuleEditorWords);
  const { ctx } = useHomeControls();
  const { press, apply, clear } = useHomeSceneApply(r?.app ?? null);
  // Owners and admins change the scenes here: Edit scenes turns the buttons into their editors, New scene adds one.
  const [editing, setEditing] = useState(false);
  const [open, setOpen] = useState<{ scene: string | null } | null>(null);
  const rows = useHomeScenes(r?.app ?? null, room, !!r?.may && (editing || open !== null));
  const clearRef = useRef(clear);
  clearRef.current = clear;
  const line =
    press && press.state !== 'sending'
      ? homeSceneLine(
          scenes.find((s) => s.scene === press.scene)?.name ?? '',
          press.state === 'done'
            ? press.output
            : press.state === 'paused'
              ? { paused: true }
              : { failed: true },
          r?.o ?? {},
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
  if (!scenes.length && !r.may) return null;
  const opened = open?.scene ? (rows.data?.find((s) => s.scene === open.scene) ?? null) : null;
  const off = ctx.paused || !ctx.reachable;
  const outcome = press?.state === 'done' ? press.output.outcome : null;
  return (
    <section className={styles.card} data-home-scenes={room ?? 'home'}>
      <CardHead
        icon={Sparkle}
        title={rw.scenes.title}
        sub={room ? rw.scenes.sub : rw.scenes.wholeHome}
        end={
          r.may ? (
            <>
              {scenes.length ? (
                <button
                  type="button"
                  className={cx(styles.btn, styles.small, styles.ghost, x.edit)}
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
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() => setOpen({ scene: null })}
                data-home-scene-new=""
              >
                <Icon icon={Plus} size={16} />
                {ew.open.newScene}
              </button>
            </>
          ) : null
        }
      />
      <div className={styles.pad}>
        {scenes.length ? (
          <fieldset className={x.scenes} aria-label={rw.scenes.label}>
            {scenes.map((s) => {
              const mine = press?.scene === s.scene;
              const busy = mine && press?.state === 'sending';
              const done = mine && line && (outcome === 'confirmed' || outcome === 'on_its_way');
              const part = mine && line?.warn;
              return editing ? (
                <button
                  key={s.scene}
                  type="button"
                  className={x.scene}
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
                  className={cx(x.scene, busy && x.sceneBusy, done && x.sceneDone, part && x.scenePart)}
                  disabled={off}
                  aria-busy={busy || undefined}
                  onClick={() => {
                    if (!busy) void apply(s.scene);
                  }}
                  data-home-scene={s.scene}
                >
                  {busy ? <i className={c.spin} aria-hidden="true" /> : null}
                  {done ? <Icon icon={Check} size={16} /> : null}
                  {part ? <Icon icon={TriangleAlert} size={16} /> : null}
                  {s.name}
                </button>
              );
            })}
          </fieldset>
        ) : (
          <p className={x.sceneNone}>{rw.scenes.none}</p>
        )}
        <div aria-live="polite" data-home-scene-line="">
          {line ? (
            <p className={cx(x.sceneLine, outcome === 'confirmed' && x.ok, line.warn && x.warn)}>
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
      </div>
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

/** The whole home's scenes, on Rooms under the tiles. */
export function HomeScenesCard() {
  const r = useHomeRulesHere();
  const q = useHomeScenes(r?.app ?? null, null, !!r);
  if (!r || !q.data) return null;
  return <ScenesCard room={null} roomName={null} scenes={q.data} />;
}
