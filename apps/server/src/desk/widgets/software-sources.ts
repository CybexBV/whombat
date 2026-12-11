/**
 * Shared model naming helpers, Whombat's own DB reads (council and active assistant work), and build-feed reading
 * with ETA estimation for the Software page (`software.ts`).
 */
import { createHash } from 'node:crypto';
import {
  DESK_FLOW_COUNCILS_MAX,
  DeskBuildFeed,
  type DeskBuildFeedShip,
  type DeskFlowCouncil,
  type DeskFlowCouncilLast,
  type DeskFlowJob,
  type DeskFlowMakerId,
  type DeskFlowSeat,
  type DeskFlowShip,
  type DeskFlowWho,
} from '@whombat/core';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { onConnectionLifecycle } from '../../connections/lifecycle';
import type { CatalogConnectionRow } from '../../connections/types';
import { automationRuns, automations, councilMembers, councils, runs } from '../../db/schema/index';
import type { Services } from '../../services';
import { getJson, withDeadline } from '../../things/kinds/read';

/** A build feed that stops answering keeps showing its last builds this long. */
const SHIP_KEEP_MS = 2 * 60_000;

export const MAKER_NAMES: Readonly<Record<DeskFlowMakerId, string>> = {
  claude: 'Claude',
  openai: 'ChatGPT',
  gemini: 'Gemini',
};

/* Who makes a model ---------------------------------------------------------------------------------------------------- */

/** The maker of a model by its id (`claude-opus-5-5`, `gpt-6.2-sol`, `gemini-4-neon`), else null. */
export function makerOfModel(model: string | null | undefined): DeskFlowMakerId | null {
  const m = (model ?? '').toLowerCase();
  if (!m) return null;
  if (/claude|opus|sonnet|haiku|fable/.test(m)) return 'claude';
  if (/^gpt|^o[0-9]|codex|chatgpt|openai/.test(m)) return 'openai';
  if (/gemini/.test(m)) return 'gemini';
  return null;
}

/** The maker of a coding program or a gateway's provider (`claudeAgent`, `codex`, `antigravity`), else null. */
export function makerOfProgram(program: string | null | undefined): DeskFlowMakerId | null {
  const p = (program ?? '').toLowerCase();
  if (!p) return null;
  if (/claude|anthropic/.test(p)) return 'claude';
  if (/codex|openai|chatgpt|gpt/.test(p)) return 'openai';
  if (/gemini|antigravity|vertex|google/.test(p)) return 'gemini';
  return null;
}

/** Who answers: the model's maker, else its program's, else another one. */
export function whoOf(model: string | null | undefined, program: string | null | undefined): DeskFlowWho {
  return makerOfModel(model) ?? makerOfProgram(program) ?? 'other';
}

/**
 * A model's id as people read it, without its maker where the mark says it: “Opus 5.5”, “GPT-6.2 Sol”, “Gemini 4 Neon”.
 * A label that is only the id again (T3 Code lists Codex's models without names of their own) reads as the id does.
 */
export function modelWords(model: string | null | undefined, rawLabel?: string | null): string | null {
  const id = (model ?? '').trim();
  const label = rawLabel?.trim() && rawLabel.trim() !== id ? rawLabel.trim() : null;
  const raw = label ?? id;
  if (!raw || raw === 'default') return null;
  if (label) return label.replace(/^Claude\s+/i, '').slice(0, 40);
  const words = raw
    .split(/[-_\s/]+/)
    .filter(Boolean)
    .map((w) => (/^gpt$/i.test(w) ? 'GPT' : w.charAt(0).toUpperCase() + w.slice(1)));
  // Version numbers written with dashes (claude-opus-5-5) read as 5.5; GPT's own (gpt-6.2) stay as they are.
  const out: string[] = [];
  for (const w of words) {
    const prev = out[out.length - 1];
    if (/^[0-9]+$/.test(w) && prev && /^[0-9]+$/.test(prev)) out[out.length - 1] = `${prev}.${w}`;
    else if (prev === 'GPT' && /^[0-9]/.test(w)) out[out.length - 1] = `GPT-${w}`;
    else out.push(w);
  }
  return out
    .filter((w, i) => !(i === 0 && /^claude$/i.test(w)))
    .join(' ')
    .slice(0, 40);
}

/** A seat's short name from its model's: “Opus” (Claude Opus 5.5), “Sol” (GPT-6.2 Sol), “Neon” (Gemini 4 Neon). */
export function seatName(label: string): string {
  const words = label.split(/\s+/).filter(Boolean);
  const named = words.find((w) => !/^(claude|chatgpt|openai|gemini|gpt(-[0-9.]+)?|[0-9][0-9.]*)$/i.test(w));
  return (named ?? label).slice(0, 24);
}

/**
 * Each seat's elder in its maker's colours, as the council card seats them (`@whombat/avatars` `councilElders`): Claude
 * the weaver (orange), ChatGPT the tinker (green), Gemini the scholar (blue). A second seat of one maker, or a maker
 * without colours, takes the first elder still free, the wanderer first.
 */
const ELDER_OF_MAKER: Readonly<Record<DeskFlowMakerId, DeskFlowSeat['elder']>> = {
  claude: 'weaver',
  openai: 'tinker',
  gemini: 'scholar',
};
const SPARE_ELDERS: readonly DeskFlowSeat['elder'][] = ['wanderer', 'scholar', 'tinker', 'weaver'];

export function seatElders(whos: readonly DeskFlowWho[]): DeskFlowSeat['elder'][] {
  const taken = new Set<DeskFlowSeat['elder']>();
  const own = whos.map((who) => {
    const elder = who === 'other' ? null : ELDER_OF_MAKER[who];
    if (!elder || taken.has(elder)) return null;
    taken.add(elder);
    return elder;
  });
  return own.map((elder) => {
    if (elder) return elder;
    const spare = SPARE_ELDERS.find((e) => !taken.has(e)) ?? 'wanderer';
    taken.add(spare);
    return spare;
  });
}

/** A short key of a thread's own that says nothing about it. */
export function flowKey(connectionId: string, threadId: string): string {
  return createHash('sha256').update(`${connectionId}\n${threadId}`).digest('base64url').slice(0, 12);
}

/* Whombat's own council & active assistant work ------------------------------------------------------------------------ */

export interface WhombatCouncil {
  council: DeskFlowCouncil;
  /** Its lead's and reviewers' threads in T3 Code, to know it there. */
  threads: Set<string>;
  /** Each seat's thread in T3 Code, in the seats' order, where it has one. */
  seatThreads?: (string | null)[];
  updatedAt: Date;
}

export interface WhombatCouncilsRead {
  active: WhombatCouncil[];
  last: DeskFlowCouncilLast | null;
  today: number;
}

function dayKey(now: Date, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    }).format(now);
  } catch {
    return now.toISOString().slice(0, 10);
  }
}

export async function readWhombatCouncil(
  services: Services,
  burrowId: string,
): Promise<WhombatCouncil | null> {
  const res = await readWhombatCouncils(services, burrowId, new Date(), 'UTC');
  return res.active[0] ?? null;
}

export async function readWhombatCouncils(
  services: Services,
  burrowId: string,
  now: Date,
  timeZone: string,
): Promise<WhombatCouncilsRead> {
  const rows = await services.db
    .select()
    .from(councils)
    .where(eq(councils.burrowId, burrowId))
    .orderBy(desc(councils.updatedAt))
    .limit(24);
  if (!rows.length) return { active: [], last: null, today: 0 };

  const activeRows = rows.filter((r) => r.state === 'active').slice(0, DESK_FLOW_COUNCILS_MAX);
  const finishedRows = rows.filter((r) => r.state !== 'active');
  const todayStr = dayKey(now, timeZone);
  const today = rows.filter(
    (r) => dayKey(r.endedAt ?? r.updatedAt ?? r.createdAt, timeZone) === todayStr,
  ).length;

  const needMemberIds = [...activeRows.map((r) => r.id), ...(finishedRows[0] ? [finishedRows[0].id] : [])];
  const allMembers = needMemberIds.length
    ? await services.db.select().from(councilMembers).where(inArray(councilMembers.councilId, needMemberIds))
    : [];
  const membersByCouncil = new Map<string, typeof allMembers>();
  for (const m of allMembers) {
    const list = membersByCouncil.get(m.councilId) ?? [];
    list.push(m);
    membersByCouncil.set(m.councilId, list);
  }

  const active: WhombatCouncil[] = [];
  for (const row of activeRows) {
    const members = membersByCouncil.get(row.id) ?? [];
    const reviewers = members.filter((m) => m.role === 'member');
    const latest = reviewers.reduce((m, r) => Math.max(m, r.round), 0);
    const round = reviewers.some((m) => m.round === row.round && m.stage === row.stage) ? row.round : latest;
    const sat = reviewers
      .filter((m) => m.round === round && (round !== row.round || m.stage === row.stage || latest === round))
      .sort((a, b) => a.position - b.position)
      .slice(0, 4);
    const elders = seatElders(sat.map((m) => whoOf(m.model, m.provider)));
    const seats = sat.map((m, i): DeskFlowSeat => {
      const who = whoOf(m.model, m.provider);
      const words = modelWords(m.model, m.label) ?? m.label;
      return {
        name: seatName(words),
        model: words.slice(0, 40),
        who,
        elder: elders[i] ?? 'wanderer',
        pose:
          m.state === 'working'
            ? m.threadId
              ? 'thinking'
              : 'waiting'
            : m.state === 'done'
              ? m.verdict === 'agree'
                ? 'agrees'
                : m.verdict === 'changes'
                  ? 'doubts'
                  : 'answered'
              : 'answered',
        ...(m.score !== null ? { score: Math.round(Math.min(10, Math.max(0, m.score))) } : {}),
        since: m.startedAt.toISOString(),
      };
    });
    if (!seats.length) continue;
    const earliest = sat.map((m) => m.startedAt.toISOString()).sort()[0];
    const wrapping = seats.every((s) => s.pose !== 'thinking' && s.pose !== 'waiting');
    active.push({
      council: {
        topic: row.title.slice(0, 120),
        ...(row.projectTitle ? { project: row.projectTitle.slice(0, 40) } : {}),
        ...(round > 0 ? { round: Math.min(99, round) } : {}),
        ...(row.roundsMax > 0 ? { rounds: Math.min(99, row.roundsMax) } : {}),
        since: earliest ?? row.updatedAt.toISOString(),
        ...(wrapping ? { wrapping: true } : {}),
        seats,
      },
      threads: new Set(members.flatMap((m) => (m.threadId ? [m.threadId] : []))),
      seatThreads: sat.map((m) => m.threadId ?? null),
      updatedAt: row.updatedAt,
    });
  }

  let last: DeskFlowCouncilLast | null = null;
  const recent = finishedRows[0];
  if (recent) {
    const members = (membersByCouncil.get(recent.id) ?? []).filter((m) => m.role === 'member');
    const latestRound = members.reduce((m, r) => Math.max(m, r.round), 0);
    const finalSeats = members
      .filter((m) => m.round === latestRound)
      .sort((a, b) => a.position - b.position)
      .slice(0, 4);
    const scores = finalSeats
      .filter((m) => m.score !== null)
      .map((m) => ({
        who: whoOf(m.model, m.provider),
        score: Math.round(Math.min(10, Math.max(0, m.score as number))),
      }));
    const hasDoubts = finalSeats.some((m) => m.verdict === 'changes');
    const hasAgrees = finalSeats.some((m) => m.verdict === 'agree');
    const agreed = hasDoubts ? false : hasAgrees ? true : undefined;
    last = {
      topic: recent.title.slice(0, 120),
      ...(recent.projectTitle ? { project: recent.projectTitle.slice(0, 40) } : {}),
      at: (recent.endedAt ?? recent.updatedAt).toISOString(),
      ...(agreed !== undefined ? { agreed } : {}),
      ...(scores.length > 0 ? { scores } : {}),
    };
  }

  return { active, last, today };
}

/** What Whombat's own assistant is actively running in this burrow: a live run or a running automation. */
export async function readWhombatWork(services: Services, burrowId: string): Promise<string | null> {
  const [liveRun] = await services.db
    .select({ title: runs.title, activity: runs.activity })
    .from(runs)
    .where(and(eq(runs.burrowId, burrowId), eq(runs.status, 'live')))
    .orderBy(desc(runs.updatedAt))
    .limit(1);
  if (liveRun) return (liveRun.activity || liveRun.title).slice(0, 120) || null;
  const [liveAuto] = await services.db
    .select({ name: automations.name })
    .from(automationRuns)
    .innerJoin(automations, eq(automationRuns.automationId, automations.id))
    .where(and(eq(automationRuns.burrowId, burrowId), eq(automationRuns.status, 'running')))
    .orderBy(desc(automationRuns.startedAt))
    .limit(1);
  return liveAuto?.name ? liveAuto.name.slice(0, 120) : null;
}

/* The builds, from a build feed, with estimated ETAs ------------------------------------------------------------------- */

/** Estimates seconds left for a running job from its start time and progress when the build feed sends no ETA. */
export function estimateJobEta(job: DeskFlowJob, now: Date): DeskFlowJob {
  if (job.etaS !== undefined || job.state !== 'running') return job;
  if (job.progress === undefined || job.progress < 5 || job.progress >= 100 || !job.at) return job;
  const elapsedS = (now.getTime() - Date.parse(job.at)) / 1000;
  if (!Number.isFinite(elapsedS) || elapsedS < 10) return job;
  const etaS = Math.min(86_400, Math.max(5, Math.round((elapsedS * (100 - job.progress)) / job.progress)));
  return { ...job, etaS };
}

/** Fills estimated remaining seconds across a build feed's running jobs. */
export function withShipEtas<S extends DeskFlowShip>(ship: S, now: Date): S {
  const j = (job: DeskFlowJob) => estimateJobEta(job, now);
  return {
    ...ship,
    tests: ship.tests.map(j),
    land: { ...(ship.land.now ? { now: j(ship.land.now) } : {}), queue: ship.land.queue },
    ci: ship.ci.map(j),
    release: {
      ...ship.release,
      ...(ship.release.candidate ? { candidate: j(ship.release.candidate) } : {}),
    },
    apps: ship.apps.map((a) => ({ ...a, job: j(a.job) })),
  };
}

const shipsByServices = new WeakMap<Services, Map<string, { ship: DeskBuildFeedShip; at: number }>>();

function shipsOf(services: Services): Map<string, { ship: DeskBuildFeedShip; at: number }> {
  let map = shipsByServices.get(services);
  if (!map) {
    const created = new Map<string, { ship: DeskBuildFeedShip; at: number }>();
    shipsByServices.set(services, created);
    onConnectionLifecycle(services, (event) => {
      if (event.type === 'removed' || event.type === 'credential') created.delete(event.connectionId);
    });
    map = created;
  }
  return map;
}

export async function readBuilds(
  services: Services,
  row: CatalogConnectionRow,
  deadlineMs: number,
): Promise<DeskBuildFeedShip> {
  const body = await withDeadline(
    getJson(services, row, row.label || 'The build feed', '/'),
    deadlineMs,
    'The build feed didn’t answer in time.',
  );
  const feed = DeskBuildFeed.safeParse(body);
  if (!feed.success) throw new Error('The build feed answered with something Whombat can’t read.');
  shipsOf(services).set(row.id, { ship: feed.data.ship, at: services.clock().getTime() });
  return feed.data.ship;
}

/** The last read of a build feed if it is still recent enough to stand in when a read fails. */
export function keptShip(services: Services, connectionId: string, now: Date): DeskBuildFeedShip | null {
  const kept = shipsByServices.get(services)?.get(connectionId);
  return kept && now.getTime() - kept.at <= SHIP_KEEP_MS ? kept.ship : null;
}
