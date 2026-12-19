/**
 * Take over in one button (Home API 2.23; `docs/design-handoff/home-migrate/`): control, then each room's routines,
 * then the energy manager, in that order, each row with how it went; Home runs it afterwards, with Hand back per room
 * and Hand back everything; and the one page of what still needs Home Assistant, with Home's AI where it is set up.
 * Pure and shared by the web and the phone; the run itself is `homeMoveReact.ts`'s.
 */
import {
  HOME_MOVE_AI_MINOR,
  type HomeApiVersion,
  type Migration,
  type MoveAi,
  type Proposal,
  proposalSafeForBulk,
  type RuleRow,
  type TakeOverGroup,
  type TakeOverState,
  WHOLE_HOME_GROUP,
} from '@whombat/home-api/v2';
import { homeList, homeMoment } from '../homeBox/views';
import { type HomeViewOptions, homeClock, homeSince } from '../homeBox/when';
import {
  homeMoveFill as fill,
  homeMoveAnd,
  homeMoveAutomationsScenes,
  homeMoveDay,
  homeMoveWords,
} from './homeMove';
import { type HomeMoveEffectOptions, homeMoveEffectsText, NO_MOVE_EFFECT_NAMES } from './homeMoveEffects';

const words = (o: HomeViewOptions) => homeMoveWords(o.locale);

/** What one step of Take over moves: control, a group of rooms, or the energy manager. */
export type HomeMoveStage = { stage: 'control' } | { stage: 'room'; group: string } | { stage: 'energy' };

export interface HomeMovePair {
  key: string;
  /** Home Assistant's automation or scene, by its name there and its id. */
  ha: string;
  entity: string;
  /** Home's own version, and what it does. */
  name: string;
  says: string;
}

/** One step of Take over as the Home box says it stands. */
export interface HomeMoveTakeStep {
  key: string;
  stage: HomeMoveStage;
  name: string;
  /** What goes over: `3 routines and 2 scenes`, or control's and the energy manager's line. */
  line: string;
  state: TakeOverState;
  since: string | null;
  problem: TakeOverGroup['problem'];
  pairs: HomeMovePair[];
}

/** Home's rules as Take over reads them; `on` (Home runs it) tells a room with new routines from one handed back. */
type Rules = readonly (Pick<RuleRow, 'rule' | 'name' | 'says' | 'takesOver'> &
  Partial<Pick<RuleRow, 'on'>>)[];

/** The routines and scenes a group moves: `3 routines and 2 scenes`. */
function goesOver(g: Pick<TakeOverGroup, 'rules' | 'automations' | 'scenes'>, o: HomeViewOptions): string {
  const w = words(o);
  const n = g.rules.length || g.automations;
  if (n === 0) return w.count.scenes(g.scenes);
  const routines = w.count.routines(n);
  return g.scenes > 0 ? w.takeOver.withScenes(g.scenes, { routines }) : routines;
}

function groupName(g: Pick<TakeOverGroup, 'group' | 'rooms'>, o: HomeViewOptions): string {
  if (g.group === WHOLE_HOME_GROUP || g.rooms.length === 0) return words(o).takeOver.whole;
  return homeMoveAnd(
    g.rooms.map((r) => r.name),
    o,
  );
}

/** A group's pairs, opened: each Home Assistant automation that goes off, beside Home's own routine. */
export function homeMovePairs(
  g: Pick<TakeOverGroup, 'rules' | 'rooms'>,
  rules: Rules,
  o: HomeViewOptions = {},
) {
  const byId = new Map(rules.map((r) => [r.rule, r]));
  const room = g.rooms[0]?.name ?? '';
  return g.rules.flatMap((id) => {
    const r = byId.get(id);
    if (!r) return [];
    return r.takesOver.map(
      (c): HomeMovePair => ({
        key: `${id}:${c.entity}`,
        ha: c.name,
        entity: c.entity,
        name: r.name,
        says: c.entity.startsWith('scene.') ? fill(words(o).takeOver.sceneIn, { room }) : r.says,
      }),
    );
  });
}

/** The energy manager's line: what Home's does, and that Home Assistant's goes off. */
function energyLine(m: Migration, rules: Rules, o: HomeViewOptions, runs = false): string {
  const w = words(o).takeOver;
  const rule = m.takeOver?.energy.rule ? rules.find((r) => r.rule === m.takeOver?.energy.rule) : null;
  if (!rule) return w.energyLine;
  return runs ? rule.says : `${rule.says.replace(/\.$/, '')}. ${w.energyOff}`;
}

/** Every step Take over runs, in order: control, each group of rooms, then the energy manager where there is one. */
export function homeMoveTakeSteps(m: Migration, rules: Rules, o: HomeViewOptions = {}): HomeMoveTakeStep[] {
  const t = m.takeOver;
  if (!t) return [];
  const w = words(o).takeOver;
  const steps: HomeMoveTakeStep[] = [
    {
      key: 'control',
      stage: { stage: 'control' },
      name: w.control,
      line: w.controlLine,
      state: t.control.state,
      since: t.control.since,
      problem: null,
      pairs: [],
    },
    ...t.rooms.groups.map(
      (g): HomeMoveTakeStep => ({
        key: `group:${g.group}`,
        stage: { stage: 'room', group: g.group },
        name: groupName(g, o),
        line: goesOver(g, o),
        state: g.state,
        since: g.since,
        problem: g.problem,
        pairs: homeMovePairs(g, rules, o),
      }),
    ),
  ];
  if (t.energy.rule !== null)
    steps.push({
      key: 'energy',
      stage: { stage: 'energy' },
      name: w.energy,
      line: energyLine(m, rules, o),
      state: t.energy.state,
      since: t.energy.since,
      problem: t.energy.problem,
      pairs: [],
    });
  return steps;
}

/** A Home Assistant automation or scene by its name there, as Home's rules or the list of what stays know it. */
export function homeMoveEntityName(entity: string, m: Migration | null, rules: Rules): string {
  for (const r of rules) for (const c of r.takesOver) if (c.entity === entity) return c.name;
  return m?.takeOver?.rooms.stay.find((s) => s.entity === entity)?.name ?? entity;
}

/** Why Home Assistant didn't switch one of a step's automations off (or back on, after Hand back). */
export function homeMoveLookLine(
  problem: NonNullable<TakeOverGroup['problem']>,
  entity: string,
  o: HomeViewOptions = {},
  handingBack = false,
): string {
  const w = words(o).takeOver;
  if (handingBack) return fill(w.notBack, { entity });
  switch (problem.why) {
    case 'refused':
      return fill(w.refusedLook, { entity });
    case 'not_found':
      return fill(w.goneLook, { entity });
    default:
      return fill(w.notAnswered, { entity });
  }
}

/**
 * How a step went in this run, on top of what the Home box says: queued, under way, failed without an answer, still
 * switching when the page stopped waiting (`slow`), handing back, or handed back while Home Assistant didn't take it
 * (`not_back`).
 */
export type HomeMoveRunMark = 'queued' | 'switching' | 'failed' | 'slow' | 'handing' | 'not_back';

/** A step's row as drawn: its circle, its line, and what stands at its right. */
export interface HomeMoveTakeRow {
  key: string;
  stage: HomeMoveStage;
  n: number;
  name: string;
  line: string;
  /**
   * `ready`: before the run; `runs`: Home runs it (Hand back); `handed`: given back; `new`: Home runs it, but routines
   * new since then wait for Take over.
   */
  show:
    | 'ready'
    | 'done'
    | 'switching'
    | 'waiting'
    | 'look'
    | 'energy_waits'
    | 'runs'
    | 'handing'
    | 'handed'
    | 'new'
    | 'not_back';
  /** Tried and refused: Try again runs it alone. */
  retry: boolean;
  pairs: HomeMovePair[];
}

export type HomeMoveTakeMode = 'take' | 'runs';

/**
 * Whether Home runs the home: control is Home's and every group and the energy manager is, or was handed back since.
 * Then the page is Home runs it, with Hand back, and Take over the rest for what isn't Home's now.
 *
 * A step handed back is `ready` again with its `since`, and the energy manager `waiting` with its `since` while a room
 * is handed back too. A hand back Home Assistant didn't take leaves the step needing a look while the move stays as it
 * was: known from this page's mark (`not_back`), or while the move is done, which only a hand back can leave so.
 */
export function homeMoveRunsHome(
  m: Migration,
  marks: Readonly<Record<string, HomeMoveRunMark>> = {},
): boolean {
  const t = m.takeOver;
  if (t?.control.state !== 'taken') return false;
  const settled = (
    key: string,
    s: { state: TakeOverState; since: string | null; problem?: TakeOverGroup['problem'] },
  ) =>
    s.state === 'taken' ||
    s.state === 'handing_back' ||
    ((s.state === 'ready' || s.state === 'waiting') && s.since !== null) ||
    (s.state === 'needs_look' &&
      !s.problem?.ownerDecides &&
      (marks[key] === 'not_back' || m.state === 'done'));
  return (
    t.rooms.groups.every((g) => settled(`group:${g.group}`, g)) &&
    (t.energy.rule === null || settled('energy', t.energy))
  );
}

/** The Home box's state of one step of the run, by its key (`control`, `group:<id>`, `energy`). */
function stepState(m: Migration, key: string): TakeOverState | undefined {
  const t = m.takeOver;
  if (key === 'control') return t?.control.state;
  if (key === 'energy') return t?.energy.state;
  return t?.rooms.groups.find((g) => `group:${g.group}` === key)?.state;
}

/**
 * Whether the move's last page shows Home runs it: Home runs the home and no run is under way, and no step of the last
 * run is left needing a look (Try again stands on Take over's own rows). A step the Home box says is taken since (its
 * answer was lost, or it switched after the page stopped waiting) needs no look, whatever the page marked.
 */
export function homeMoveShowsRuns(
  m: Migration,
  marks: Readonly<Record<string, HomeMoveRunMark>>,
  running: boolean,
): boolean {
  if (running || !homeMoveRunsHome(m, marks)) return false;
  return !Object.entries(marks).some(
    ([key, x]) => (x === 'failed' || x === 'slow') && stepState(m, key) !== 'taken',
  );
}

/** How many of a group's routines Home doesn't run yet while it runs others there: new since it took the room over. */
function newRoutines(g: Pick<TakeOverGroup, 'rules'>, rules: Rules): number {
  const known = g.rules.flatMap((id) => rules.filter((r) => r.rule === id));
  if (!known.some((r) => r.on === true)) return 0;
  return known.filter((r) => r.on === false).length;
}

/**
 * Take over's rows: from the Home box's own states, and this page's run (`marks`) on top. Before the run each row has
 * its number; in it Done, Switching…, Waiting or Needs a look; in `runs` mode Home runs it, with Hand back. What the
 * Home box says wins over a mark the page left behind.
 */
export function homeMoveTakeRows(
  m: Migration,
  rules: Rules,
  marks: Readonly<Record<string, HomeMoveRunMark>>,
  mode: HomeMoveTakeMode,
  o: HomeViewOptions = {},
): HomeMoveTakeRow[] {
  const w = words(o).takeOver;
  const steps = homeMoveTakeSteps(m, rules, o);
  const groups = new Map((m.takeOver?.rooms.groups ?? []).map((g) => [`group:${g.group}`, g]));
  const allRooms = steps.filter((s) => s.stage.stage === 'room').every((s) => s.state === 'taken');
  const started = steps.some((s) => s.state === 'taken' || s.state === 'needs_look' || marks[s.key]);
  return steps.map((s, i): HomeMoveTakeRow => {
    const mark = marks[s.key];
    const entity = s.problem ? homeMoveEntityName(s.problem.entity, m, rules) : '';
    const base = { key: s.key, stage: s.stage, n: i + 1, name: s.name, pairs: s.pairs, retry: false };
    if (mode === 'runs' && !s.problem?.ownerDecides) {
      const at = s.since ? homeSince(s.since, o) : '';
      // A line that ends a sentence (the energy manager's) goes on with “· since …” without its full stop.
      const what = (s.stage.stage === 'energy' ? energyLine(m, rules, o, true) : s.line).replace(/\.$/, '');
      const since = s.since ? fill(w.since, { what, time: at }) : what;
      if (s.stage.stage === 'control') return { ...base, line: w.controlDone, show: 'runs' };
      if (s.state === 'needs_look' && s.problem)
        return { ...base, line: homeMoveLookLine(s.problem, entity, o, true), show: 'not_back' };
      if (s.state === 'handing_back' || (mark === 'handing' && s.state === 'taken'))
        return { ...base, line: since, show: 'handing' };
      if (s.state === 'taken') return { ...base, line: since, show: 'runs' };
      if (s.state === 'switching') return { ...base, line: s.line, show: 'switching' };
      const g = groups.get(s.key);
      const fresh = g ? newRoutines(g, rules) : 0;
      if (fresh > 0) return { ...base, line: w.newWaits(fresh), show: 'new' };
      return { ...base, line: w.handedBack, show: 'handed' };
    }
    if (s.state === 'taken') return { ...base, line: s.line, show: 'done' };
    if (mark === 'switching') return { ...base, line: s.line, show: 'switching' };
    if (s.state === 'needs_look' && s.problem)
      return {
        ...base,
        line: homeMoveLookLine(s.problem, entity, o),
        show: 'look',
        retry: mark !== 'queued',
      };
    // The page stopped waiting while Home Assistant was still switching it: Try again once it has.
    if (mark === 'slow') return { ...base, line: w.slow, show: 'look', retry: true };
    if (s.state === 'switching') return { ...base, line: s.line, show: 'switching' };
    if (mark === 'failed')
      return {
        ...base,
        line: s.stage.stage === 'control' ? w.controlFailed : w.rowFailed,
        show: 'look',
        retry: true,
      };
    if (mark === 'queued') return { ...base, line: s.line, show: 'waiting' };
    if (s.stage.stage === 'energy' && started && !allRooms)
      return { ...base, line: w.energyWaits, show: 'energy_waits' };
    return { ...base, line: s.line, show: started ? 'waiting' : 'ready' };
  });
}

/**
 * Home runs it, with rows that aren't Home's now (handed back, or with new routines): the line that says so, and Take
 * over the rest for the owner, or for an admin the line that control is the owner's. Null while Home runs every row.
 */
export function homeMoveRunsRest(
  rows: readonly HomeMoveTakeRow[],
  role: 'owner' | 'admin',
  owner: string | null,
  o: HomeViewOptions = {},
): { line: string; take: string | null; onlyOwner: string | null } | null {
  const w = words(o);
  const rest = rows.filter((r) => r.show === 'handed' || r.show === 'new').length;
  if (rest === 0) return null;
  return {
    line: w.takeOver.notHomes(rest),
    take: role === 'owner' ? w.takeOver.rest : null,
    onlyOwner: role === 'owner' ? null : fill(w.takeOver.onlyOwner, { owner: owner ?? w.theOwner }),
  };
}

/** Take over's button, as the run stands: Take over, Taking over… n of m, or Take over the rest with why. */
export interface HomeMoveTakeButton {
  label: string;
  busy: boolean;
  /** `1 needs a look. What went over stays Home's.` beside Take over the rest. */
  note: string | null;
  /** Keep this page open until it's done, while it runs. */
  stayOpen: string | null;
}

export function homeMoveTakeButton(
  rows: readonly HomeMoveTakeRow[],
  running: boolean,
  o: HomeViewOptions = {},
): HomeMoveTakeButton {
  const w = words(o).takeOver;
  if (running) {
    const at = rows.findIndex((r) => r.show === 'switching');
    const n = at >= 0 ? at + 1 : rows.filter((r) => r.show === 'done').length;
    return {
      label: fill(w.taking, { n, m: rows.length }),
      busy: true,
      note: null,
      stayOpen: w.stayOpen,
    };
  }
  const done = rows.filter((r) => r.show === 'done').length;
  const look = rows.filter((r) => r.show === 'look').length;
  if (done === 0 && look === 0) return { label: w.take, busy: false, note: null, stayOpen: null };
  return { label: w.rest, busy: false, note: look > 0 ? w.restNote(look) : null, stayOpen: null };
}

/** The steps a run of Take over goes through now: every one not taken yet, in order. */
export function homeMoveTakePlan(m: Migration, rules: Rules = []): HomeMoveTakeStep[] {
  return homeMoveTakeSteps(m, rules).filter((s) => s.state !== 'taken');
}

export interface HomeMoveTakeOverView {
  title: string;
  lead: string;
  sub: string | null;
  what: string;
  whatSub: string;
  stays: { title: string; row: string; line: string } | null;
  onlyOwner: string | null;
}

/** Take over's page around its rows. `owner` names the owner, for an admin who can't take control over. */
export function homeMoveTakeOverView(
  m: Migration,
  home: string,
  role: 'owner' | 'admin',
  owner: string | null,
  o: HomeViewOptions = {},
): HomeMoveTakeOverView {
  const all = words(o);
  const w = all.takeOver;
  const t = m.takeOver;
  const stay = t?.rooms.stay ?? [];
  const automations = stay.filter((s) => s.entity.startsWith('automation.')).length;
  const scenes = stay.length - automations;
  return {
    title: fill(w.title, { home }),
    lead: w.lead,
    sub:
      t && t.control.state !== 'ready' && t.control.since
        ? fill(w.started, { when: homeMoment(t.control.since, o) })
        : null,
    what: w.what,
    whatSub: w.whatSub,
    stays: stay.length
      ? { title: w.stays, row: homeMoveAutomationsScenes(automations, scenes, o), line: all.bringIn.stayLine }
      : null,
    // Take over, Take over the rest and Try again are the owner's alone, as control is.
    onlyOwner: role === 'admin' ? fill(w.onlyOwner, { owner: owner ?? all.theOwner }) : null,
  };
}

/* Home runs it --------------------------------------------------------------------------------------------------- */

export interface HomeMoveRunsView {
  title: string;
  sub: string | null;
  runs: string;
  runsSub: string;
  still: { title: string; line: string };
  everything: { label: string; line: string };
}

/** What still needs Home Assistant, in a line: what it still runs, and the devices only it reaches. */
export function homeMoveStillLine(
  stayAutomations: number,
  stayScenes: number,
  reach: number,
  o: HomeViewOptions = {},
) {
  const w = words(o).takeOver;
  const stays = stayAutomations + stayScenes;
  const runs =
    stays > 0
      ? w.stillRuns(stays, { what: homeMoveAutomationsScenes(stayAutomations, stayScenes, o) })
      : null;
  if (runs && reach > 0) return fill(w.stillBoth, { runs, reach: w.stillReach(reach) });
  if (runs) return fill(w.stillOne, { line: runs });
  if (reach > 0) return w.stillReachAlone(reach);
  return w.stillNothing;
}

export function homeMoveRunsView(
  m: Migration,
  home: string,
  reach: number,
  o: HomeViewOptions = {},
): HomeMoveRunsView {
  const w = words(o).takeOver;
  const stay = m.takeOver?.rooms.stay ?? [];
  const automations = stay.filter((s) => s.entity.startsWith('automation.')).length;
  const since = m.done ?? m.takeOver?.energy.since ?? m.takeOver?.control.since ?? null;
  return {
    title: fill(w.doneTitle, { home }),
    sub: since ? fill(w.doneSub, { when: homeMoment(since, o) }) : null,
    runs: w.runs,
    runsSub: w.runsSub,
    still: { title: w.still, line: homeMoveStillLine(automations, stay.length - automations, reach, o) },
    everything: { label: w.everything, line: w.everythingLine },
  };
}

export interface HomeMoveHandBackView {
  title: string;
  text: string;
  rows: { key: string; title: string; to: string }[];
  submit: string;
  cancel: string;
}

/** Hand back everything, asked once: the rooms, the energy manager and control, each with where it goes. */
export function homeMoveHandBackView(m: Migration, o: HomeViewOptions = {}): HomeMoveHandBackView {
  const all = words(o);
  const w = all.handBack;
  const t = m.takeOver;
  const taken = (t?.rooms.groups ?? []).filter((g) => g.state === 'taken' || g.state === 'needs_look');
  const rooms = new Set(taken.flatMap((g) => g.rooms.map((r) => r.room))).size;
  const routines = taken.reduce((n, g) => n + (g.rules.length || g.automations), 0);
  const scenes = taken.reduce((n, g) => n + g.scenes, 0);
  const rows: HomeMoveHandBackView['rows'] = [];
  if (taken.length)
    rows.push({
      key: 'rooms',
      title: fill(w.rooms, {
        rooms: all.count.rooms(rooms),
        what: homeMoveAnd(
          [routines > 0 ? all.count.routines(routines) : null, scenes > 0 ? all.count.scenes(scenes) : null],
          o,
        ),
      }).replace(/ · $/, ''),
      to: w.roomsTo,
    });
  if (t && t.energy.rule !== null && t.energy.state !== 'ready' && t.energy.state !== 'waiting')
    rows.push({ key: 'energy', title: all.takeOver.energy, to: w.energyTo });
  rows.push({ key: 'control', title: all.takeOver.control, to: w.controlTo });
  return { title: w.title, text: w.text, rows, submit: all.takeOver.everything, cancel: all.cancel };
}

/* What still needs Home Assistant -------------------------------------------------------------------------------- */

/** Home's AI's suggestion as a row of the page shows it. */
export interface HomeMoveSuggestion {
  id: string;
  kind: Proposal['kind'];
  /**
   * What the page shows: the AI's own sentence, and for a routine what Home would do after it (`does`), since the AI's
   * sentence can be wrong about what the routine holds.
   */
  says: string;
  /** A routine as Home would save it, read from what it holds, with the names the page knows; null otherwise. */
  does: string | null;
  chip: { tone: 'ok' | 'warn' | 'plain'; label: string; safety: boolean };
  state: Proposal['state'];
  /** The note beside Accept: a routine saved off, safety alone, not in Accept all; null for an answer. */
  note: { text: string; warn: boolean } | null;
  /** Only Decline: a safety suggestion an admin can't accept. */
  declineOnly: boolean;
  /** The line once decided, or gone stale. */
  done: string | null;
  /** Take over, once a routine is accepted: the owner's, as Take over is; null otherwise. */
  takeOver: string | null;
  /** For an admin, once a routine is accepted: that only the owner can take over. */
  onlyOwner: string | null;
}

/**
 * One suggestion as its row shows it. `o.names` names what a routine points at; without them its account names the
 * operator's ids.
 */
export function homeMoveSuggestion(
  p: Proposal,
  role: 'owner' | 'admin',
  owner: string | null,
  o: HomeMoveEffectOptions = {},
) {
  const w = words(o).ai;
  const chip: HomeMoveSuggestion['chip'] = p.safety
    ? { tone: 'warn', label: w.safety, safety: true }
    : p.confidence === 'high'
      ? { tone: 'ok', label: w.sure, safety: false }
      : { tone: 'plain', label: p.confidence === 'medium' ? w.fairly : w.notSure, safety: false };
  const admin = role === 'admin';
  const note: HomeMoveSuggestion['note'] = p.safety
    ? { text: admin ? fill(w.ownerOnly, { owner: owner ?? words(o).theOwner }) : w.safetyAlone, warn: true }
    : p.confidence === 'low'
      ? { text: w.notSureNote, warn: false }
      : p.kind === 'rule'
        ? { text: w.routineNote, warn: false }
        : null;
  const routine = p.state === 'accepted' && p.kind === 'rule';
  const done =
    p.state === 'accepted'
      ? p.kind === 'rule'
        ? w.acceptedLine
        : w.accepted
      : p.state === 'declined'
        ? w.declined
        : p.state === 'stale'
          ? w.stale
          : null;
  const does = homeMoveEffectsText(p, o);
  return {
    id: p.id,
    kind: p.kind,
    says:
      p.kind === 'stays' ? fill(w.stays, { reason: p.payload.reason }) : does ? `${p.says} ${does}` : p.says,
    does,
    chip,
    state: p.state,
    note,
    declineOnly: p.safety && admin,
    done,
    takeOver: routine && !admin ? words(o).steps.takeOver : null,
    onlyOwner:
      routine && admin ? fill(words(o).takeOver.onlyOwner, { owner: owner ?? words(o).theOwner }) : null,
  } satisfies HomeMoveSuggestion;
}

export interface HomeMoveStillRow {
  key: string;
  entity: string;
  name: string;
  kind: 'automation' | 'scene';
  /** `automation`, or the room and the kind. */
  where: string;
  /** The AI's suggestions for it: every rule that takes it over, the first row each names. */
  suggestions: HomeMoveSuggestion[];
  /** What the AI says of why it stays. */
  stays: string | null;
}

export interface HomeMoveReachRow {
  key: 'devices' | 'cloud';
  title: string;
  line: string;
  connector: string | null;
}

export interface HomeMoveStillView {
  title: string;
  sub: string | null;
  lead: string;
  ha: { title: string; sub: string; rows: HomeMoveStillRow[]; none: string | null };
  reach: { title: string; sub: string | null; rows: HomeMoveReachRow[]; none: string | null };
  again: { label: string; line: string };
  startOver: { label: string; line: string };
  more: (count: number) => string;
}

/** What only Home Assistant reaches, as the Home box's `migration.status` counted it. */
export interface HomeMoveReach {
  devices: number;
  cloud: number;
  /** Whether a connector, or Home itself, could reach some of the devices. */
  connector: boolean;
}

/** How many of what Home Assistant still runs show before Show more. */
export const HOME_MOVE_FIRST_ROWS = 7;

/**
 * The rows of what Home Assistant still runs that show: the first ones until Show more, or every one once a row past
 * them has a suggestion of Home's AI, so Accept all never takes one the person can't see.
 */
export function homeMoveStillRows<T extends { suggestions: readonly unknown[] }>(
  rows: readonly T[],
  all: boolean,
): readonly T[] {
  const folded = rows.slice(HOME_MOVE_FIRST_ROWS);
  return all || folded.some((r) => r.suggestions.length > 0) ? rows : rows.slice(0, HOME_MOVE_FIRST_ROWS);
}

/** Home's AI's suggestions as the page shows them; nothing else is counted or taken by Accept all. */
export interface HomeMoveAiShown {
  /** Each rule under the first row of what Home Assistant still runs that it takes over, by that row's entity. */
  rules: Map<string, Proposal[]>;
  /** The answers to Home's guesses, under Where Home guessed. */
  answers: Proposal[];
  /** Every one the page shows, each once: what a person can accept or decline there. */
  all: Proposal[];
}

/**
 * The AI's suggestions the page shows: the rules for what Home Assistant still runs, and the answers to Home's guesses.
 * What stays is a note beside its row, not a suggestion. A rule for nothing listed, or a dashboard (an earlier run's, or
 * one an older app asked for), isn't shown, so it is neither counted nor accepted with Accept all.
 */
export function homeMoveAiShown(
  m: Pick<Migration, 'takeOver'>,
  proposals: readonly Proposal[],
): HomeMoveAiShown {
  const order = (m.takeOver?.rooms.stay ?? []).map((s) => s.entity);
  const rules = new Map<string, Proposal[]>();
  for (const p of proposals) {
    if (p.kind !== 'rule') continue;
    const at = order.find((e) => p.payload.takesOver.includes(e));
    if (!at) continue;
    const under = rules.get(at);
    if (under) under.push(p);
    else rules.set(at, [p]);
  }
  const answers = proposals.filter((p) => p.kind === 'answer');
  // Answers first, as the Home box takes them: a rule is checked against what they change (a switch now a valve makes
  // its rule a safety item, which Accept all leaves for the owner's own call), never before it.
  return { rules, answers, all: [...answers, ...order.flatMap((e) => rules.get(e) ?? [])] };
}

/**
 * What still needs Home Assistant: what it still runs (with Home's AI's suggestions for each, once it looked) and what
 * only it reaches. `proposals` are the AI's, null without a run.
 */
export function homeMoveStillView(
  m: Migration,
  reach: HomeMoveReach | null,
  broughtIn: string | null,
  proposals: readonly Proposal[] | null,
  role: 'owner' | 'admin',
  owner: string | null,
  o: HomeMoveEffectOptions = {},
): HomeMoveStillView {
  const all = words(o);
  const w = all.still;
  const stay = m.takeOver?.rooms.stay ?? [];
  const shown = homeMoveAiShown(m, proposals ?? []);
  // What a routine switches off in Home Assistant at Take over is named as Home Assistant has it, where it is listed.
  const haNames = new Map(stay.map((s) => [s.entity, s.name]));
  const known = o.names ?? NO_MOVE_EFFECT_NAMES;
  const said: HomeMoveEffectOptions = {
    ...o,
    names: { ...known, automation: (e) => known.automation?.(e) ?? haNames.get(e) ?? null },
  };
  const notes = new Map<string, Proposal>();
  for (const p of proposals ?? []) {
    // What stays names its automation by its name or its entity.
    if (p.kind === 'stays' && !notes.has(p.payload.automation)) notes.set(p.payload.automation, p);
  }
  const rows = stay.map((s): HomeMoveStillRow => {
    const kind = s.entity.startsWith('scene.') ? 'scene' : 'automation';
    const note = notes.get(s.entity) ?? notes.get(s.name) ?? null;
    return {
      key: s.entity,
      entity: s.entity,
      name: s.name,
      kind,
      where: kind === 'scene' ? w.scene : w.automation,
      suggestions: (shown.rules.get(s.entity) ?? []).map((p) => homeMoveSuggestion(p, role, owner, said)),
      stays: note && note.kind === 'stays' ? fill(all.ai.stays, { reason: note.payload.reason }) : null,
    };
  });
  const automations = stay.filter((s) => s.entity.startsWith('automation.')).length;
  const reachRows: HomeMoveReachRow[] = [];
  if (reach && reach.devices > 0)
    reachRows.push({
      key: 'devices',
      title: all.count.devices(reach.devices),
      line: reach.connector ? `${w.devicesWhy} ${w.connectorWhy}` : w.devicesWhy,
      connector: reach.connector ? w.connector : null,
    });
  if (reach && reach.cloud > 0)
    reachRows.push({ key: 'cloud', title: all.count.cloud(reach.cloud), line: w.cloudWhy, connector: null });
  return {
    title: w.title,
    sub: broughtIn ? fill(w.sub, { day: homeMoveDay(broughtIn, o) }) : null,
    lead: w.lead,
    ha: {
      title: w.ha,
      sub: stay.length
        ? fill(w.haSub, { what: homeMoveAutomationsScenes(automations, stay.length - automations, o) })
        : '',
      rows,
      none: stay.length ? null : w.haNone,
    },
    reach: {
      title: w.reach,
      sub: reach
        ? homeMoveAnd(
            [
              reach.devices > 0 ? all.count.devices(reach.devices) : null,
              reach.cloud > 0 ? all.count.cloud(reach.cloud) : null,
            ],
            o,
          ) || null
        : null,
      rows: reachRows,
      none: reach && reachRows.length === 0 ? w.reachNone : null,
    },
    again: { label: w.again, line: w.againLine },
    startOver: { label: w.startOver, line: w.startOverLine },
    more: (count) => w.more(count),
  };
}

/**
 * Whether a Home box has Home's AI for the move (Home API 2.14): its suggestions, and the rules they hold back from Take
 * over, which a rule's page says.
 */
export function homeMoveAiSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_MOVE_AI_MINOR;
}

/** Home's AI on the page: the offer to start, the run going, how it ended, or its suggestions' head. */
export type HomeMoveAiView =
  | { kind: 'offer'; title: string; line: string; who: string; start: string }
  | { kind: 'working'; title: string; line: string; stop: string | null }
  | { kind: 'failed'; title: string; line: string; start: string | null }
  | { kind: 'none'; line: string }
  | { kind: 'unread'; line: string; again: string }
  | {
      kind: 'head';
      title: string;
      line: string;
      acceptAll: string | null;
      /** What Accept all safe ones accepts: the safe ones of those the page shows, by id. */
      safe: string[];
    };

/**
 * Home's AI, offered only where it is set up on the Home box (`can.start`) or has run: the offer, the run under way,
 * its failure, or its suggestions with Accept all safe ones. `shown` are the suggestions the page shows
 * (`homeMoveAiShown`), `reading` while they are read and `failed` when they couldn't be: nothing then, or a line with
 * Try again, never that the AI had nothing to suggest.
 */
export function homeMoveAiView(
  ai: MoveAi | null | undefined,
  shown: readonly Proposal[] | 'reading' | 'failed' | null,
  owner: string | null,
  o: HomeViewOptions = {},
): HomeMoveAiView | null {
  if (!ai) return null;
  const all = words(o);
  const w = all.ai;
  const offer = (): HomeMoveAiView | null =>
    ai.can.start
      ? {
          kind: 'offer',
          title: all.still.ai,
          line: all.still.aiLine,
          who: fill(all.still.aiWho, { who: owner ?? all.theOwner }),
          start: all.start,
        }
      : null;
  if (ai.state === 'running' && ai.run)
    return {
      kind: 'working',
      title: w.working,
      line: fill(w.workingLine, { time: homeClock(ai.run.started, o) }),
      stop: ai.canCancel ? w.stop : null,
    };
  if (ai.state === 'failed')
    return { kind: 'failed', title: all.still.ai, line: w.failed, start: ai.can.start ? all.start : null };
  if (ai.state === 'ready' && ai.run) {
    if (shown === 'reading' || shown === null) return null;
    if (shown === 'failed') return { kind: 'unread', line: w.unread, again: all.tryAgain };
    if (shown.length === 0) return { kind: 'none', line: w.none };
    const safe = shown.filter((p) => proposalSafeForBulk(p)).map((p) => p.id);
    return {
      kind: 'head',
      title: fill(w.head, { time: homeClock(ai.run.ended ?? ai.run.started, o) }),
      line: fill(w.headSub, { suggestions: all.count.suggestions(shown.length) }),
      acceptAll: safe.length > 0 ? fill(w.acceptAll, { n: safe.length }) : null,
      safe,
    };
  }
  return offer();
}

/** The notice when Home's AI is done, wherever the person is on the Home box, with Have a look. */
export function homeMoveAiReadyNotice(o: HomeViewOptions = {}): { text: string; open: string } {
  const w = words(o).ai;
  return { text: w.ready, open: w.readyOpen };
}

/** `Where Home guessed`: its sub with how many guesses the AI would change. */
export function homeMoveGuessedHead(count: number, o: HomeViewOptions = {}) {
  const w = words(o).ai;
  return { title: w.guessed, sub: w.guessedSub(count) };
}

/** The rooms a list names, for a line: `Bedroom 2 and Bedroom 3`. */
export function homeMoveRooms(names: readonly string[], o: HomeViewOptions = {}): string {
  return names.length > 2 ? homeList(names, o.locale) : homeMoveAnd(names, o);
}
