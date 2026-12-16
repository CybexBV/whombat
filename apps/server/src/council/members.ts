/**
 * Who sits on a council (docs/decisions/council.md CNL-04, CNL-50…CNL-53), from T3 Code's `orchestrator_capabilities`.
 * Pure: T3 Code's answer and the person's choice in, the seats out.
 *
 * - T3 Code's own council (`t3CouncilSeats`), which every council sits unless the person names members for it: who sits
 *   is its council skill's, which T3 Code doesn't tell; the seats are the ones its last council sat, else Whombat's guess
 *   (`automaticSeats`), and they follow the reviewers the lead starts.
 * - Whombat's guess (`automaticSeats`): one per provider T3 Code can run now (switched on, signed in, with models),
 *   at most three, the companies T3 Code's council skill sits first, then the others in T3 Code's order; each
 *   provider's best model — the skill's choice where it has it, else the first it lists — at `xhigh` where it offers
 *   it, else `high`, else its default.
 * - The members the person named for one council (`pickSeats`): their words for providers, models and efforts.
 *
 * A council needs two different providers; one provider may sit twice with different models (allowed, not preferred).
 */
import {
  COUNCIL_MEMBERS_MAX,
  COUNCIL_PROVIDERS_MIN,
  type CouncilMark,
  type CouncilSeatSetup,
  type DelegationAi,
} from '@whombat/core';
import type { CouncilSeat } from '../db/schema/councils';
import { effortOption, isEffortOption, modelLabel, type T3Model, type T3Provider } from '../t3code/providers';

/** How many seats Whombat's default guess has before a T3 Code council has run. */
export const COUNCIL_SEATS_DEFAULT = 2;

/**
 * Each company's best models, best first: where a provider has one of these, it sits the first it has; any other
 * provider sits the first model T3 Code lists.
 */
const PREFERRED_MODELS: Record<string, readonly string[]> = {
  codex: ['gpt-6.2-sol', 'gpt-6.1-sol', 'gpt-6-astra'],
  claudeAgent: ['claude-opus-5-5', 'claude-fable-5-2'],
  antigravity: ['gemini-4-neon'],
  muse: ['muse-wonder-full-1.0'],
};

/** The companies T3 Code's own council skill sits by default, in its order. */
const SKILL_COMPANIES: readonly string[] = ['claudeAgent', 'antigravity'];

/**
 * The name a council started as T3 Code's own carries (`councils.setup_name`): its seats follow the reviewers its lead
 * starts, and the next one starts on the seats it sat.
 */
export const T3_COUNCIL = 'T3 Code';

/** The AI a task runs with, as the card shows it, from a task's (or a delegation's) provider, model and options. */
export function delegationAiOf(row: {
  provider: string | null;
  model: string | null;
  modelLabel: string | null;
  options: { id: string; value: string | boolean }[] | null;
}): DelegationAi | null {
  if (!row.provider || !row.model) return null;
  const options = row.options ?? [];
  const effort = options.find((o) => isEffortOption(o.id))?.value;
  const tier = options.find((o) => /servicetier/i.test(o.id));
  const flag = options.find((o) => /fast/i.test(o.id) && typeof o.value === 'boolean');
  return {
    provider: row.provider.slice(0, 40),
    model: row.model.slice(0, 80),
    label: (row.modelLabel ?? modelLabel({ id: row.model, label: null })).slice(0, 60),
    effort: typeof effort === 'string' ? effort.slice(0, 20) : null,
    fast: tier ? tier.value === 'priority' : flag ? flag.value === true : null,
  };
}

/** The most thinking Whombat asks for unless told: `xhigh`, else `high`, else the model's own. */
function strongest(values: readonly string[]): string | null {
  for (const want of ['xhigh', 'high']) if (values.includes(want)) return want;
  return null;
}

/** The mark a provider shows with (CNL-44): Claude's, OpenAI's for Codex, else none (its first letter). */
export function markOf(instanceId: string, driver?: string | null): CouncilMark | null {
  const id = `${instanceId} ${driver ?? ''}`.toLowerCase();
  if (/claude/.test(id)) return 'claude';
  if (/codex|openai|gpt/.test(id)) return 'openai';
  return null;
}

/** A person's word for a provider (“ChatGPT”, “claude”, “Muse”) against T3 Code's instance ids and names. */
function matches(p: T3Provider, word: string): boolean {
  const w = word.trim().toLowerCase();
  const names = [p.instanceId, p.name].map((n) => n.toLowerCase());
  if (names.some((n) => n === w || n.startsWith(w) || w.startsWith(n))) return true;
  if (/chatgpt|openai|gpt/.test(w)) return /codex/.test(names.join(' '));
  return false;
}

/** A provider's best model: T3 Code's own council's choice where it has it, else the first it lists. */
function bestModel(p: T3Provider): T3Model | undefined {
  for (const id of PREFERRED_MODELS[p.instanceId] ?? []) {
    const model = p.models.find((m) => m.id === id);
    if (model) return model;
  }
  return p.models[0];
}

/**
 * A seat for a provider's model. `effort` undefined: the most thinking (`strongest`); null: the model's own default; a
 * value the model takes: that one, else the most thinking (`changed`).
 */
function seatAt(
  p: T3Provider,
  model: T3Model,
  effort?: string | null,
): { seat: CouncilSeat; changed: boolean } {
  const option = effortOption(model);
  let value: string | null = null;
  let changed = false;
  if (option) {
    if (effort === undefined) value = strongest(option.values);
    else if (effort !== null) {
      value = option.values.includes(effort) ? effort : strongest(option.values);
      changed = !option.values.includes(effort);
    }
  } else changed = !!effort;
  return {
    seat: {
      provider: p.instanceId,
      providerName: p.name,
      model: model.id,
      label: modelLabel(model),
      options: option && value ? [{ id: option.id, value }] : [],
    },
    changed,
  };
}

/**
 * The AI a person named for one task handed to T3 Code (delegate.md): their word for a provider, and a model when they
 * said one (else the provider's best), at the model's own effort. Null when T3 Code can't run it now.
 */
export function oneSeat(
  providers: readonly T3Provider[],
  provider: string,
  model?: string | undefined,
): { provider: string; model: string; label: string } | null {
  const p = providers.find((x) => matches(x, provider));
  if (!p) return null;
  const want = model?.trim().toLowerCase();
  const m = want
    ? p.models.find((x) => x.id.toLowerCase() === want || x.label?.toLowerCase() === want)
    : bestModel(p);
  return m ? { provider: p.instanceId, model: m.id, label: modelLabel(m) } : null;
}

/**
 * The lead's seat: the chat's own AI (its company, model and effort, as the person picked it for the thread or the
 * assistant's own) as T3 Code runs it. A model T3 Code lists under another name (`opus`, `claude-fable-5-2[1m]`) is
 * matched by its name; one it doesn't have gives way to the company's best. Null when T3 Code can't run that company.
 */
export function chatSeat(
  providers: readonly T3Provider[],
  runtime: { provider: string; model?: string | undefined; effort?: string | undefined },
): CouncilSeat | null {
  const p = providers.find((x) => matches(x, runtime.provider));
  if (!p) return null;
  const want = runtime.model
    ?.replace(/\[.*\]$/, '')
    .trim()
    .toLowerCase();
  const model =
    (want &&
      (p.models.find((m) => m.id.toLowerCase() === want || m.label?.toLowerCase() === want) ??
        p.models.find((m) => m.id.toLowerCase().includes(want)))) ||
    bestModel(p);
  if (!model) return null;
  const takes = effortOption(model)?.values.includes(runtime.effort ?? '');
  return seatAt(p, model, takes ? runtime.effort : undefined).seat;
}

/** A seat's provider, model and effort as Settings keeps them. */
export function seatSetupOf(seat: CouncilSeat): CouncilSeatSetup {
  const effort = seat.options.find((o) => isEffortOption(o.id))?.value;
  return { provider: seat.provider, model: seat.model, effort: typeof effort === 'string' ? effort : null };
}

export type SeatPick =
  | { ok: true; seats: CouncilSeat[]; notes: string[] }
  | { ok: false; reason: 'not_enough_providers'; message: string };

/** The end of every pick: two different providers at least, else why not. */
function enough(
  providers: readonly T3Provider[],
  seats: CouncilSeat[],
  notes: string[],
  missing: string[],
): SeatPick {
  if (seats.length >= 2 && new Set(seats.map((s) => s.provider)).size >= COUNCIL_PROVIDERS_MIN)
    // Who was asked for and can't sit is said too.
    return {
      ok: true,
      seats,
      notes: [...missing.map((m) => `T3 Code can’t run ${m} now, so the council goes without it.`), ...notes],
    };
  const can = providers.map((p) => p.name);
  const message = missing.length
    ? `T3 Code can’t run ${missing.join(' or ')} now. It can run ${can.length ? can.join(', ') : 'nothing'}; a council needs two different ones.`
    : can.length >= 2
      ? 'A council needs AIs from two different companies.'
      : can.length
        ? `A council needs two different AI providers, and T3 Code can only run ${can.join(', ')} now. Sign in to another one in T3 Code first.`
        : 'T3 Code can’t run any AI provider now. Sign in to two of them in T3 Code first.';
  return { ok: false, reason: 'not_enough_providers', message };
}

const sameSeat = (a: CouncilSeat, b: CouncilSeat) => a.provider === b.provider && a.model === b.model;

/**
 * Whombat's own seats: one per provider T3 Code can run, at most `COUNCIL_SEATS_DEFAULT`, the skill's companies first.
 */
export function automaticSeats(providers: readonly T3Provider[]): SeatPick {
  const seats: CouncilSeat[] = [];
  const rank = (p: T3Provider) => {
    const i = SKILL_COMPANIES.indexOf(p.instanceId);
    return i < 0 ? SKILL_COMPANIES.length : i;
  };
  // A stable sort keeps T3 Code's own order among the other companies.
  for (const p of [...providers].sort((a, b) => rank(a) - rank(b))) {
    if (seats.length >= COUNCIL_SEATS_DEFAULT) break;
    const model = bestModel(p);
    if (model) seats.push(seatAt(p, model).seat);
  }
  return enough(providers, seats, [], []);
}

/**
 * The members the person named for this council: their words for each provider (“ChatGPT”, “claude”), a model and an
 * effort when they said one. A provider named again sits its next model.
 */
export function pickSeats(
  providers: readonly T3Provider[],
  asked: readonly { provider: string; model?: string | undefined; effort?: string | undefined }[],
): SeatPick {
  const seats: CouncilSeat[] = [];
  const notes: string[] = [];
  const missing: string[] = [];
  for (const a of asked.slice(0, COUNCIL_MEMBERS_MAX)) {
    const p = providers.find((x) => matches(x, a.provider));
    const want = a.model?.trim().toLowerCase();
    const model = !p
      ? undefined
      : want
        ? p.models.find((m) => m.id.toLowerCase() === want || m.label?.toLowerCase() === want)
        : // Named again without a model: its next model, not the same one twice.
          [bestModel(p), ...p.models].find(
            (m) => m && !seats.some((x) => x.provider === p.instanceId && x.model === m.id),
          );
    if (!p || !model) {
      missing.push(a.model ? `${a.provider} (${a.model})` : a.provider);
      continue;
    }
    const { seat, changed } = seatAt(p, model, a.effort);
    if (changed) notes.push(`${seat.label} can’t think at “${a.effort}”, so it thinks as hard as it can.`);
    if (!seats.some((x) => sameSeat(x, seat))) seats.push(seat);
  }
  return enough(providers, seats, notes, missing);
}

/** A reviewer T3 Code's last council sat: its company, model and options, in its seat's order. */
export interface SatSeat {
  provider: string;
  model: string;
  options: readonly { id: string; value: string | boolean }[];
}

/**
 * T3 Code's own council as Whombat expects it: the seats its last council sat, each as T3 Code runs it now (a model it
 * no longer has, or a company it can't run, is left out), else Whombat's default guess when they aren't two companies.
 * Its lead sits its council skill's members either way, and the seats follow them.
 */
export function t3CouncilSeats(providers: readonly T3Provider[], sat: readonly SatSeat[]): SeatPick {
  const seats: CouncilSeat[] = [];
  for (const s of sat.slice(0, COUNCIL_MEMBERS_MAX)) {
    const p = providers.find((x) => x.instanceId === s.provider);
    const model = p?.models.find((m) => m.id === s.model);
    if (!p || !model) continue;
    const effort = s.options.find((o) => isEffortOption(o.id))?.value;
    const { seat } = seatAt(p, model, typeof effort === 'string' ? effort : undefined);
    if (!seats.some((x) => sameSeat(x, seat))) seats.push(seat);
  }
  if (seats.length >= 2 && new Set(seats.map((s) => s.provider)).size >= COUNCIL_PROVIDERS_MIN)
    return { ok: true, seats, notes: [] };
  return automaticSeats(providers);
}
