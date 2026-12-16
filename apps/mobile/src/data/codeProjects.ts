/**
 * The Projects place on the phone (docs/decisions/projects.md): whether its tab shows, today's numbers as
 * tiles, the cards of the work at hand by who started it (the assistant's own, handed over, the person's own, from
 * Chat), the lighter way row of a thread, what a waiting thread asks, the settle line and the project's settings as
 * words. Pure: no React Native imports, unit-tested; the screens are `screens/projects/`.
 */
import {
  codeProjectDot,
  codeTileCount,
  codeTilesShown,
  lightWay,
  type ProjectWayItem,
  type ProjectWayKey,
  projectWorkWords,
} from '@whombat/client';
import {
  type CodeChangeKind,
  type CodeChatWork,
  type CodeKindSource,
  type CodeProjectAsk,
  type CodeProjectDone,
  type CodeProjectSettingsResponse,
  type CodeProjectSummary,
  type CodeQuietReason,
  type CodeSettled,
  type CodeSettleLine,
  type CodeSettleWhy,
  type CodeThreadCard,
  type CodeThreadStatus,
  type CodeTile,
  type CodeToday,
  type CodeWorkPeek,
  type CouncilSeatSetup,
  kindSetupOf,
  type LightStage,
  PROJECT_THREAD_INTENTS,
  type ProjectThreadIntent,
  resolveCouncil,
  resolveFinishLine,
  type SoftwareCouncil,
  type SoftwareFinishLine,
  type SoftwareKindSetup,
  type SoftwareModel,
  WORK_KINDS,
  type WorkKind,
} from '@whombat/core';
import type { CodeTileResponse } from '@whombat/core/contracts';
import { formatClock, formatShortWeekday } from '@whombat/core/text';
import { CODE_PROJECTS_MINOR, type ProtocolVersion, protocolAtLeast } from '@whombat/protocol/session';
import { mobileTranslator } from '../i18n/translate';

/* The tab ---------------------------------------------------------------------------------------------------------- */

/**
 * Whether to ask the box for the place at all: the owner's, on one Whombat (All Whombats keeps the lists every Whombat
 * has), on a box new enough. Without a session (the demo, a development box reached directly) the answer decides: a box
 * without the place refuses, and the tab stays away.
 */
export function projectsAsked(input: {
  owner: boolean;
  all: boolean;
  protocol: ProtocolVersion | null | undefined;
}): boolean {
  const recent = input.protocol === null || protocolAtLeast(input.protocol, CODE_PROJECTS_MINOR);
  return input.owner && !input.all && recent;
}

/**
 * Whether the bar has Projects: asked (above), and the box says software development is on there. An older box keeps
 * the four tabs.
 */
export function projectsTabOn(input: {
  owner: boolean;
  all: boolean;
  protocol: ProtocolVersion | null | undefined;
  /** `codeProjects.list`'s `on`; undefined while it hasn't answered, or when it refused. */
  on: boolean | undefined;
}): boolean {
  return projectsAsked(input) && input.on === true;
}

/* Today's tiles ---------------------------------------------------------------------------------------------------- */

export interface CodeTileView {
  tile: CodeTile;
  label: string;
  today: number;
  /** “67 this week”. */
  week: string;
  /** Landed's “3 by pull request”; null for the others. */
  sub: string | null;
  /** What a screen reader hears: the label, today and this week. */
  spoken: string;
}

/**
 * The tiles in their order, as the web shows them: Landed, Fixes, New features, Issues solved (with GitHub), Reached
 * Beta (only where it counts) and Threads settled.
 */
export function codeTiles(today: CodeToday, locale?: string | null): CodeTileView[] {
  const { t } = mobileTranslator(locale);
  return codeTilesShown(today).map((key: CodeTile) => {
    const count = codeTileCount(today, key);
    const label = t(`codeProjects.tile.${key}`);
    return {
      tile: key,
      label,
      today: count.today,
      week: t('codeProjects.tile.week', { count: count.week }),
      sub: key === 'landed' ? t('codeProjects.tile.byPr', { count: today.landed.byPr }) : null,
      spoken: t('codeProjects.tile.spoken', { label, today: count.today, week: count.week }),
    };
  });
}

/** The quiet line under the tiles: changes the assistant hasn't read yet, or why only one tile shows; null: none. */
export function tilesNote(today: CodeToday, assistant: string, locale?: string | null): string | null {
  const { t } = mobileTranslator(locale);
  if (!today.github) return t('codeProjects.tile.noGithub');
  if (today.pending > 0) return t('codeProjects.tile.pending', { count: today.pending, assistant });
  return null;
}

/* The lighter way row ---------------------------------------------------------------------------------------------- */

const LIGHT_KEYS: Record<LightStage, ProjectWayKey> = {
  building: 'build',
  checks: 'checks',
  landing: 'land',
  beta: 'beta',
};

/**
 * A thread's way row, lighter than a project step's (the shared `lightWay`): Building › Checks › Landing, and Beta only
 * for Whombat's own repository (`beta`); no Review. Drawn by the same `ProjectWay` as a project's row.
 */
export function lightWayRow(
  stage: LightStage | null,
  beta: boolean,
  locale?: string | null,
): ProjectWayItem[] {
  const w = projectWorkWords(locale).way;
  const { t } = mobileTranslator(locale);
  return lightWay(stage, beta).map(({ stage: s, state }) => {
    const key = LIGHT_KEYS[s];
    const word = s === 'checks' ? t('codeProjects.way.checks') : w[key];
    return { key, word, state, spoken: `${word}, ${w.state[state]}` };
  });
}

/* Work cards ------------------------------------------------------------------------------------------------------- */

/** How a card's mark reads: at work, waiting for the person, quiet, or stopped with an error. */
export type CodeWorkTone = 'live' | 'warn' | 'calm' | 'bad';

/** The one button of a card that isn't one of the assistant's projects. */
export type CodeWorkAction =
  | { kind: 'takeBack'; label: string }
  | { kind: 'hand'; label: string }
  | { kind: 'openChat'; label: string }
  | { kind: 'openThread'; label: string };

export interface CodeWorkCardView {
  key: string;
  origin: 'dusty' | 'handed' | 'own' | 'chat';
  /** “Neo’s” (a job started in the project's chat), “Handed over”, “Yours”, “From Chat”. */
  originWord: string;
  title: string;
  /** What it does now, in a few words. */
  line: string;
  tone: CodeWorkTone;
  way: ProjectWayItem[];
  action: CodeWorkAction;
  /** The thread in T3 Code; null for a job from Chat, or when the box can't say. */
  url: string | null;
  /** Every word a screen reader needs, once. */
  spoken: string;
}

const STATUS_TONE: Record<CodeThreadStatus, CodeWorkTone> = {
  working: 'live',
  waiting: 'warn',
  idle: 'calm',
  failed: 'bad',
};

/** A handed or own thread's card: its own title, what it does now, the lighter way row and its one button. */
export function threadCard(
  card: CodeThreadCard,
  beta: boolean,
  assistant: string,
  locale?: string | null,
): CodeWorkCardView {
  const { t } = mobileTranslator(locale);
  const handed = card.state === 'handed';
  const origin = handed ? 'handed' : 'own';
  const originWord = t(`codeProjects.origin.${origin}`);
  const line = card.activity?.trim() || t(`codeProjects.work.status.${card.status}`);
  const action: CodeWorkAction = handed
    ? { kind: 'takeBack', label: t('codeProjects.work.takeBack') }
    : { kind: 'hand', label: t('codeProjects.work.hand', { assistant }) };
  return {
    key: `thread:${card.threadId}`,
    origin,
    originWord,
    title: card.title,
    line,
    tone: STATUS_TONE[card.status],
    way: lightWayRow(card.stage, beta, locale),
    action,
    url: card.url,
    spoken: [card.title, originWord, line].join('. '),
  };
}

/** A thread another agent started under a card, as one small line: its title, program and status. */
export interface CodeUnderRow {
  key: string;
  title: string;
  /** “Claude · claude-opus-5-5 · At work”. */
  meta: string;
  tone: CodeWorkTone;
  url: string | null;
  spoken: string;
}

/**
 * The threads other agents started under a card (and under those), skipping any that show as cards of their own: a
 * thread whose parent isn't among the cards shows on top instead (`ownCardsShown`).
 */
export function threadsUnder(
  parentId: string,
  own: readonly CodeThreadCard[],
  shown: ReadonlySet<string>,
): CodeThreadCard[] {
  const found: CodeThreadCard[] = [];
  const parents = [parentId];
  for (let i = 0; i < parents.length; i++) {
    for (const t of own) {
      if (t.parentThreadId !== parents[i] || shown.has(t.threadId) || found.includes(t)) continue;
      found.push(t);
      parents.push(t.threadId);
    }
  }
  return found;
}

export function underRow(card: CodeThreadCard, locale?: string | null): CodeUnderRow {
  const { t } = mobileTranslator(locale);
  const meta = [card.program, t(`codeProjects.work.status.${card.status}`)].filter(Boolean).join(' · ');
  return {
    key: card.threadId,
    title: card.title,
    meta,
    tone: STATUS_TONE[card.status],
    url: card.url,
    spoken: `${card.title}. ${meta}`,
  };
}

/**
 * A job started in a chat: where it stands, its way row, and the way back to its thread. One started in the project's
 * own chat (a job or `/code` from the project page) is the assistant's work here and opens there; one from Chat opens in
 * Chat.
 */
export function chatWorkCard(
  work: CodeChatWork,
  beta: boolean,
  assistant: string,
  locale?: string | null,
): CodeWorkCardView {
  const { t } = mobileTranslator(locale);
  const here = work.inProject === true;
  const originWord = here ? t('codeProjects.origin.dusty', { assistant }) : t('codeProjects.origin.chat');
  const line =
    work.label?.trim() ||
    t(
      work.needsYou
        ? 'codeProjects.work.status.waiting'
        : work.live
          ? 'codeProjects.work.status.working'
          : 'codeProjects.work.status.idle',
    );
  return {
    key: `chat:${work.conversationId}:${work.rootId ?? ''}:${work.title}`,
    origin: here ? 'dusty' : 'chat',
    originWord,
    title: work.title,
    line,
    tone: work.needsYou ? 'warn' : work.live ? 'live' : 'calm',
    way: lightWayRow(work.stage, beta, locale),
    action: here
      ? { kind: 'openThread', label: t('codeProjects.work.openThread') }
      : { kind: 'openChat', label: t('codeProjects.work.openChat') },
    url: null,
    spoken: [work.title, originWord, line].join('. '),
  };
}

/** The assistant's own work's origin word (“Neo’s”). */
export function dustyOrigin(assistant: string, locale?: string | null): string {
  return mobileTranslator(locale).t('codeProjects.origin.dusty', { assistant });
}

/* All projects ----------------------------------------------------------------------------------------------------- */

export interface CodeProjectCardView {
  id: string;
  name: string;
  repo: string | null;
  /** Whether the person starred it; undefined from a Whombat that can't star projects (no star shows). */
  favorite: boolean | undefined;
  /** The letter on its tile. */
  letter: string;
  tone: CodeWorkTone;
  /** “4 at work · 2 need you”, or the assistant's line on a calm project, or “Calm”. */
  status: string;
  /** The status without what needs the person (“4 at work”); empty when only that is left. */
  lead: string;
  /** “4 at work”; null when nothing is. */
  working: string | null;
  /** “2 need you”, drawn in amber after the lead; null when nothing does. */
  needs: string | null;
  /** Whether the status names what needs the person. */
  needsYou: boolean;
  rows: CodeProjectPeekRow[];
  /** “2 more”, when more is at work than the rows show; null otherwise. */
  more: string | null;
  spoken: string;
}

export interface CodeProjectPeekRow {
  key: string;
  title: string;
  /** Where it stands: its stage, “Needs you”, its label. */
  where: string;
  tone: CodeWorkTone;
}

/** At most this many pieces of work show on a project's card: enough to recognise it, short enough to scan the list. */
export const PEEK_ROWS = 3;

/** Where a piece of work stands on its project's card, in one or two words. */
function peekWhere(peek: CodeWorkPeek, beta: boolean, assistant: string, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  if (peek.needsYou) return t('codeProjects.work.needsYou');
  if (peek.label?.trim()) return peek.label.trim();
  const now = lightWayRow(peek.stage, beta, locale).find((x) => x.state === 'now');
  if (now) return now.word;
  return peek.origin === 'dusty'
    ? t('codeProjects.work.planning', { assistant })
    : t('codeProjects.work.status.working');
}

/** A project's card on All projects: its tile, how busy it is, and the first few pieces of work. */
export function projectCardView(
  s: CodeProjectSummary,
  assistant: string,
  locale?: string | null,
): CodeProjectCardView {
  const { t } = mobileTranslator(locale);
  const needs = s.needsYou > 0 ? t('codeProjects.card.needsYou', { count: s.needsYou }) : null;
  const lead =
    s.atWork > 0
      ? t('codeProjects.card.atWork', { count: s.atWork })
      : needs
        ? ''
        : s.line?.trim() || t('codeProjects.card.calm');
  const status = [lead, needs].filter(Boolean).join(' · ');
  const dot = codeProjectDot(s);
  const tone: CodeWorkTone = dot === 'wait' ? 'warn' : dot === 'work' ? 'live' : 'calm';
  const shown = s.work.slice(0, PEEK_ROWS);
  const rows = shown.map((w, i) => ({
    key: `${i}:${w.title}`,
    title: w.title,
    where: peekWhere(w, s.project.beta, assistant, locale),
    tone: (w.needsYou ? 'warn' : 'live') as CodeWorkTone,
  }));
  const left = Math.max(0, s.atWork - shown.length);
  return {
    id: s.project.id,
    name: s.project.name,
    repo: s.project.repo,
    favorite: s.project.favorite,
    letter: letterOf(s.project.name),
    tone,
    status,
    lead,
    working: s.atWork > 0 ? t('codeProjects.card.atWork', { count: s.atWork }) : null,
    needs,
    needsYou: s.needsYou > 0,
    rows,
    more: left > 0 && shown.length >= PEEK_ROWS ? t('codeProjects.card.more', { count: left }) : null,
    spoken: [s.project.name, status, ...rows.map((r) => `${r.title}, ${r.where}`)].join('. '),
  };
}

/** The first letter of a name, as its tile shows it. */
export function letterOf(name: string): string {
  const first = Array.from(name.trim())[0] ?? '?';
  return first.toLocaleUpperCase();
}

/* Needs you -------------------------------------------------------------------------------------------------------- */

/** What the person can do about a question, a plan or a permission a thread waits on. */
export interface CodeAskView {
  id: string;
  threadId: string;
  /** “From “make chat open faster” · handed to Neo”. */
  from: string;
  text: string;
  /** Under it, quietly: why the assistant leaves it alone (a plan or a permission, the person's own thread); else null. */
  note: string | null;
  /** A handed thread's own options, answered here; empty for anything the person answers in T3 Code. */
  options: string[];
  /** A handed thread's free question: the person's own words go on unchanged. */
  words: boolean;
  /** Opens the thread in T3 Code: “Answer in T3 Code”, “Open in T3 Code to approve”; null without one. */
  openLabel: string | null;
  /** “Hand to Neo” on the person's own thread. */
  hand: string | null;
  /** “Talk about it” on a handed thread. */
  talk: string | null;
  url: string | null;
}

/**
 * A waiting thread's ask: a handed thread's question is answered here (one of its options, or the person's words); a
 * plan or a permission is approved in T3 Code, whoever's thread it is; the person's own thread is answered in T3 Code or
 * handed over.
 */
export function askView(ask: CodeProjectAsk, assistant: string, locale?: string | null): CodeAskView {
  const { t } = mobileTranslator(locale);
  const handed = ask.state === 'handed';
  const question = ask.kind === 'question';
  const from = handed
    ? t('codeProjects.ask.fromHanded', { thread: ask.threadTitle, assistant })
    : t('codeProjects.ask.fromOwn', { thread: ask.threadTitle });
  const openLabel = !ask.url
    ? null
    : !question
      ? t('codeProjects.ask.openToApprove')
      : handed
        ? null
        : t('codeProjects.ask.answerInT3');
  return {
    id: ask.id,
    threadId: ask.threadId,
    from,
    text: ask.text,
    // A plan or a permission is the person's to approve, handed or not; a question of their own thread is theirs too.
    note: !question
      ? t('codeProjects.ask.approveNote', { assistant })
      : handed
        ? null
        : t('codeProjects.ask.ownNote', { assistant }),
    options: handed && question ? ask.options.map((o) => o.label) : [],
    words: handed && question && ask.options.length === 0,
    openLabel,
    hand: handed ? null : t('codeProjects.work.hand', { assistant }),
    talk: handed ? t('codeProjects.ask.talk') : null,
    url: ask.url,
  };
}

/* Done today and the settle line ----------------------------------------------------------------------------------- */

/** “Landed 14:02”, “In Beta 13:30”. */
export function doneWhen(done: CodeProjectDone, timeZone: string, locale?: string | null): string {
  return mobileTranslator(locale).t(`codeProjects.done.${done.kind}`, {
    time: formatClock(done.at, timeZone),
  });
}

/** The first line of the settle line: what the assistant settled today. */
export function settleHead(today: number, assistant: string, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  return today > 0
    ? t('codeProjects.settle.today', { count: today, assistant })
    : t('codeProjects.settle.none', { assistant });
}

/** Why a quiet thread isn't settled by itself, in a sentence. */
export function quietReason(reason: CodeQuietReason, assistant: string, locale?: string | null): string {
  return mobileTranslator(locale).t(`codeProjects.quiet.${reason}`, { assistant });
}

/** Why a thread was settled, in a few words. */
export function settledWhy(why: CodeSettleWhy, assistant: string, locale?: string | null): string {
  return mobileTranslator(locale).t(`codeProjects.why.${why}`, { assistant });
}

/** One line of What the assistant did: when, what, and for a settled thread why. */
export interface CodeDidLine {
  key: string;
  at: string;
  text: string;
  why: string | null;
}

const INTENTS: readonly string[] = PROJECT_THREAD_INTENTS;
const knownIntent = (intent: string): intent is ProjectThreadIntent => INTENTS.includes(intent);

/**
 * What the assistant did today, the newest first: its own list where the Whombat sends one (threads settled, messages
 * sent, threads taken over and given back); from an older Whombat, every thread settled today.
 */
export function didLines(
  settle: Pick<CodeSettleLine, 'log' | 'did'>,
  assistant: string,
  locale?: string | null,
): CodeDidLine[] {
  const { t } = mobileTranslator(locale);
  const settled = (e: CodeSettled): CodeDidLine => ({
    key: `settled:${e.threadId}:${e.at}`,
    at: e.at,
    text: t('codeProjects.did.settled', { title: e.title }),
    why: settledWhy(e.why, assistant, locale),
  });
  if (!settle.did) return settle.log.map(settled);
  return settle.did.map((e): CodeDidLine => {
    const title = e.title;
    const line = (text: string): CodeDidLine => ({
      key: `${e.kind}:${e.threadId}:${e.at}`,
      at: e.at,
      text,
      why: null,
    });
    if (e.kind === 'settled')
      return { ...line(t('codeProjects.did.settled', { title })), why: settledWhy(e.why, assistant, locale) };
    if (e.kind === 'sent')
      return line(
        knownIntent(e.intent)
          ? t(`codeProjects.did.sent.${e.intent}`, { title })
          : t('codeProjects.did.sent.other', { title }),
      );
    if (e.kind === 'handed') return line(t(`codeProjects.did.handed.${e.how}`, { title }));
    return line(t('codeProjects.did.takenBack', { title }));
  });
}

/* The lists behind the tiles --------------------------------------------------------------------------------------- */

/** A change's kind as its chip says it, and where the kind came from; “Being read” while the assistant hasn't. */
export function changeKind(
  kind: CodeChangeKind | null,
  from: CodeKindSource | null,
  assistant: string,
  locale?: string | null,
): { word: string; from: string | null; strong: boolean } {
  const { t } = mobileTranslator(locale);
  return {
    word: t(kind ? `codeProjects.kind.${kind}` : 'codeProjects.kind.pending'),
    // A fix or something new stands out; other changes and those still being read stay quiet.
    strong: !!kind && kind !== 'other',
    from: from ? t(`codeProjects.kindFrom.${from}`, { assistant }) : null,
  };
}

/** When something on a list happened: the time today, the day and time this week. */
export function tileWhen(
  at: string,
  range: 'today' | 'week',
  timeZone: string,
  locale?: string | null,
): string {
  const clock = formatClock(at, timeZone);
  return range === 'today' ? clock : `${formatShortWeekday(at, timeZone, locale)} ${clock}`;
}

/** A row of the list behind a number. */
export interface CodeTileRow {
  key: string;
  title: string;
  /** When, and its pull request or version: “14:02 · Pull request #412”. */
  line: string;
  /** A change's kind as its chip says it, where that came from and whether it stands out; null for the other lists. */
  kind: { word: string; from: string | null; strong: boolean } | null;
  /** Where it opens (GitHub, T3 Code); null: nowhere. */
  url: string | null;
}

/** The list behind a number as rows: changes with their kind, issues solved, what reached Beta, threads settled. */
export function tileRows(
  r: CodeTileResponse,
  assistant: string,
  timeZone: string,
  locale?: string | null,
): CodeTileRow[] {
  const { t } = mobileTranslator(locale);
  const when = (at: string) => tileWhen(at, r.range, timeZone, locale);
  const changes = (r.changes ?? []).map((c) => ({
    key: `change:${c.sha}`,
    title: c.title,
    line: [when(c.at), c.pullRequest ? t('codeProjects.change.pr', { number: c.pullRequest.number }) : null]
      .filter(Boolean)
      .join(' · '),
    kind: changeKind(c.kind, c.kindFrom, assistant, locale),
    url: c.pullRequest?.url ?? c.url,
  }));
  const issues = (r.issues ?? []).map((i) => ({
    key: `issue:${i.repo}#${i.number}`,
    title: `#${i.number} ${i.title}`,
    line: t('codeProjects.issue.closed', { time: when(i.closedAt) }),
    kind: null,
    url: i.url,
  }));
  const beta = (r.beta ?? []).map((b) => ({
    key: `beta:${b.sha}`,
    title: b.title,
    line: [t('codeProjects.beta.line', { landed: when(b.landedAt), beta: when(b.betaAt) }), b.version]
      .filter(Boolean)
      .join(' · '),
    kind: null,
    url: b.url,
  }));
  const settled = (r.settled ?? []).map((s) => ({
    key: `settled:${s.threadId}:${s.at}`,
    title: s.title,
    line: `${when(s.at)} · ${settledWhy(s.why, assistant, locale)}`,
    kind: null,
    url: null,
  }));
  return [...changes, ...issues, ...beta, ...settled];
}

/* Settings, read-only ---------------------------------------------------------------------------------------------- */

export interface CodeSettingRow {
  key: string;
  label: string;
  /** “Opus 5.5 · high · 1 reviewer · must agree · fallback Sonnet 5.5”. */
  summary: string;
  /** The project's own choice, not Settings'. */
  own: boolean;
}

export interface CodeSettingsView {
  /** “Own for Whombat: Frontend, Bug fix and the council. Change these on the web.” */
  head: string;
  /** The part of `head` drawn bold (“Frontend, Bug fix and the council”); null when nothing is the project's own. */
  headBold: string | null;
  ownThreads: string;
  kinds: CodeSettingRow[];
  council: CodeSettingRow;
  /** Null for a project without a repository. */
  finish: CodeSettingRow | null;
}

/** “a, b and c”. */
export function listWords(items: readonly string[], locale?: string | null): string {
  if (items.length < 2) return items.join('');
  const { t } = mobileTranslator(locale);
  return t('codeProjects.and', { first: items.slice(0, -1).join(', '), last: items.at(-1) ?? '' });
}

/** A model as T3 Code called it when it was saved: its label, else its id. */
function modelName(m: Pick<SoftwareModel, 'model' | 'modelLabel'>): string {
  return m.modelLabel?.trim() || m.model;
}

/** One kind's setup in a line. */
export function kindSummary(k: SoftwareKindSetup, locale?: string | null): string {
  const { t } = mobileTranslator(locale);
  const builder = k.builder
    ? [modelName(k.builder), k.builder.effort].filter(Boolean).join(' · ')
    : t('codeProjects.settings.default');
  const parts = [builder];
  if (k.reviewers.length) parts.push(t('codeProjects.settings.reviewers', { count: k.reviewers.length }));
  if (k.reviewers.length && k.mustAgree) parts.push(t('codeProjects.settings.mustAgree'));
  if (k.fallback) parts.push(t('codeProjects.settings.fallback', { model: modelName(k.fallback) }));
  return parts.join(' · ');
}

/**
 * The council in a line: its members, rounds and stop score, or T3 Code's own council with who sits on it now
 * (`sits`) where the Whombat knows.
 */
export function councilSummary(
  c: SoftwareCouncil,
  locale?: string | null,
  sits: readonly Pick<CouncilSeatSetup, 'model' | 'modelLabel'>[] = [],
): string {
  const { t } = mobileTranslator(locale);
  const parts = [
    c.seats.length
      ? listWords(c.seats.map(modelName), locale)
      : sits.length
        ? t('codeProjects.settings.councilT3Sits', { who: listWords(sits.map(modelName), locale) })
        : t('codeProjects.settings.councilT3'),
  ];
  if (c.rounds) parts.push(t('codeProjects.settings.councilRounds', { count: c.rounds }));
  if (c.target) parts.push(t('codeProjects.settings.councilTarget', { score: c.target }));
  return parts.join(' · ');
}

const FINISH_KEYS = {
  pr: 'codeProjects.settings.finishPr',
  landed: 'codeProjects.settings.finishLanded',
  beta: 'codeProjects.settings.finishBeta',
} as const satisfies Record<SoftwareFinishLine, string>;

/**
 * A project's settings as the phone shows them: what is its own (and so what follows Settings), whether the assistant
 * looks after the person's own threads, each kind of work, the council and the usual finish line. Changed on the web.
 */
export function settingsView(
  s: CodeProjectSettingsResponse,
  assistant: string,
  locale?: string | null,
): CodeSettingsView {
  const { t } = mobileTranslator(locale);
  const o = s.overrides;
  const kinds = WORK_KINDS.map((kind: WorkKind) => {
    const own = o.kinds[kind];
    return {
      key: kind,
      label: t(`codeProjects.kindOfWork.${kind}`),
      summary: kindSummary(own ?? kindSetupOf(s.setup, kind), locale),
      own: !!own,
    };
  });
  const line = resolveFinishLine(s.setup, o, s.project.repo);
  // A finish line is about landing in a repository: a project without one has none, even one kept from before.
  const repo = s.project.repo !== null;
  const ownParts = [
    ...kinds.filter((k) => k.own).map((k) => k.label),
    ...(o.council ? [t('codeProjects.settings.theCouncil')] : []),
    ...(repo && o.finishLine ? [t('codeProjects.settings.theFinishLine')] : []),
  ];
  const own = ownParts.length ? listWords(ownParts, locale) : null;
  return {
    head: own
      ? t('codeProjects.settings.own', { project: s.project.name, parts: own })
      : t('codeProjects.settings.none'),
    headBold: own,
    ownThreads: t(
      s.ownThreads ? 'codeProjects.settings.ownThreadsOn' : 'codeProjects.settings.ownThreadsOff',
      {
        assistant,
      },
    ),
    kinds,
    council: {
      key: 'council',
      label: t('codeProjects.settings.council'),
      summary: councilSummary(resolveCouncil(s.setup, o), locale, s.council ?? []),
      own: !!o.council,
    },
    finish: repo
      ? {
          key: 'finish',
          label: t('codeProjects.settings.finish'),
          summary: line ? t(FINISH_KEYS[line]) : t('codeProjects.settings.finishNone'),
          own: !!o.finishLine,
        }
      : null,
  };
}

/* The project chat ------------------------------------------------------------------------------------------------- */

/** What a start of Start something, or a chip over the project chat's box, puts in the box. */
export type CodeStart = 'how' | 'idea' | 'job' | 'big';

export function startFill(start: CodeStart, locale?: string | null): string {
  return mobileTranslator(locale).t(`codeProjects.fill.${start}`);
}
