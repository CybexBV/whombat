/**
 * Groups on a Home box in the apps (Home API 2.26, `groups`, `docs/contracts/home-groups.md`): who sees them, the
 * versioned summary, one row per group with where it comes from, what Home writes through it and what waits for the
 * owner's review, a group's members, what it sends and the automations that use it, and the owner's four changes
 * (approve, create, edit, remove), each previewed before it is confirmed. Pure and shared by the web and the phone;
 * `groupsReact.ts` reads and sends.
 *
 * Groups are the owner's alone, reads included, in their own session on the home network or the box's own Link: an
 * admin, a member, a Whombat's relayed session, a shared screen or an assistant sees nothing here. Nothing on these
 * pages writes more by itself: a change shows member by member what Home writes before and after, the writes gained and
 * lost, the reading automations use and every automation it holds, and only the owner's confirmation of that preview,
 * while its token holds, makes it. Below 2.26 the call doesn't exist and nothing new is shown.
 */
import {
  CHANNEL_SETUP_FRESH_SECONDS,
  DERIVED_INPUTS_MAX,
  GROUP_DETAIL_MEMBERS_MAX,
  type GroupAction,
  type GroupBlock,
  type GroupChange,
  type GroupEffect,
  type GroupMember,
  type GroupMemberKind,
  type GroupMemberWrite,
  type GroupMode,
  type GroupNextAction,
  type GroupPreview,
  type GroupPreviewMember,
  type GroupPreviewRule,
  type GroupReview,
  type GroupRow,
  type GroupRule,
  type GroupSource,
  type GroupsInput,
  GroupsInput as GroupsInputSchema,
  type GroupsOutput,
  type GroupsRefusal,
  type GroupsSummary,
  groupNeedsReview,
  groupPreviewHolds,
  groupsView,
  HOME_GROUPS_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
  LOCAL_GROUP_MEMBERS_MAX,
  LOCAL_GROUPS_MAX,
  Name,
  ValueWord,
} from '@whombat/home-api/v2';
import type { HomeEditorChoices } from '../homeBox/ruleForm';
import { homeEventValue, homeHelperValue } from '../homeBox/ruleForm';
import { formatHomeCount, homeList } from '../homeBox/views';
import { type HomeViewOptions, homeClock } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { HOME_GROUPS_WORDS } from '../i18n/messages/homeGroups';
import { homeMoveInWhen } from './homeMove';
import { fillWords } from './words';

// The contract's shapes the screens draw, so an app needs no dependency of its own on the contract.
export type {
  GroupAction,
  GroupChange,
  GroupMember,
  GroupNextAction,
  GroupPreview,
  GroupRow,
  GroupRule,
  GroupSource,
  GroupsOutput,
  GroupsRefusal,
  GroupsSummary,
} from '@whombat/home-api/v2';
export { DERIVED_INPUTS_MAX as HOME_GROUP_READING_MAX, LOCAL_GROUP_MEMBERS_MAX, LOCAL_GROUPS_MAX };

/** The groups' words, in the page's language. */
export function homeGroupsWords(locale?: string | null) {
  return clientTree(locale, HOME_GROUPS_WORDS);
}
export type HomeGroupsWords = ReturnType<typeof homeGroupsWords>;

type Vars = Record<string, string | number>;
const fill = (text: string, vars: Vars) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));
const words = (o: HomeViewOptions) => homeGroupsWords(o.locale);
const count = (n: number, o: HomeViewOptions) => formatHomeCount(n, o.locale);

/** Rooms by their id, for the names a row shows; a room the app doesn't know shows as its id. */
export type HomeGroupRooms = ReadonlyMap<string, string>;
const roomName = (room: string | null, rooms: HomeGroupRooms | undefined, o: HomeViewOptions) =>
  room === null ? words(o).member.noRoom : (rooms?.get(room) ?? words(o).member.unknownRoom);

/* Who sees it ---------------------------------------------------------------------------------------------------- */

/** Whether a Home box has groups: Home API 2 from the minor that brought them. */
export function homeGroupsSpoken(api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined): boolean {
  return !!api && api.major === 2 && api.minor >= HOME_GROUPS_MINOR;
}

/** Whether this role reads groups: the owner alone. */
export function homeGroupsMayRead(role: HomeRole | null | undefined): boolean {
  return role === 'owner';
}

/** Whether a page shows the groups card at all: an owner, on a Home box that has them, on a route they may come by. */
export function homeGroupsShown(at: {
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  /** The route of the last session that opened; null before one did. */
  route: HomeRoute | null | undefined;
}): boolean {
  return (
    homeGroupsSpoken(at.api) &&
    homeGroupsMayRead(at.role) &&
    (at.route === 'home_network' || at.route === 'own_link')
  );
}

/** Who asks, and how: their role, the route of their session, and whether it is open now. */
export interface HomeGroupsAsker {
  role: HomeRole | null | undefined;
  route: HomeRoute | null | undefined;
  connected: boolean;
}

/** Why the groups are only shown, not changed: offline, or read too long ago. */
export type HomeGroupsReadOnly = 'offline' | 'stale';

export type HomeGroupsAccess =
  /** Below 2.26: no groups. */
  | { view: 'older' }
  /** Nothing to show: not the owner, a route groups may not come by, an answer that doesn't read, or from the future. */
  | { view: 'unavailable'; why: 'owner' | 'route' | 'answer' | 'future' }
  | {
      view: 'groups';
      summary: GroupsSummary;
      /** Connected and read within the last two minutes. */
      current: boolean;
      /** The owner may preview and confirm now. */
      choose: boolean;
      readOnly: HomeGroupsReadOnly | null;
    };

/**
 * What a page shows from the answer it holds, as the contract's `groupsView` decides: a role the app doesn't know yet
 * counts as a member, and a session that isn't open keeps the route it had, so the owner reads what Home said while a
 * short drop lasts but chooses nothing.
 */
export function homeGroupsAccess(
  api: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined,
  data: unknown,
  now: number,
  asker: HomeGroupsAsker,
): HomeGroupsAccess {
  const minor = api && api.major === 2 ? api.minor : -1;
  const role: HomeRole = asker.role ?? 'member';
  const route: HomeRoute = asker.route ?? 'whombat';
  const seen = groupsView(minor, data, now, { role, route, connected: asker.connected });
  if (seen.view === 'older') return { view: 'older' };
  if (seen.view === 'unavailable') {
    if (role !== 'owner') return { view: 'unavailable', why: 'owner' };
    if (route !== 'home_network' && route !== 'own_link') return { view: 'unavailable', why: 'route' };
    const summary = (data as { summary?: { checked?: unknown } } | null)?.summary;
    const checked = typeof summary?.checked === 'string' ? Date.parse(summary.checked) : Number.NaN;
    return { view: 'unavailable', why: Number.isFinite(checked) && checked > now ? 'future' : 'answer' };
  }
  const readOnly: HomeGroupsReadOnly | null = !asker.connected ? 'offline' : !seen.current ? 'stale' : null;
  return { view: 'groups', summary: seen.summary, current: seen.current, choose: seen.choose, readOnly };
}

/** When a summary stops counting as current (ms), so a page stops offering changes on time. */
export function homeGroupsFreshUntil(summary: Pick<GroupsSummary, 'checked'>): number {
  return Date.parse(summary.checked) + CHANNEL_SETUP_FRESH_SECONDS * 1000;
}

/** The line saying why the page only shows the groups now; null when the owner may change them. */
export function homeGroupsReadOnlyText(
  access: Extract<HomeGroupsAccess, { view: 'groups' }>,
  o: HomeViewOptions = {},
): string | null {
  const w = words(o).access;
  const when = homeMoveInWhen(access.summary.checked, o);
  if (access.readOnly === 'offline') return fill(w.offline, { when });
  if (access.readOnly === 'stale') return fill(w.stale, { when });
  return null;
}

/** What a page says when there are no groups to show; null where it shows nothing at all (not the owner's). */
export function homeGroupsUnavailableText(
  why: Extract<HomeGroupsAccess, { view: 'unavailable' }>['why'],
  o: HomeViewOptions = {},
): string | null {
  const w = words(o);
  if (why === 'owner') return null;
  if (why === 'route') return w.refused.route;
  return why === 'future' ? w.access.future : w.access.unavailable;
}

/* The summary ---------------------------------------------------------------------------------------------------- */

export interface HomeGroupsSummaryView {
  revision: number;
  /** `Version 52 · checked today at 10:00`. */
  checked: string;
  /** Groups that wait for the owner, those gone from Home Assistant, pending writes, members without a value, held rules. */
  counts: { key: 'waiting' | 'gone' | 'pending' | 'unmatched' | 'held'; text: string; warn: boolean }[];
  /** Every group, by source. */
  total: number;
  local: number;
  waiting: number;
  /** While the review record can't be read, every write through a group waits: said in a warning above the list. */
  unreadable: string | null;
  /** When nothing waits, or there are no groups at all. */
  quiet: string | null;
  /** The owner may make another local group. */
  roomForLocal: boolean;
}

export function homeGroupsSummaryView(
  summary: GroupsSummary,
  o: HomeViewOptions = {},
): HomeGroupsSummaryView {
  const w = words(o).summary;
  const g = summary.groups;
  const total = g.group + g.aggregate + g.area + g.local;
  const waiting = summary.review.new + summary.review.changed;
  const counts: HomeGroupsSummaryView['counts'] = [];
  if (waiting > 0)
    counts.push({ key: 'waiting', text: w.waiting(waiting, { count: count(waiting, o) }), warn: true });
  if (summary.review.gone > 0)
    counts.push({
      key: 'gone',
      text: w.gone(summary.review.gone, { count: count(summary.review.gone, o) }),
      warn: false,
    });
  if (summary.pending > 0)
    counts.push({
      key: 'pending',
      text: w.pending(summary.pending, { count: count(summary.pending, o) }),
      warn: true,
    });
  if (summary.unmatched > 0)
    counts.push({
      key: 'unmatched',
      text: w.unmatched(summary.unmatched, { count: count(summary.unmatched, o) }),
      warn: false,
    });
  if (summary.held > 0)
    counts.push({ key: 'held', text: w.held(summary.held, { count: count(summary.held, o) }), warn: true });
  return {
    revision: summary.revision,
    checked: fill(w.checked, { revision: summary.revision, when: homeMoveInWhen(summary.checked, o) }),
    counts,
    total,
    local: g.local,
    waiting,
    unreadable: summary.record === 'unreadable' ? words(o).record : null,
    quiet: total === 0 ? w.none : counts.length === 0 ? w.allReviewed : null,
    roomForLocal: g.local < LOCAL_GROUPS_MAX,
  };
}

/* One group ------------------------------------------------------------------------------------------------------ */

export type HomeGroupTone = 'ok' | 'warn' | 'plain';

export interface HomeGroupRowView {
  group: string;
  name: string;
  source: GroupSource;
  sourceText: string;
  modeText: string;
  /** Its room, for an area or a local group. */
  room: string | null;
  version: number;
  review: GroupReview;
  reviewText: string;
  tone: HomeGroupTone;
  /** A review waits on it: new, changed, or a record that can't be read. */
  attention: boolean;
  /** `1 joined · 1 moved room`: changes since the review; empty when none. */
  changes: string;
  writes: string;
  /** What waits for the owner before Home writes it; null when nothing does. */
  pending: string | null;
  /** How automations read it, or why they can't. */
  reads: string;
  rules: string;
  /** Who reviewed it last, or made it, and when; what it means when it is gone or can't be read. */
  reviewed: string;
  local: boolean;
}

const REVIEW_TONES: Record<GroupReview, HomeGroupTone> = {
  reviewed: 'ok',
  new: 'warn',
  changed: 'warn',
  gone: 'plain',
  unreadable: 'warn',
};

function readsText(row: GroupRow, o: HomeViewOptions): string {
  const w = words(o);
  switch (row.helper) {
    case 'installed':
    case 'kept_owner_edit':
    case 'kept_live':
      return fill(w.reads[row.helper], { helper: row.reads ?? '' });
    case 'refused':
      return fill(w.reads.refused, {
        why: homeList(
          row.blocked.map((b: GroupBlock) => w.blocked[b]),
          o.locale,
        ),
      });
    case 'word_taken':
      return w.reads.word_taken;
    default:
      return w.reads.none;
  }
}

export function homeGroupRowView(
  row: GroupRow,
  o: HomeViewOptions & { rooms?: HomeGroupRooms } = {},
): HomeGroupRowView {
  const w = words(o);
  const m = row.members;
  const changes = [
    m.added > 0 ? w.changes.added(m.added, { count: count(m.added, o) }) : null,
    m.removed > 0 ? w.changes.removed(m.removed, { count: count(m.removed, o) }) : null,
    m.moved > 0 ? w.changes.moved(m.moved, { count: count(m.moved, o) }) : null,
    m.unmatched > 0 ? w.changes.unmatched(m.unmatched, { count: count(m.unmatched, o) }) : null,
  ].filter((x): x is string => x !== null);
  const reviewed =
    row.review === 'gone'
      ? w.reviewLine.gone
      : row.review === 'unreadable'
        ? w.reviewLine.unreadable
        : row.reviewed
          ? fill(row.source === 'local' ? w.reviewLine.saved : w.reviewLine.reviewed, {
              name: row.reviewed.by,
              when: homeMoveInWhen(row.reviewed.at, o),
            })
          : w.reviewLine.never;
  return {
    group: row.group,
    name: row.name,
    source: row.source,
    sourceText: w.sources[row.source],
    modeText: w.modes[row.mode as GroupMode],
    room: row.room === null ? null : roomName(row.room, o.rooms, o),
    version: row.version,
    review: row.review,
    reviewText: w.review[row.review],
    tone: REVIEW_TONES[row.review],
    attention: groupNeedsReview(row),
    changes: changes.join(' · '),
    writes:
      row.writes.allowed > 0
        ? w.writes.some(row.writes.allowed, { count: count(row.writes.allowed, o) })
        : w.writes.none,
    pending:
      row.writes.pending > 0
        ? w.writes.pending(row.writes.pending, { count: count(row.writes.pending, o) })
        : null,
    reads: readsText(row, o),
    rules: [
      row.rules > 0 ? w.rules.some(row.rules, { count: count(row.rules, o) }) : w.rules.none,
      row.held > 0 ? w.rules.held(row.held, { count: count(row.held, o) }) : null,
    ]
      .filter((x): x is string => x !== null)
      .join(' · '),
    reviewed,
    local: row.source === 'local',
  };
}

/* A group's members, what it sends, and who uses it ---------------------------------------------------------------- */

const WRITE_TONES: Record<GroupMemberWrite, HomeGroupTone> = {
  allowed: 'ok',
  pending: 'warn',
  reads: 'plain',
  none: 'plain',
};

export interface HomeGroupMemberView {
  /** A key that stays the same while the member does: its value, or its name for one Home has no value for. */
  key: string;
  value: string | null;
  device: string | null;
  name: string;
  room: string;
  kind: string;
  write: GroupMemberWrite;
  writeText: string;
  tone: HomeGroupTone;
  /** Joined, left or moved since the review; null when kept. */
  change: string | null;
  changeKind: GroupMember['change']['change'];
  /** What stops it, in words; null when nothing does. */
  problem: string | null;
  /** Inverted, and how deep it sat, when it isn't a direct member. */
  notes: string[];
}

export function homeGroupMemberView(
  m: GroupMember,
  o: HomeViewOptions & { rooms?: HomeGroupRooms } = {},
): HomeGroupMemberView {
  const w = words(o).member;
  const c = m.change;
  const change =
    c.change === 'added'
      ? w.change.added
      : c.change === 'removed'
        ? w.change.removed
        : c.change === 'moved'
          ? c.from === null
            ? w.change.movedNoRoom
            : fill(w.change.moved, { room: roomName(c.from, o.rooms, o) })
          : null;
  return {
    key: m.value ?? `name:${m.name}`,
    value: m.value,
    device: m.device,
    name: m.name,
    room: roomName(m.room, o.rooms, o),
    kind: words(o).kinds[m.kind as GroupMemberKind],
    write: m.write,
    writeText: w.write[m.write],
    tone: m.problem && m.problem !== 'unavailable' ? 'warn' : WRITE_TONES[m.write],
    change,
    changeKind: c.change,
    problem: m.problem ? w.problem[m.problem] : null,
    notes: [
      m.inverted ? w.inverted : null,
      m.depth > 0 ? w.depth(m.depth, { count: count(m.depth, o) }) : null,
    ].filter((x): x is string => x !== null),
  };
}

export interface HomeGroupEffectView {
  action: GroupAction;
  label: string;
  line: string;
  pending: boolean;
}

export function homeGroupEffectView(e: GroupEffect, o: HomeViewOptions = {}): HomeGroupEffectView {
  const w = words(o);
  return {
    action: e.action,
    label: w.actions[e.action],
    line: [
      w.effect.reaches(e.reaches, { count: count(e.reaches, o) }),
      e.pending > 0 ? w.effect.pending(e.pending, { count: count(e.pending, o) }) : null,
      e.rules > 0 ? w.effect.rules(e.rules, { count: count(e.rules, o) }) : null,
      e.scenes > 0 ? w.effect.scenes(e.scenes, { count: count(e.scenes, o) }) : null,
    ]
      .filter((x): x is string => x !== null)
      .join(' · '),
    pending: e.pending > 0,
  };
}

export interface HomeGroupRuleView {
  rule: string;
  name: string;
  uses: string;
  state: GroupRule['state'];
  stateText: string;
  tone: HomeGroupTone;
}

export function homeGroupRuleView(r: GroupRule, o: HomeViewOptions = {}): HomeGroupRuleView {
  const w = words(o);
  return {
    rule: r.rule,
    name: r.name,
    uses: r.scene ? `${w.ruleUse[r.uses]} · ${w.ruleUse.scene}` : w.ruleUse[r.uses],
    state: r.state,
    stateText: w.ruleState[r.state],
    tone: r.state === 'held' ? 'warn' : r.state === 'covered' ? 'ok' : 'plain',
  };
}

/**
 * A next step as the page offers it: the owner's own review here (`approve`), a page that already exists with its own
 * checks (an automation, a device, Bring in, adding a device), or only words where nothing here can open it.
 */
export type HomeGroupNextView =
  | { action: 'approve'; kind: 'approve'; label: string }
  | { action: 'check_rule' | 'reapprove'; kind: 'rule'; label: string; rule: string }
  | { action: 'choose_writer'; kind: 'device'; label: string; device: string; line: string }
  | { action: 'bring_in_again'; kind: 'bring_in'; label: string }
  | { action: 'add_device'; kind: 'add_device'; label: string }
  | { action: GroupNextAction; kind: 'text'; label: string };

/** The next steps of a group: where each one opens, from what the detail shows. Nothing here acts by itself. */
export function homeGroupNextView(
  detail: Pick<Extract<GroupsOutput, { status: 'group' }>, 'next' | 'rules' | 'members' | 'group'>,
  o: HomeViewOptions = {},
): HomeGroupNextView[] {
  const w = words(o).next;
  const held = detail.rules.find((r) => r.state === 'held');
  const tie = detail.members.find((m) => m.problem === 'tie' && m.device !== null);
  return detail.next.map((action): HomeGroupNextView => {
    switch (action) {
      case 'approve':
        return groupNeedsReview(detail.group)
          ? { action, kind: 'approve', label: w.approve }
          : { action, kind: 'text', label: w.approve };
      case 'check_rule':
      case 'reapprove':
        return held
          ? { action, kind: 'rule', label: w[action], rule: held.rule }
          : { action, kind: 'text', label: w[action] };
      case 'choose_writer':
        return tie?.device
          ? {
              action,
              kind: 'device',
              label: w.choose_writer,
              device: tie.device,
              line: fill(w.chooseWriterLine, { name: tie.name }),
            }
          : { action, kind: 'text', label: w.choose_writer };
      case 'bring_in_again':
        return { action, kind: 'bring_in', label: w.bring_in_again };
      case 'add_device':
        return { action, kind: 'add_device', label: w.add_device };
      default: {
        // A step a newer Home box names: its words, if any, and nothing to open.
        const unknown: never = action;
        return { action: unknown, kind: 'text', label: String(unknown) };
      }
    }
  });
}

export interface HomeGroupDetailView {
  members: HomeGroupMemberView[];
  /** `2 more members`, paged with Show more; null when every member is listed. */
  membersMore: string | null;
  effects: HomeGroupEffectView[];
  noEffects: string | null;
  rules: HomeGroupRuleView[];
  rulesMore: string | null;
  next: HomeGroupNextView[];
}

/** A group opened: its members (the extra pages read after the first), what it sends, who uses it, and what's next. */
export function homeGroupDetailView(
  detail: Extract<GroupsOutput, { status: 'group' }>,
  o: HomeViewOptions & { rooms?: HomeGroupRooms; morePages?: readonly GroupMember[] } = {},
): HomeGroupDetailView {
  const w = words(o).detail;
  const seen = new Set<string>();
  const members: HomeGroupMemberView[] = [];
  for (const m of [...detail.members, ...(o.morePages ?? [])]) {
    const view = homeGroupMemberView(m, o);
    if (seen.has(view.key)) continue;
    seen.add(view.key);
    members.push(view);
  }
  const more = Math.max(0, detail.group.members.total - members.length);
  return {
    members,
    membersMore: more > 0 ? w.membersMore(more, { count: count(more, o) }) : null,
    effects: detail.effects.map((e) => homeGroupEffectView(e, o)),
    noEffects: detail.effects.length === 0 ? w.noEffects : null,
    rules: detail.rules.map((r) => homeGroupRuleView(r, o)),
    rulesMore:
      detail.rulesMore > 0 ? w.rulesMore(detail.rulesMore, { count: count(detail.rulesMore, o) }) : null,
    next: homeGroupNextView(detail, o),
  };
}

/* Filters -------------------------------------------------------------------------------------------------------- */

/** What the list shows: those waiting for a review, every group, or the owner's own. Each only narrows. */
export type HomeGroupsShow = 'attention' | 'all' | 'local';

/** The read of one page of groups with this filter, after a page's cursor. */
export function homeGroupsListInput(
  show: HomeGroupsShow,
  after?: string | null,
): Extract<GroupsInput, { action: 'groups' }> {
  return GroupsInputSchema.parse({
    action: 'groups',
    ...(show === 'attention' && { attention: true }),
    ...(show === 'local' && { source: 'local' }),
    ...(after && { after }),
  }) as Extract<GroupsInput, { action: 'groups' }>;
}

/* Choosing members ----------------------------------------------------------------------------------------------- */

/** An output the owner may put in a local group: a value of a device that a step may set, never a helper or an event. */
export interface HomeGroupCandidate {
  value: string;
  name: string;
  device: string;
  room: string | null;
  roomName: string;
}

/** The outputs to choose from, in Rooms' order, each once. The Home box still checks each is writable now. */
export function homeGroupCandidates(
  choices: Pick<HomeEditorChoices, 'rooms'> | null | undefined,
  o: HomeViewOptions = {},
): HomeGroupCandidate[] {
  const out: HomeGroupCandidate[] = [];
  const seen = new Set<string>();
  for (const room of choices?.rooms ?? [])
    for (const device of room.devices)
      for (const v of device.values) {
        if (!v.writable || homeHelperValue(v.id) || homeEventValue(v.id) || seen.has(v.id)) continue;
        seen.add(v.id);
        out.push({
          value: v.id,
          name: v.name === v.deviceName ? v.name : `${v.deviceName} · ${v.name}`,
          device: v.device,
          room: room.id,
          roomName: room.id === null || room.name === null ? words(o).member.noRoom : room.name,
        });
      }
  return out;
}

/** Candidates whose name or room holds what was typed, ignoring case; all of them for nothing typed. */
export function homeGroupCandidatesFound(
  candidates: readonly HomeGroupCandidate[],
  find: string,
): HomeGroupCandidate[] {
  const q = find.trim().toLocaleLowerCase();
  if (!q) return [...candidates];
  return candidates.filter(
    (c) => c.name.toLocaleLowerCase().includes(q) || c.roomName.toLocaleLowerCase().includes(q),
  );
}

/** A helper word from a group's name: `Bedroom lamps` → `bedroom-lamps-on`, within the helper alphabet. */
export function homeGroupHelperWord(name: string): string {
  const base = name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 37)
    .replace(/-+$/g, '');
  return base ? `${base}-on` : 'group-on';
}

/** How a draft reads its members: none, any or all of them on, or (when changing a group) as it is. */
export type HomeGroupReadingChoice = 'keep' | 'none' | 'any_on' | 'all_on';

/** What the owner typed and chose for a local group, made or changed. */
export interface HomeGroupDraft {
  name: string;
  room: string | null;
  members: readonly string[];
  reading: HomeGroupReadingChoice;
  word: string;
}

export type HomeGroupDraftProblem = 'name' | 'members' | 'reading' | 'word' | 'nothing';

/** A new draft: empty, or the group being changed as it is now. */
export function homeGroupDraft(
  from?: { row: Pick<GroupRow, 'name' | 'room' | 'reads'>; members: readonly string[] } | null,
): HomeGroupDraft {
  if (!from) return { name: '', room: null, members: [], reading: 'none', word: '' };
  return {
    name: from.row.name,
    room: from.row.room,
    members: [...from.members],
    reading: 'keep',
    word: from.row.reads ? from.row.reads.replace(/^helper\./, '') : '',
  };
}

function draftProblems(d: HomeGroupDraft): HomeGroupDraftProblem[] {
  const out: HomeGroupDraftProblem[] = [];
  if (!Name.safeParse(d.name).success) out.push('name');
  const members = new Set(d.members);
  if (members.size === 0 || members.size > LOCAL_GROUP_MEMBERS_MAX) out.push('members');
  if (
    (d.reading === 'any_on' || d.reading === 'all_on') &&
    (members.size < 2 || members.size > DERIVED_INPUTS_MAX)
  )
    out.push('reading');
  if ((d.reading === 'any_on' || d.reading === 'all_on') && !ValueWord.safeParse(d.word).success)
    out.push('word');
  return out;
}

/** A new local group as the contract takes it, or what stops it. */
export function homeGroupCreateChange(
  d: HomeGroupDraft,
):
  | { ok: true; change: Extract<GroupChange, { kind: 'create' }> }
  | { ok: false; problems: HomeGroupDraftProblem[] } {
  const problems = draftProblems(d);
  if (problems.length > 0) return { ok: false, problems };
  const reads = d.reading === 'any_on' || d.reading === 'all_on' ? { op: d.reading, helper: d.word } : null;
  const read = GroupsInputSchema.safeParse({
    action: 'preview',
    revision: 1,
    change: { kind: 'create', name: d.name.trim(), room: d.room, members: [...new Set(d.members)], reads },
  });
  if (!read.success || read.data.action !== 'preview' || read.data.change.kind !== 'create')
    return { ok: false, problems: ['name'] };
  return { ok: true, change: read.data.change };
}

/**
 * A change of a local group as the contract takes it: only what differs from the group as read, members added and
 * removed by value, and the reading only when the owner chose another. What stops it otherwise.
 */
export function homeGroupEditChange(
  row: Pick<GroupRow, 'group' | 'version' | 'name' | 'room' | 'reads'>,
  members: readonly string[],
  d: HomeGroupDraft,
):
  | { ok: true; change: Extract<GroupChange, { kind: 'edit' }> }
  | { ok: false; problems: HomeGroupDraftProblem[] } {
  const problems = draftProblems(d);
  if (problems.length > 0) return { ok: false, problems };
  const now = new Set(members);
  const want = new Set(d.members);
  const add = [...want].filter((v) => !now.has(v));
  const remove = [...now].filter((v) => !want.has(v));
  const name = d.name.trim() !== row.name ? d.name.trim() : undefined;
  const room = d.room !== row.room ? d.room : undefined;
  let reads: Extract<GroupChange, { kind: 'edit' }>['reads'];
  if (d.reading === 'none') reads = row.reads === null ? undefined : null;
  else if (d.reading === 'any_on' || d.reading === 'all_on') reads = { op: d.reading, helper: d.word };
  if (
    name === undefined &&
    room === undefined &&
    reads === undefined &&
    add.length === 0 &&
    remove.length === 0
  )
    return { ok: false, problems: ['nothing'] };
  const read = GroupsInputSchema.safeParse({
    action: 'preview',
    revision: 1,
    change: {
      kind: 'edit',
      group: row.group,
      version: row.version,
      ...(name !== undefined && { name }),
      ...(room !== undefined && { room }),
      add,
      remove,
      ...(reads !== undefined && { reads }),
    },
  });
  if (!read.success || read.data.action !== 'preview' || read.data.change.kind !== 'edit')
    return { ok: false, problems: ['name'] };
  return { ok: true, change: read.data.change };
}

/** Approving a group's change as it was read, at its version. */
export function homeGroupApproveChange(row: Pick<GroupRow, 'group' | 'version'>): GroupChange {
  return { kind: 'approve', group: row.group, version: row.version };
}

/** Removing a local group as it was read, at its version. */
export function homeGroupRemoveChange(row: Pick<GroupRow, 'group' | 'version'>): GroupChange {
  return { kind: 'remove', group: row.group, version: row.version };
}

/** The preview to ask for: the change at the revision the owner saw, checked against the contract. */
export function homeGroupsPreviewInput(
  revision: number,
  change: GroupChange,
): Extract<GroupsInput, { action: 'preview' }> {
  return GroupsInputSchema.parse({ action: 'preview', revision, change }) as Extract<
    GroupsInput,
    { action: 'preview' }
  >;
}

/** The draft's problems in words. */
export function homeGroupDraftProblemText(problem: HomeGroupDraftProblem, o: HomeViewOptions = {}): string {
  const w = words(o).form.problems;
  if (problem === 'members') return fill(w.members, { max: LOCAL_GROUP_MEMBERS_MAX });
  if (problem === 'reading') return fill(w.reading, { max: DERIVED_INPUTS_MAX });
  return w[problem];
}

/* The preview ---------------------------------------------------------------------------------------------------- */

export interface HomeGroupPreviewMemberView {
  value: string;
  name: string;
  room: string;
  change: string | null;
  before: string;
  after: string;
  /** Home writes it after and didn't before: a write the owner gives by confirming. */
  gains: boolean;
  /** Home wrote it before and won't after. */
  loses: boolean;
}

export interface HomeGroupPreviewView {
  kind: GroupChange['kind'];
  title: string;
  lead: string;
  members: HomeGroupPreviewMemberView[];
  membersMore: string | null;
  /** The writes gained and lost, or that they stay the same. */
  writes: string[];
  helper: string;
  rules: {
    rule: string;
    name: string;
    effect: GroupPreviewRule['effect'];
    text: string;
    tone: HomeGroupTone;
  }[];
  rulesMore: string | null;
  noRules: string | null;
  /** That no automation writes more by itself; shown whenever a write is gained or a rule is held. */
  nothingBroadens: string | null;
  /** `This preview holds until 10:05…`. */
  holds: string;
  confirm: string;
  /** The preview says what it does as the contract checks it; an app never offers to confirm one that doesn't. */
  holdsUp: boolean;
}

/** A preview in words, for the group named (its name as the page read it, or the new group's). */
export function homeGroupPreviewView(
  p: GroupPreview,
  name: string,
  o: HomeViewOptions & { rooms?: HomeGroupRooms } = {},
): HomeGroupPreviewView {
  const w = words(o);
  const pw = w.preview;
  const kind = p.change.kind;
  const write = (x: GroupMemberWrite) => w.member.write[x];
  const gains = (m: GroupPreviewMember) => m.after === 'allowed' && m.before !== 'allowed';
  const loses = (m: GroupPreviewMember) => m.before === 'allowed' && m.after !== 'allowed';
  const writes = [
    p.writes.gained > 0 ? pw.gained(p.writes.gained, { count: count(p.writes.gained, o) }) : null,
    p.writes.lost > 0 ? pw.lost(p.writes.lost, { count: count(p.writes.lost, o) }) : null,
  ].filter((x): x is string => x !== null);
  const held = p.rules.some((r) => r.effect === 'held');
  return {
    kind,
    title: fill(pw.title[kind], { name }),
    lead: pw.lead,
    members: p.members.map((m) => ({
      value: m.value,
      name: m.name,
      room: roomName(m.room, o.rooms, o),
      change:
        m.change === 'kept'
          ? null
          : m.change === 'moved'
            ? w.member.change.movedNoRoom
            : w.member.change[m.change],
      before: fill(pw.before, { write: write(m.before) }),
      after: fill(pw.after, { write: write(m.after) }),
      gains: gains(m),
      loses: loses(m),
    })),
    membersMore: p.membersMore > 0 ? pw.membersMore(p.membersMore, { count: count(p.membersMore, o) }) : null,
    writes: writes.length > 0 ? writes : [pw.noWrites],
    helper: fill(pw.helper[p.reads.helper], { before: p.reads.before ?? '', after: p.reads.after ?? '' }),
    rules: p.rules.map((r) => ({
      rule: r.rule,
      name: r.name,
      effect: r.effect,
      text: pw.effect[r.effect](r.members, { count: count(r.members, o) }),
      tone: r.effect === 'held' ? 'warn' : 'plain',
    })),
    rulesMore: p.rulesMore > 0 ? pw.rulesMore(p.rulesMore, { count: count(p.rulesMore, o) }) : null,
    noRules: p.rules.length === 0 && p.rulesMore === 0 ? pw.noRules : null,
    nothingBroadens: p.writes.gained > 0 || held ? pw.nothingBroadens : null,
    holds: fill(pw.holds, { time: homeClock(p.expires, o) }),
    confirm: pw.confirm[kind],
    holdsUp: groupPreviewHolds(p),
  };
}

/** What a saved change says: what was done, and the automations it holds. */
export function homeGroupSavedText(
  saved: Extract<GroupsOutput, { status: 'saved' }>,
  name: string,
  o: HomeViewOptions = {},
): string {
  const w = words(o).saved;
  const held = saved.group?.held ?? 0;
  return [
    saved.again ? w.again : fill(w[saved.change], { name: saved.group?.name ?? name }),
    held > 0 && (saved.change === 'approve' || saved.change === 'edit')
      ? w.held(held, { count: count(held, o) })
      : null,
  ]
    .filter((x): x is string => x !== null)
    .join(' ');
}

/** A refusal in words. */
export function homeGroupsRefusalText(why: GroupsRefusal, o: HomeViewOptions = {}): string {
  return words(o).refused[why];
}

/** How many members a group's detail lists at most; a local group never has more. */
export const HOME_GROUP_DETAIL_MEMBERS = GROUP_DETAIL_MEMBERS_MAX;
