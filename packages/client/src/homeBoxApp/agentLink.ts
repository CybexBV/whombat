/**
 * Which of the person's own Whombats answers for a home, and what its assistant may do there
 * (docs/decisions/product-apps.md: either product works alone, and nothing grants one box standing access to the other).
 *
 * The choice belongs to one person in one home, on this device. It holds ids and names only: which Whombat (its device
 * id, its PeerId, the person's account there and the assistant's principal), never a key, token, sign-in, question or
 * reading. Home is still the only one that changes anything, and only after the person confirms it.
 *
 * The rights narrow what Home lets the person share and accept, they never widen it:
 * - `read`: questions may carry what Home reads (a device's readings, energy).
 * - `suggest`: the assistant may draft an automation or prefill connector setup for review in Home.
 * - `control`: the assistant may suggest a setting, which Home sets after the person confirms.
 * Each needs the one before it. Nothing set up keeps today's manual Ask; a damaged record reads as switched off.
 *
 * Pure: browser, React Native and Node safe.
 */
import type { HomeTopic } from '@whombat/core';
import { z } from 'zod';
import type { SyncStorage } from '../managed/registry';

export const HOME_AGENT_RIGHTS = ['read', 'suggest', 'control'] as const;
export type HomeAgentRight = (typeof HOME_AGENT_RIGHTS)[number];
export type HomeAgentRights = Readonly<Record<HomeAgentRight, boolean>>;

export const HOME_AGENT_NO_RIGHTS: HomeAgentRights = Object.freeze({
  read: false,
  suggest: false,
  control: false,
});
/** What a newly connected assistant may do: read and suggest. Setting things stays off until the person turns it on. */
export const HOME_AGENT_FIRST_RIGHTS: HomeAgentRights = Object.freeze({
  read: true,
  suggest: true,
  control: false,
});

/** Rights where each needs the one before it: a later one without an earlier one is off. */
export function homeAgentRights(rights: Partial<Record<HomeAgentRight, unknown>>): HomeAgentRights {
  const read = rights.read === true;
  const suggest = read && rights.suggest === true;
  const control = suggest && rights.control === true;
  return { read, suggest, control };
}

/** `rights` with one turned on (and those it needs) or off (and those that need it). */
export function withHomeAgentRight(
  rights: HomeAgentRights,
  right: HomeAgentRight,
  on: boolean,
): HomeAgentRights {
  const at = HOME_AGENT_RIGHTS.indexOf(right);
  const next: Record<HomeAgentRight, boolean> = { ...rights };
  HOME_AGENT_RIGHTS.forEach((r, i) => {
    if (on && i <= at) next[r] = true;
    if (!on && i >= at) next[r] = false;
  });
  return homeAgentRights(next);
}

/** A confirmed setting, automation saved switched off, or prefill for Home's own connector review. */
export type HomeAgentApply = 'control' | 'rule' | 'routine' | 'connectorSetup';

/**
 * The right a question about `topic` needs. A topic this build doesn't know needs the most, so a newer topic is never
 * let through by accident.
 */
export function homeTopicRight(topic: HomeTopic | (string & {})): HomeAgentRight {
  switch (topic) {
    case 'device':
    case 'energy':
    case 'connector':
      return 'read';
    case 'rule':
    case 'routine':
    case 'connectorSetup':
      return 'suggest';
    default:
      return 'control';
  }
}

export function homeAgentAllows(rights: HomeAgentRights, topic: HomeTopic | (string & {})): boolean {
  return homeAgentRights(rights)[homeTopicRight(topic)];
}

/** Whether Home may apply a suggestion of `kind` once the person confirms it; one this build doesn't know, never. */
export function homeAgentMayApply(rights: HomeAgentRights, kind: HomeAgentApply | (string & {})): boolean {
  const r = homeAgentRights(rights);
  if (kind === 'rule' || kind === 'routine' || kind === 'connectorSetup') return r.suggest;
  return kind === 'control' && r.control;
}

/** The Whombat a person picked, as it was when they picked it: a later session must still be this one. */
export interface HomeAgentPin {
  /** Its device id, as the person's account lists it. */
  device: string;
  /** Its PeerId, from its own session's welcome. */
  appliance: string;
  /** The person's account on it. */
  account: string;
  /** The assistant's principal in the person's private Chat there. */
  assistant: string;
  /** The Whombat's name, as the person knows it. */
  name: string;
  /** The assistant's name, as its Chat is called. */
  assistantName: string | null;
}

/**
 * The person's choice for one home:
 * - `unset`: nothing chosen yet, so Ask works as it always has: the person picks a Whombat for every question.
 * - `skipped`: “Skip for now”: the same as `unset`, without offering setup again.
 * - `off`: no assistant for this home: Ask isn't offered. `at` is null when a damaged record was read as off.
 * - `chosen`: this Whombat, with these rights.
 */
export type HomeAgentLink =
  | { kind: 'unset' }
  | { kind: 'skipped'; at: string }
  | { kind: 'off'; at: string | null }
  | { kind: 'chosen'; pin: HomeAgentPin; rights: HomeAgentRights; at: string };

/** The choice a person made, never `unset` (that is `forget`). */
export type HomeAgentLinkChoice = Exclude<HomeAgentLink, { kind: 'unset' }>;

/** Whose choice: a home (its PeerId) and the person in it (Home's person id). */
export interface HomeAgentLinkKey {
  home: string;
  person: string;
}

export interface HomeAgentLinkStore {
  get(key: HomeAgentLinkKey): HomeAgentLink;
  put(key: HomeAgentLinkKey, link: HomeAgentLinkChoice): void;
  /** Back to `unset`. */
  forget(key: HomeAgentLinkKey): void;
  /** Every person's choice for a home this device no longer keeps. */
  forgetHome(home: string): void;
  subscribe(listener: () => void): () => void;
}

const LINKS_KEY = 'whombat:home-agent-links';
/** A device keeps the choices of at most this many homes and people; the oldest go first. */
export const HOME_AGENT_LINKS_MAX = 64;

const Id = z.string().min(1).max(200);
const Name = z.string().min(1).max(200);
const When = z.iso.datetime({ offset: true });
const Rights = z.strictObject({ read: z.boolean(), suggest: z.boolean(), control: z.boolean() });
const Pin = z.strictObject({
  device: Id,
  appliance: Id,
  account: Id,
  assistant: Id,
  name: Name,
  assistantName: Name.nullable(),
});
const Choice = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('skipped'), at: When }),
  z.strictObject({ kind: z.literal('off'), at: When.nullable() }),
  z.strictObject({ kind: z.literal('chosen'), pin: Pin, rights: Rights, at: When }),
]);
const Row = z.strictObject({ home: Id, person: Id, link: z.unknown() });
const Saved = z.strictObject({ v: z.literal(1), rows: z.array(Row).max(HOME_AGENT_LINKS_MAX) });
type SavedRow = z.infer<typeof Row>;

const sameKey = (row: HomeAgentLinkKey, key: HomeAgentLinkKey) =>
  row.home === key.home && row.person === key.person;

/** A damaged record reads as switched off: the person said something here, and Home doesn't guess what. */
const DAMAGED: HomeAgentLink = Object.freeze({ kind: 'off', at: null });

function readChoice(raw: unknown): HomeAgentLink {
  const parsed = Choice.safeParse(raw);
  if (!parsed.success) return DAMAGED;
  const link = parsed.data;
  return link.kind === 'chosen' ? { ...link, rights: homeAgentRights(link.rights) } : link;
}

/**
 * The choices kept in `storage` (the page's local storage, the phone's file). Storage that can't be reached keeps
 * nothing, so every home reads `unset`: Ask then works as it always has, one reviewed question at a time. Storage
 * that reads but doesn't parse reads `off` for every home until the person chooses again, which writes it anew.
 * `watch` tells the store when another tab changed the storage.
 */
export function createHomeAgentLinkStore(
  storage: SyncStorage | (() => SyncStorage | null | undefined),
  watch?: (changed: () => void) => () => void,
): HomeAgentLinkStore {
  const reach = () => (typeof storage === 'function' ? storage() : storage);
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const l of [...listeners]) l();
  };
  watch?.(tell);
  type Read = { ok: true; rows: SavedRow[] } | { ok: false; damaged: boolean };
  const read = (): Read => {
    let raw: string | null | undefined;
    try {
      raw = reach()?.getItem(LINKS_KEY);
    } catch {
      return { ok: false, damaged: false };
    }
    if (raw === null || raw === undefined) return { ok: true, rows: [] };
    try {
      const parsed = Saved.safeParse(JSON.parse(raw));
      return parsed.success ? { ok: true, rows: parsed.data.rows } : { ok: false, damaged: true };
    } catch {
      return { ok: false, damaged: true };
    }
  };
  const write = (rows: SavedRow[]) => {
    try {
      const s = reach();
      if (!s) return;
      if (rows.length === 0) s.removeItem(LINKS_KEY);
      else s.setItem(LINKS_KEY, JSON.stringify({ v: 1, rows: rows.slice(-HOME_AGENT_LINKS_MAX) }));
    } catch {
      // Nothing kept: the next read says what is there.
    }
    tell();
  };
  // A damaged store starts again empty on the next write: the person's new choice is the only one kept.
  const rows = () => {
    const r = read();
    return r.ok ? r.rows : [];
  };
  return {
    get(key) {
      const r = read();
      if (!r.ok) return r.damaged ? DAMAGED : { kind: 'unset' };
      const row = r.rows.find((x) => sameKey(x, key));
      return row ? readChoice(row.link) : { kind: 'unset' };
    },
    put(key, link) {
      const checked = Choice.parse(link);
      write([
        ...rows().filter((x) => !sameKey(x, key)),
        { home: key.home, person: key.person, link: checked },
      ]);
    },
    forget(key) {
      const r = read();
      write(r.ok ? r.rows.filter((x) => !sameKey(x, key)) : []);
    },
    forgetHome(home) {
      const r = read();
      write(r.ok ? r.rows.filter((x) => x.home !== home) : []);
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** A store in memory: for tests, fixtures and a device that keeps nothing. */
export function memoryHomeAgentLinkStore(): HomeAgentLinkStore {
  const map = new Map<string, string>();
  return createHomeAgentLinkStore({
    getItem: (k) => map.get(k) ?? null,
    setItem: (k, v) => {
      map.set(k, v);
    },
    removeItem: (k) => {
      map.delete(k);
    },
  });
}

/**
 * Whether Home may go on with something for the Whombat `device` in this home, read from the store at that moment, so
 * a choice changed in another tab or a moment ago counts: a question about `topic`, or applying a confirmed suggestion
 * of `apply`. Nothing chosen (`unset`, `skipped`) keeps manual Ask as it always was; `off` allows nothing; a choice
 * allows only its own Whombat, within its rights.
 */
export function homeAgentPermits(
  store: Pick<HomeAgentLinkStore, 'get'>,
  key: HomeAgentLinkKey,
  device: string,
  need: { topic: HomeTopic | (string & {}) } | { apply: HomeAgentApply | (string & {}) } | { extra: true },
): boolean {
  const link = store.get(key);
  if (link.kind === 'unset' || link.kind === 'skipped') return true;
  if (link.kind === 'off' || link.pin.device !== device) return false;
  if ('topic' in need) return homeAgentAllows(link.rights, need.topic);
  if ('apply' in need) return homeAgentMayApply(link.rights, need.apply);
  return link.rights.read;
}
