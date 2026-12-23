/**
 * The contract's shapes the drawing reads, as plain TypeScript (Whombat `@whombat/core` `desk-screens.ts` and
 * `desk-glance.ts`). They mirror the zod types member for member — a test keeps both assignable to each other — so the
 * box's console can take this package's source without zod or core.
 */
import type { ScreenSize, WidgetType } from './specs';

/* The layout ------------------------------------------------------------------------------------------------------ */

export type DeskTurn = 'touch' | '30s' | '60s';
export type DeskPopups = 'all' | 'problems' | 'none';
/** What a locked screen shows: the clock alone, the widgets without private words, or everything. */
export type DeskLockedView = 'time' | 'summary' | 'everything';
export type DeskViewTone = 'ok' | 'warn' | 'bad' | 'off';
export type DeskAttentionTone = 'bad' | 'warn';
export type LookResearchState = 'looking' | 'found' | 'fixing' | 'fixed' | 'failed';

export interface DeskWidget {
  id: string;
  type: WidgetType;
  ref?: string | undefined;
  opts: Record<string, string>;
  x: number;
  y: number;
  w: number;
  h: number;
}

export type Weekday = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';

/** When a page is in the turning: `from`–`to` (`HH:MM`) in the person's zone, on `days` (every day without). */
export interface DeskPageShow {
  from: string;
  to: string;
  days?: Weekday[] | undefined;
}

export interface DeskPage {
  id: string;
  name: string;
  layouts: Record<string, DeskWidget[]>;
  last: string;
  show?: DeskPageShow | undefined;
}

export interface DeskLayout {
  pages: DeskPage[];
  turn: DeskTurn;
  size: ScreenSize;
}

/* The views ------------------------------------------------------------------------------------------------------- */

export interface DeskImage {
  thing: string;
  ref: string;
  shape: 'poster' | 'wide' | 'square';
  alt?: string | undefined;
}

export interface DeskViewFigure {
  value: string;
  unit?: string | undefined;
  label: string;
  tone?: DeskViewTone | undefined;
}

/** One of a row's limits, drawn as blocks: “WEEK ▮▮▮▯ 62 % used · resets 2 Dec”. */
export interface DeskViewMeter {
  key?: string | undefined;
  pct: number;
  text: string;
  reset?: string | undefined;
  tone?: DeskViewTone | undefined;
}

export interface DeskViewRow {
  title: string;
  detail?: string | undefined;
  meta?: string | undefined;
  note?: string | undefined;
  time?: string | undefined;
  tone?: DeskViewTone | undefined;
  progress?: number | undefined;
  meters?: DeskViewMeter[] | undefined;
  mark?: string | undefined;
  state?: 'on' | 'off' | undefined;
  image?: DeskImage | undefined;
}

export interface DeskViewPoster {
  title: string;
  detail?: string | undefined;
  who?: string | undefined;
  progress?: number | undefined;
  time?: string | undefined;
  image?: DeskImage | undefined;
}

export interface DeskViewBase {
  id: string;
  title: string;
  name?: string | undefined;
  mark?: string | undefined;
  tone?: DeskViewTone | undefined;
  problem?: { text: string; detail?: string | undefined } | undefined;
  locked?: boolean | undefined;
  at?: string | undefined;
}

export interface DeskFiguresView extends DeskViewBase {
  kind: 'figures';
  items: DeskViewFigure[];
  line?: string | undefined;
  spark?: number[] | undefined;
  progress?: number | undefined;
}

export interface DeskListView extends DeskViewBase {
  kind: 'list';
  head?: string | undefined;
  progress?: number | undefined;
  rows: DeskViewRow[];
  count?: number | undefined;
  empty?: string | undefined;
}

export interface DeskPostersView extends DeskViewBase {
  kind: 'posters';
  head?: string | undefined;
  items: DeskViewPoster[];
  shape: 'poster' | 'wide' | 'square';
  empty?: string | undefined;
}

export interface DeskChartSeries {
  label?: string | undefined;
  points: (number | null)[];
  tone?: DeskViewTone | undefined;
}

export interface DeskChartView extends DeskViewBase {
  kind: 'chart';
  figure?: { value: string; rest?: string | undefined; tone?: DeskViewTone | undefined } | undefined;
  stats?: string[] | undefined;
  series: DeskChartSeries[];
  unit?: string | undefined;
  limit?: number | undefined;
  foot?: { label: string; value: string }[] | undefined;
}

export interface DeskCameraView extends DeskViewBase {
  kind: 'camera';
  image?: DeskImage | undefined;
  event?: string | undefined;
}

export interface DeskServerView extends DeskViewBase {
  kind: 'server';
  line?: string | undefined;
  state: 'ok' | 'warn' | 'bad' | 'off';
  say?: string | undefined;
  cpu?: number | undefined;
  memory?: number | undefined;
  disk?: number | undefined;
  spark?: number[] | undefined;
  range?: '1h' | '24h' | '7d' | undefined;
  stats?: string[] | undefined;
  uptime?: string | undefined;
  server: string;
}

export interface DeskTextView extends DeskViewBase {
  kind: 'text';
  body: string;
}

export interface DeskViewTile {
  label: string;
  tone: DeskViewTone;
  value?: string | undefined;
}

export interface DeskViewPhoto {
  image: DeskImage;
  caption?: string | undefined;
  time?: string | undefined;
}

export interface DeskPhotoView extends DeskViewBase {
  kind: 'photo';
  items: DeskViewPhoto[];
  every?: number | undefined;
  empty?: string | undefined;
}

export interface DeskBoardView extends DeskViewBase {
  kind: 'board';
  head?: string | undefined;
  items: DeskViewTile[];
  count?: number | undefined;
  empty?: string | undefined;
}

export interface DeskWeatherHour {
  at: string;
  temp: number;
  symbol: string;
  rainMm?: number | undefined;
}

export interface DeskWeatherDay {
  date: string;
  high: number;
  low: number;
  symbol: string;
  rainMm?: number | undefined;
}

export interface DeskWeatherView extends DeskViewBase {
  kind: 'weather';
  place?: string | undefined;
  unit: 'C' | 'F';
  now?:
    | {
        temp: number;
        symbol: string;
        text: string;
        wind?: string | undefined;
        feels?: number | undefined;
      }
    | undefined;
  today?:
    | { high: number; low: number; rainMm?: number | undefined; rainChance?: number | undefined }
    | undefined;
  hours: DeskWeatherHour[];
  days: DeskWeatherDay[];
  sun?:
    | { rise?: string | undefined; set?: string | undefined; polar?: 'day' | 'night' | undefined }
    | undefined;
  credit: string;
}

/* The Software page's flows (Whombat software-page.md) */

export type DeskFlowMakerId = 'claude' | 'openai' | 'gemini';
export type DeskFlowWho = DeskFlowMakerId | 'other';
export type DeskFlowState = 'idle' | 'queued' | 'running' | 'waiting' | 'passed' | 'failed';
export type DeskFlowElder = 'scholar' | 'tinker' | 'weaver' | 'wanderer';
export type DeskFlowPose = 'waiting' | 'thinking' | 'answered' | 'agrees' | 'doubts';
/** The poses the page draws an elder in: a seat's, or dozing on the bench while no council sits. */
export type DeskElderPose = DeskFlowPose | 'resting';
export type DeskFlowTo = 'code' | 'whombat' | 'other';
/** One place a maker's output went over the last minute, in tokens a second; another program by its name. */
export interface DeskFlowOutlet {
  to: DeskFlowTo;
  name?: string | undefined;
  rate: number;
}

/** A maker's tokens flowing into a thread, the council or a sink now; no `rate` where nothing measures it. */
export interface DeskFlowInflow {
  from: DeskFlowMakerId;
  rate?: number | undefined;
}

/** A maker's subscriptions' week together: what is left of them all in percent, of how many subscriptions. */
export interface DeskFlowWeek {
  left: number;
  of: number;
  tone?: DeskViewTone | undefined;
}

export interface DeskFlowMaker {
  id: DeskFlowMakerId;
  name: string;
  models?: string | undefined;
  /** Output tokens a second over the last minute; absent where nothing measures it. */
  rate?: number | undefined;
  /** Where that output went, the most first; absent where nothing says. */
  to?: DeskFlowOutlet[] | undefined;
  busy: number;
  /** Output tokens a minute over the last hour, oldest first. */
  minutes?: number[] | undefined;
  /** Each subscription's use this week (apps before `week` draw a bar each). */
  limits?: { label: string; pct: number; tone?: DeskViewTone | undefined }[] | undefined;
  /** What is left of all its subscriptions this week together: 300 for three untouched. */
  week?: DeskFlowWeek | undefined;
}

/** What a coding thread is busy with, read from its latest steps. */
export type DeskFlowDoing =
  | 'reading'
  | 'thinking'
  | 'editing'
  | 'testing'
  | 'fixing'
  | 'building'
  | 'shipping'
  | 'helpers'
  | 'command';
/** A part of a thread's trail: what it did for `s` seconds (nothing: nothing the page knows of); a test that failed. */
export interface DeskFlowTrailPart {
  doing?: DeskFlowDoing | undefined;
  s: number;
  failed?: boolean | undefined;
}

export interface DeskFlowThread {
  id: string;
  title: string;
  project?: string | undefined;
  who: DeskFlowWho;
  model?: string | undefined;
  state: 'working' | 'waiting' | 'starting' | 'council';
  step?: string | undefined;
  since?: string | undefined;
  helpers?: number | undefined;
  assistant?: boolean | undefined;
  /** The makers' tokens flowing into it now: its own, and its helpers' makers'. */
  inflow?: DeskFlowInflow[] | undefined;
  /** What it is busy with now, and since when. */
  doing?: DeskFlowDoing | undefined;
  doingSince?: string | undefined;
  /** Its turn waits for a command it left running. */
  held?: boolean | undefined;
  /** What it did over the last half hour, oldest first, ending at the view's time. */
  trail?: DeskFlowTrailPart[] | undefined;
}

export interface DeskFlowSeat {
  name: string;
  model: string;
  who: DeskFlowWho;
  elder: DeskFlowElder;
  pose: DeskFlowPose;
  score?: number | undefined;
  since?: string | undefined;
}

export interface DeskFlowCouncil {
  topic: string;
  project?: string | undefined;
  /** The thread leading this council (a `DeskFlowThread`'s id), when the Whombat found it. */
  thread?: string | undefined;
  round?: number | undefined;
  rounds?: number | undefined;
  since?: string | undefined;
  wrapping?: boolean | undefined;
  seats: DeskFlowSeat[];
  /** Its working seats' makers' tokens flowing into it now. */
  inflow?: DeskFlowInflow[] | undefined;
}

export interface DeskFlowCouncilLast {
  topic: string;
  project?: string | undefined;
  at: string;
  agreed?: boolean | undefined;
  scores?: { who: DeskFlowWho; score: number }[] | undefined;
}

export interface DeskFlowJob {
  label: string;
  what?: string | undefined;
  state: DeskFlowState;
  step?: string | undefined;
  progress?: number | undefined;
  etaS?: number | undefined;
  at?: string | undefined;
}

export interface DeskFlowShip {
  tests: DeskFlowJob[];
  land: { now?: DeskFlowJob | undefined; queue: string[] };
  ci: DeskFlowJob[];
  release: {
    candidate?: DeskFlowJob | undefined;
    beta?: { version: string; at?: string | undefined } | undefined;
    production?: { version: string; at?: string | undefined } | undefined;
  };
  apps: {
    platform: 'android' | 'ios';
    version?: string | undefined;
    to?: string | undefined;
    job: DeskFlowJob;
  }[];
  /** Each change on its way; a screen draws these instead of the tests, land and CI when they are there. */
  changes?: DeskFlowChange[] | undefined;
  today?: { checked: number; caught: number; joined: number; released: number } | undefined;
  night?:
    | {
        state: 'running' | 'passed' | 'failed';
        at?: string | undefined;
        others?: number | undefined;
        /** One that failed: how many nights in a row, how many tests, the first of them, and whether it is being fixed. */
        nights?: number | undefined;
        failed?: number | undefined;
        what?: string[] | undefined;
        /** None of them failed the last time before: it failed again, on something else. */
        fresh?: boolean | undefined;
        fix?: 'working' | 'done' | undefined;
      }
    | undefined;
}

/** Where a change is on its way to people. */
export type DeskFlowStop = 'check' | 'join' | 'release' | 'out';
/** How a change is at its stop. */
export type DeskFlowChangeState = 'running' | 'waiting' | 'fixing' | 'passed';

/** A change on its way: one branch of a project, from its checks to a release, named after its thread. */
export interface DeskFlowChange {
  id: string;
  project?: string | undefined;
  branch?: string | undefined;
  title?: string | undefined;
  /** The thread at work on it (a `DeskFlowThread`'s id). */
  thread?: string | undefined;
  stop: DeskFlowStop;
  state: DeskFlowChangeState;
  done?: number | undefined;
  of?: number | undefined;
  etaS?: number | undefined;
  where?: string | undefined;
  ahead?: number | undefined;
  /** Why it came back from a check (`fixing`): the machine couldn't run it. Without, the check found something. */
  cause?: 'machine' | undefined;
  /** Whether its project's releases come through the feed: without, `out` means joined. */
  ships?: boolean | undefined;
  at?: string | undefined;
}

/** Something of the page's at work on a machine now: a build step there, or the threads its T3 Code runs. */
export interface DeskFlowMachineWork {
  kind: 'tests' | 'land' | 'ci' | 'candidate' | 'app' | 'code';
  label?: string | undefined;
  what?: string | undefined;
  step?: string | undefined;
  state: DeskFlowState;
  platform?: 'android' | 'ios' | undefined;
  n?: number | undefined;
  helpers?: number | undefined;
  etaS?: number | undefined;
}

/** A machine the software is made on: how busy it is now and over the last hour, and what of the page runs there. */
export interface DeskFlowMachine {
  id: string;
  name: string;
  mark?: string | undefined;
  state: 'ok' | 'warn' | 'bad' | 'off';
  model?: string | undefined;
  threads?: number | undefined;
  cpu?: number | undefined;
  memory?: number | undefined;
  memoryUsedGb?: number | undefined;
  memoryGb?: number | undefined;
  diskPct?: number | undefined;
  tempC?: number | undefined;
  hot?: boolean | undefined;
  upS?: number | undefined;
  cpuLine?: number[] | undefined;
  memoryLine?: number[] | undefined;
  work?: DeskFlowMachineWork[] | undefined;
  /** What keeps it busy when nothing of the page does. */
  busyWith?: string[] | undefined;
}

/** What Whombat's own assistant is doing right now; `what` is absent on a locked screen. */
export interface DeskFlowWhombat {
  what?: string | undefined;
  active: boolean;
}

/** A coding thread finished today, shown in the calm state; absent on a locked screen. */
export interface DeskFlowDone {
  title: string;
  who: DeskFlowWho;
  at?: string | undefined;
}

export type DeskFlowNewsKind =
  | 'started'
  | 'done'
  | 'waits'
  | 'council'
  | 'round'
  | 'councilDone'
  | 'passed'
  | 'failed'
  | 'landed'
  | 'beta'
  | 'app';

/** The newest thing that happened on the page; `what` is absent on a locked screen. */
export interface DeskFlowNews {
  kind: DeskFlowNewsKind;
  at: string;
  what?: string | undefined;
  where?: string | undefined;
  platform?: 'android' | 'ios' | undefined;
  i?: number | undefined;
  n?: number | undefined;
}

export interface DeskFlowsView extends DeskViewBase {
  kind: 'flows';
  makers: DeskFlowMaker[];
  threads: DeskFlowThread[];
  more?: number | undefined;
  done?: number | undefined;
  doneList?: DeskFlowDone[] | undefined;
  council?: DeskFlowCouncil | undefined;
  councils?: DeskFlowCouncil[] | undefined;
  councilLast?: DeskFlowCouncilLast | undefined;
  councilsToday?: number | undefined;
  ship?: DeskFlowShip | undefined;
  /**
   * Where tokens go besides the threads and the council, each only while they flow: Whombat's own keys, and every
   * other client with the coding tokens no thread here takes. Absent from an older runtime, which leaves the screen to
   * share each maker's `to` over its work.
   */
  sinks?: { whombat: DeskFlowInflow[]; elsewhere: DeskFlowInflow[] } | undefined;
  whombat?: DeskFlowWhombat | undefined;
  /** The machines the software is made on; without them `machinesState` says why (none to show, or not read now). */
  machines?: DeskFlowMachine[] | undefined;
  machinesState?: 'none' | 'down' | undefined;
  /** The newest thing that happened, for the line at the top. */
  news?: DeskFlowNews | undefined;
  missing?: ('models' | 'code' | 'builds')[] | undefined;
  /** Connected, but it didn't answer just now. */
  down?: ('models' | 'code' | 'builds')[] | undefined;
}

/* A Home box's widgets (Whombat home.md HOM-17) ------------------------------------------------------------------ */

export type DeskHomeboxShow =
  | 'room'
  | 'lights'
  | 'blinds'
  | 'climate'
  | 'energy'
  | 'charger'
  | 'ventilation'
  | 'door';
export type DeskHomeboxSign = 'sun' | 'battery' | 'grid' | 'using';

/** The Home box value words a light or blind row may set (`screen.control`'s `control`). */
export interface DeskHomeboxRowControls {
  on?: string | undefined;
  level?: string | undefined;
  closed?: string | undefined;
}

/** A light, a blind, or a room's lights or blinds: its name, what it is now, a light's dot, device id and controls. */
export interface DeskHomeboxRow {
  title: string;
  value: string;
  lit?: boolean | undefined;
  device?: string | undefined;
  level?: number | undefined;
  closed?: number | undefined;
  controls?: DeskHomeboxRowControls | undefined;
}

/** A Room or Climate widget's heating set point control. */
export interface DeskHomeboxSetpoint {
  device: string;
  control: string;
  value?: number | undefined;
  min: number;
  max: number;
  step: number;
  unit: string;
}

/** A Door widget's open control (requires an unlocked screen). */
export interface DeskHomeboxDoorControl {
  device: string;
  open: string;
  isOpen?: boolean | undefined;
}

/** A part of a Home widget drawn on its own (`opts.part`): a room's scenes as buttons. */
export type DeskHomeboxPart = 'scenes';

/** A room's scene as a button: the Home box's scene id and its name. */
export interface DeskHomeboxScene {
  scene: string;
  name: string;
}

export interface DeskHomeboxFigure {
  sign: DeskHomeboxSign;
  label: string;
  value: string;
}

export interface DeskHomeboxShare {
  label: string;
  parts: { sign: DeskHomeboxSign; label: string; pct: number }[];
}

export interface DeskHomeboxView extends DeskViewBase {
  kind: 'homebox';
  show: DeskHomeboxShow;
  side?: string | undefined;
  big?: { value: string; unit?: string | undefined; rest?: string | undefined } | undefined;
  line?: string | undefined;
  figures?: DeskHomeboxFigure[] | undefined;
  share?: DeskHomeboxShare | undefined;
  rows?: DeskHomeboxRow[] | undefined;
  empty?: string | undefined;
  asOf?: string | undefined;
  paused?: boolean | undefined;
  setpoint?: DeskHomeboxSetpoint | undefined;
  door?: DeskHomeboxDoorControl | undefined;
  part?: DeskHomeboxPart | undefined;
  scenes?: DeskHomeboxScene[] | undefined;
}

export type DeskWidgetView =
  | DeskHomeboxView
  | DeskFlowsView
  | DeskFiguresView
  | DeskListView
  | DeskPostersView
  | DeskChartView
  | DeskCameraView
  | DeskServerView
  | DeskTextView
  | DeskPhotoView
  | DeskBoardView
  | DeskWeatherView;

/* What needs the person ------------------------------------------------------------------------------------------- */

export interface DeskAttentionItem {
  key: string;
  kind: 'ask' | 'look';
  tone: DeskAttentionTone;
  pops: boolean;
  title: string;
  detail?: string | undefined;
  since?: string | undefined;
  name?: string | undefined;
  ask?: number | undefined;
  look?: string | undefined;
  server?: string | undefined;
  research?: LookResearchState | undefined;
  fix?: string | undefined;
}

export interface DeskAttention {
  items: DeskAttentionItem[];
  more: number;
  tone?: DeskAttentionTone | undefined;
}

/* The screen's grid ----------------------------------------------------------------------------------------------- */

/** A widget taking over the screen for a moment: the doorbell rang. */
export interface DeskSpotlight {
  id: string;
  widget: { id: string; type: WidgetType; ref?: string | undefined; opts: Record<string, string> };
  until: string;
  reason: 'doorbell';
}

export interface DeskGrid {
  screen: string;
  layout: DeskLayout;
  views: DeskWidgetView[];
  attention: DeskAttention;
  popups: DeskPopups;
  trying?: { until: string } | undefined;
  spotlight?: DeskSpotlight | undefined;
}

/* The calm glance's parts Whombat's own widgets read -------------------------------------------------------------- */

export type DeskHeadlineTone = 'ok' | 'busy' | 'warn' | 'bad';

export interface DeskHeadline {
  tone: DeskHeadlineTone;
  text: string;
  more?: string | undefined;
}

export interface DeskMoment {
  key: string;
  kind: 'work' | 'activity' | 'figure' | 'coming';
  name: string;
  mark?: string | undefined;
  value: string;
  detail?: string | undefined;
  progress?: number | undefined;
  pinned?: boolean | undefined;
}

export interface DeskStripServer {
  id?: string | undefined;
  name: string;
  mark: string;
  state: 'ok' | 'warn' | 'bad' | 'off';
  say?: string | undefined;
  spark?: number[] | undefined;
  work?: 'done' | 'now' | 'next' | undefined;
  progress?: number | undefined;
}

/**
 * The calm glance as *How things are*, *What’s going on* and *Servers* read it: the sentence by the clock, what's going
 * on, the servers and how many more, and how many things the assistant did today. Core's `DeskCalm` is one of these.
 */
export interface ScreenCalm {
  headline: DeskHeadline;
  moments: DeskMoment[];
  strip: DeskStripServer[];
  moreStrip: number;
  doneCount?: number | undefined;
}
