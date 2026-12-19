/**
 * The person's assistant choice where the Home box keeps it (Home API 2.47, `assistant.choice`), so it follows them from
 * the website to their phone and back, the phone's hand-off to the website included. An owner's or admin's choice is
 * the Home box's from 2.47; a member's, or anyone's on an older Home box, stays this device's own (`agentLink.ts`), as
 * before (`assistantChoiceWhere`).
 *
 * - **One answer.** Every app reads the same choice and writes it at the revision it read: a choice changed on another
 *   device meanwhile is never written over (the write is `stale` and the screen shows what is there now).
 * - **Nothing falls back.** While the Home box's word can't be had (no session yet, another person's session, no
 *   answer), the choice is not known and allows nothing; it never reads as this device's own, or as nothing chosen,
 *   which would let Ask go anywhere. A write that wasn't answered changes nothing here; the choice is read again.
 * - **Checked when used.** `homeAgentCheck` reads the choice again right before Home shares something with the
 *   assistant, shows its suggestion for review, and applies one the person confirmed: a choice switched off, switched
 *   to another Whombat or assistant, or narrowed on another device counts at once.
 *
 * Ids and names only travel, as on the device: never a key, token, sign-in, question or reading, and nobody else's.
 */
import type { HomeTopic } from '@whombat/core';
import {
  type AssistantChoice,
  type AssistantChoiceInput,
  AssistantChoiceOutput,
  AssistantChoiceSet,
  type AssistantChoiceSetInput,
  assistantChoiceAnswers,
  assistantChoiceSettled,
  assistantChoiceWhere,
  type HomeError,
} from '@whombat/home-api/v2';
import type { HomeAppSession, HomeLiveEvent } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import {
  type HomeAgentApply,
  type HomeAgentLink,
  type HomeAgentLinkKey,
  type HomeAgentLinkStore,
  type HomeAgentPin,
  homeAgentAllows,
  homeAgentMayApply,
  homeAgentRights,
} from './agentLink';
import type { HomeConnectionState } from './connection';

const CALL = 'assistant.choice' as const;
const NAME_MAX = 80;

/* Between the device's words and the Home box's ---------------------------------------------------------------------- */

/** The choice the Home box holds, in the words the device's own store and the screens use. */
export function homeAgentLinkOfChoice(choice: AssistantChoice): HomeAgentLink {
  switch (choice.kind) {
    case 'unset':
      return { kind: 'unset' };
    case 'skipped':
      return { kind: 'skipped', at: choice.at };
    case 'off':
      return { kind: 'off', at: choice.at };
    case 'chosen':
      return {
        kind: 'chosen',
        pin: { ...choice.pin },
        rights: homeAgentRights(choice.rights),
        at: choice.at,
      };
  }
}

/** A name the Home box keeps: one line, trimmed, at most 80 characters; null when nothing is left. */
function fitName(name: string | null): string | null {
  if (name === null) return null;
  const line = name
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  const cut = Array.from(line).slice(0, NAME_MAX).join('').trim();
  return cut.length > 0 && cut.length <= NAME_MAX ? cut : null;
}

/**
 * What the device sends for a choice: its kind, and for a Whombat its pin (names fitted to what the Home box keeps) and
 * rights. Null when the pin isn't one Home API 2.47 takes (ids a Whombat's own session never gives), so nothing is
 * sent.
 */
export function homeAgentChoiceOfLink(link: HomeAgentLink): AssistantChoiceSet | null {
  let value: unknown;
  switch (link.kind) {
    case 'unset':
    case 'skipped':
    case 'off':
      value = { kind: link.kind };
      break;
    case 'chosen': {
      const name = fitName(link.pin.name) ?? link.pin.appliance.slice(-8);
      value = {
        kind: 'chosen',
        pin: {
          device: link.pin.device,
          appliance: link.pin.appliance,
          account: link.pin.account,
          assistant: link.pin.assistant,
          name,
          assistantName: fitName(link.pin.assistantName),
        },
        rights: homeAgentRights(link.rights),
      };
      break;
    }
  }
  const parsed = AssistantChoiceSet.safeParse(value);
  return parsed.success ? parsed.data : null;
}

/** The same Whombat, account and assistant: what a choice's rights belong to. */
export function sameHomeAgent(
  a: Pick<HomeAgentPin, 'appliance' | 'account' | 'assistant'>,
  b: Pick<HomeAgentPin, 'appliance' | 'account' | 'assistant'>,
): boolean {
  return a.appliance === b.appliance && a.account === b.account && a.assistant === b.assistant;
}

/* Which store decides --------------------------------------------------------------------------------------------- */

/** What the person's choice needs of the app's connection to the Home box (`HomeConnection` has it). */
export interface HomeAgentChoiceConnection {
  readonly box: string;
  state(): HomeConnectionState;
  subscribe(listener: () => void): () => void;
  session(): HomeAppSession | null;
  onLive(listener: (event: HomeLiveEvent) => void): () => void;
}

/**
 * Where `person`'s choice is kept, as the open session says: the Home box (`home`) or this device (`device`). Null
 * while no session is open, or the one open is somebody else's: not known.
 */
export function homeAgentChoiceWhere(state: HomeConnectionState, person: string): 'home' | 'device' | null {
  if (state.phase !== 'open' || state.you.person !== person) return null;
  return assistantChoiceWhere(state.api.minor, state.you.role);
}

/* The Home box's word --------------------------------------------------------------------------------------------- */

/** The choice as the Home box answered it: `revision` null when nothing was ever written for the person. */
export interface HomeAgentChoiceRecord {
  link: HomeAgentLink;
  revision: string | null;
}

/**
 * What is known of `person`'s choice for this home:
 * - `unknown`: no session to ask yet, or the one open is somebody else's. Allows nothing.
 * - `device`: this Home box doesn't keep it (older, or the person is a member): the device's own store decides.
 * - `home`: the Home box keeps it. `record` is its last answer, null until the first comes; `fresh` while it came in
 *   the session open now; `failed` when the last read had no usable answer.
 */
export type HomeAgentChoiceView =
  | { where: 'unknown' }
  | { where: 'device' }
  | { where: 'home'; record: HomeAgentChoiceRecord | null; fresh: boolean; failed: boolean };

/** A read from the Home box now: its record, or why there is none. */
export type HomeAgentChoiceRead =
  | { ok: true; record: HomeAgentChoiceRecord }
  | { ok: false; why: 'device' | 'unknown' | 'offline' | 'refused' };

/**
 * What a write did:
 * - `saved`: the Home box holds it now (`record`), written now or by an earlier try whose answer was lost.
 * - `stale`: written over nothing: the choice changed elsewhere since `seen`, and `record` is what it is now.
 * - `device`: the Home box doesn't keep this person's choice now: nothing was written anywhere.
 * - `offline`: no session, or no usable answer: unknown whether it was written, and it is read again.
 * - `refused`: the Home box refused it: nothing changed.
 * - `unfit`: the choice can't be sent as Home API 2.47 says (a pin with ids no Whombat gives): nothing was sent.
 */
export type HomeAgentChoiceWrite =
  | { kind: 'saved' | 'stale'; record: HomeAgentChoiceRecord }
  | { kind: 'device' | 'offline' | 'unfit' }
  | { kind: 'refused'; error: HomeError };

/** The choices of the people of one Home box, as the person's session with it answers them. */
export interface HomeAgentChoices {
  readonly box: string;
  view(person: string): HomeAgentChoiceView;
  /**
   * Reads `person`'s choice from the Home box now, never from what was read before (for the checks at the moment Home
   * goes on). The answer becomes the view's record.
   */
  read(person: string): Promise<HomeAgentChoiceRead>;
  /** Reads it again unless a read is already on its way (for the screens). */
  refresh(person: string): void;
  /** Writes `link` as `person`'s choice if the Home box still holds `seen`, the revision the person saw. */
  write(person: string, link: HomeAgentLink, seen: string | null): Promise<HomeAgentChoiceWrite>;
  subscribe(listener: () => void): () => void;
  /** Stops listening to the connection. */
  close(): void;
}

interface Entry {
  record: HomeAgentChoiceRecord | null;
  /** The session the record came in, so a new session reads it again. */
  session: HomeAppSession | null;
  failed: boolean;
  /** The newest read or write whose answer is kept: an older one answered later is dropped. */
  applied: number;
}

type Asked =
  | { ok: true; session: HomeAppSession; output: AssistantChoiceOutput }
  | { ok: false; why: 'device' | 'unknown' | 'offline' | 'refused'; error?: HomeError };

/** Errors after which it is unknown whether the Home box got the call. */
function lost(error: unknown): boolean {
  if (!(error instanceof HomeBoxV2Error)) return true;
  return error.code === 'unreachable' || error.code === 'tunnel' || error.code === 'busy';
}

/**
 * The person's choices kept by the Home box `connection` reaches. It reads the choice of whoever the open session is
 * when it opens and again when the Home box says `you` changed or a session begins anew; nothing is read before an
 * owner's or admin's session at 2.47 or newer is open.
 */
export function createHomeAgentChoices(connection: HomeAgentChoiceConnection): HomeAgentChoices {
  const entries = new Map<string, Entry>();
  /** Where each person's choice was kept when a session last said, for while none is open. */
  const lastWhere = new Map<string, 'home' | 'device'>();
  const reading = new Map<string, Promise<HomeAgentChoiceRead>>();
  const listeners = new Set<() => void>();
  let counter = 0;
  let closed = false;
  const tell = () => {
    for (const l of [...listeners]) l();
  };

  const entryOf = (person: string): Entry => {
    let e = entries.get(person);
    if (!e) {
      e = { record: null, session: null, failed: false, applied: 0 };
      entries.set(person, e);
    }
    return e;
  };

  /** The session open now for `person`, with where their choice is kept; null when none is theirs. */
  const openFor = (person: string): { where: 'home' | 'device'; session: HomeAppSession } | null => {
    const where = homeAgentChoiceWhere(connection.state(), person);
    const session = connection.session();
    const s = session?.state();
    if (!where || !session || s?.state !== 'open' || s.you.person !== person) return null;
    lastWhere.set(person, where);
    return { where, session };
  };

  const ask = async (person: string, input: AssistantChoiceInput): Promise<Asked> => {
    const open = openFor(person);
    if (!open) {
      const state = connection.state();
      return { ok: false, why: state.phase === 'open' ? 'unknown' : 'offline' };
    }
    if (open.where === 'device') return { ok: false, why: 'device' };
    let raw: unknown;
    try {
      raw = await open.session.call(CALL, input);
    } catch (error) {
      if (lost(error)) return { ok: false, why: 'offline' };
      const e = (error as HomeBoxV2Error).error;
      // A Home box that turned out not to keep it (a role or version changed under the session) decides nothing here.
      return { ok: false, why: 'refused', error: e };
    }
    const parsed = AssistantChoiceOutput.safeParse(raw);
    if (!parsed.success || !assistantChoiceAnswers(input, parsed.data)) return { ok: false, why: 'offline' };
    // Only an answer from the session that is still the person's counts.
    const still = openFor(person);
    if (still?.session !== open.session || still.where !== 'home') return { ok: false, why: 'offline' };
    return { ok: true, session: open.session, output: parsed.data };
  };

  const keep = (person: string, seq: number, session: HomeAppSession, record: HomeAgentChoiceRecord) => {
    const e = entryOf(person);
    if (seq < e.applied) return;
    e.applied = seq;
    e.record = record;
    e.session = session;
    e.failed = false;
    tell();
  };
  const fail = (person: string, seq: number) => {
    const e = entryOf(person);
    if (seq < e.applied) return;
    e.applied = seq;
    e.failed = true;
    tell();
  };

  const read = async (person: string): Promise<HomeAgentChoiceRead> => {
    const seq = ++counter;
    const asked = await ask(person, { action: 'read' });
    if (!asked.ok) {
      if (asked.why === 'offline' || asked.why === 'refused') fail(person, seq);
      return { ok: false, why: asked.why };
    }
    const record = { link: homeAgentLinkOfChoice(asked.output.choice), revision: asked.output.revision };
    keep(person, seq, asked.session, record);
    return { ok: true, record };
  };

  const refresh = (person: string) => {
    if (closed || reading.has(person)) return;
    const p = read(person).finally(() => {
      if (reading.get(person) === p) reading.delete(person);
    });
    reading.set(person, p);
  };

  /** The person whose session is open, read when theirs is new to it. */
  const onConnection = () => {
    const state = connection.state();
    if (state.phase === 'open') {
      const person = state.you.person;
      const open = openFor(person);
      if (open?.where === 'home' && entries.get(person)?.session !== open.session) refresh(person);
    }
    tell();
  };
  const stopState = connection.subscribe(onConnection);
  const stopLive = connection.onLive((event) => {
    const state = connection.state();
    if (state.phase !== 'open') return;
    if (
      event.type === 'read_again' ||
      (event.message.kind === 'changed' && event.message.what.includes('you'))
    )
      refresh(state.you.person);
  });
  onConnection();

  return {
    box: connection.box,
    view(person) {
      const open = openFor(person);
      const state = connection.state();
      const where = open?.where ?? (state.phase === 'open' ? null : (lastWhere.get(person) ?? null));
      if (where === null) return { where: 'unknown' };
      if (where === 'device') return { where: 'device' };
      const e = entries.get(person);
      return {
        where: 'home',
        record: e?.record ?? null,
        fresh: !!e?.record && !!open && e.session === open.session,
        failed: e?.failed ?? false,
      };
    },
    read,
    refresh,
    async write(person, link, seen) {
      const choice = homeAgentChoiceOfLink(link);
      if (!choice) return { kind: 'unfit' };
      const input: AssistantChoiceSetInput = { action: 'set', revision: seen, choice };
      const seq = ++counter;
      const asked = await ask(person, input);
      if (!asked.ok) {
        if (asked.why === 'offline') {
          // Unknown whether it was written: read what the Home box holds.
          fail(person, seq);
          refresh(person);
          return { kind: 'offline' };
        }
        if (asked.why === 'refused')
          return { kind: 'refused', error: asked.error ?? { code: 'invalid_input', paths: [] } };
        return { kind: asked.why === 'device' ? 'device' : 'offline' };
      }
      const record = { link: homeAgentLinkOfChoice(asked.output.choice), revision: asked.output.revision };
      keep(person, seq, asked.session, record);
      const saved = asked.output.status === 'choice' || assistantChoiceSettled(input, asked.output);
      return { kind: saved ? 'saved' : 'stale', record };
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    close() {
      closed = true;
      stopState();
      stopLive();
      listeners.clear();
    },
  };
}

const forConnection = new WeakMap<HomeAgentChoiceConnection, HomeAgentChoices>();

/** The one `HomeAgentChoices` of a connection, made the first time it is asked for and kept as long as it is. */
export function homeAgentChoicesFor(connection: HomeAgentChoiceConnection): HomeAgentChoices {
  let choices = forConnection.get(connection);
  if (!choices) {
    choices = createHomeAgentChoices(connection);
    forConnection.set(connection, choices);
  }
  return choices;
}

/* Checked at the moment Home goes on ------------------------------------------------------------------------------- */

/** What Home is about to do for the assistant: share a question about `topic`, add the extra context, or apply. */
export type HomeAgentNeed =
  | { topic: HomeTopic | (string & {}) }
  | { apply: HomeAgentApply | (string & {}) }
  | { extra: true };

/** The Whombat something goes to, as its own session says right now (`homeAskGate`'s `only` has the same ids). */
export interface HomeAgentTarget {
  device: string;
  appliance: string;
  account: string;
  assistant: string;
}

/**
 * Why Home may not go on:
 * - `unknown`: who the person is, or where their choice is kept, isn't known now.
 * - `offline`: the Home box keeps the choice and couldn't be asked, or didn't answer as it should.
 * - `off`: no assistant for this home.
 * - `other`: the choice is another Whombat, account or assistant.
 * - `right`: the choice doesn't let the assistant do this.
 * - `stale`: the choice changed since the check this one continues (`since`): review again.
 */
export type HomeAgentRefusal = 'unknown' | 'offline' | 'off' | 'other' | 'right' | 'stale';

/**
 * What the check found. `revision` names the choice it read (the Home box's, `none` before anything was written there,
 * or `device:…` for the device's own store), for the next check of the same question (`since`).
 */
export type HomeAgentVerdict =
  | { ok: true; where: 'home' | 'device'; manual: boolean; revision: string }
  | { ok: false; why: HomeAgentRefusal };

/** A short stamp of the device's own choice, so a later check sees that it changed. */
function deviceRevision(link: HomeAgentLink): string {
  let h = 0x811c9dc5;
  const s = JSON.stringify(link);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `device:${h.toString(16).padStart(8, '0')}`;
}

/** Whether `link` lets Home go on with `need` for `target`, under the revision `revision`. */
export function homeAgentVerdict(
  link: HomeAgentLink,
  where: 'home' | 'device',
  revision: string,
  target: HomeAgentTarget,
  need: HomeAgentNeed,
  since?: string | null,
): HomeAgentVerdict {
  if (link.kind === 'off') return { ok: false, why: 'off' };
  if (link.kind === 'chosen') {
    if (link.pin.device !== target.device || !sameHomeAgent(link.pin, target))
      return { ok: false, why: 'other' };
    const allowed =
      'topic' in need
        ? homeAgentAllows(link.rights, need.topic)
        : 'apply' in need
          ? homeAgentMayApply(link.rights, need.apply)
          : homeAgentRights(link.rights).read;
    if (!allowed) return { ok: false, why: 'right' };
  }
  if (since != null && since !== revision) return { ok: false, why: 'stale' };
  return { ok: true, where, manual: link.kind !== 'chosen', revision };
}

/**
 * Whether Home may go on now with `need` for the Whombat `target`, read at this moment from where the person's choice
 * is kept: the Home box when it keeps it (never what was read before), else the device's own store. Call it right
 * before sharing with the assistant, before showing its suggestion for review, and before applying one the person
 * confirmed, passing the first check's `revision` as `since` to the later ones. Anything not known allows nothing.
 */
export async function homeAgentCheck(input: {
  key: HomeAgentLinkKey;
  /** The device's own choices. */
  local: Pick<HomeAgentLinkStore, 'get'>;
  /** The Home box's, where the app has the person's connection to it; without it the device's own store decides. */
  choices?: HomeAgentChoices | null;
  target: HomeAgentTarget;
  need: HomeAgentNeed;
  since?: string | null;
}): Promise<HomeAgentVerdict> {
  const { key, local, choices, target, need, since } = input;
  const onDevice = () => {
    const link = local.get(key);
    return homeAgentVerdict(link, 'device', deviceRevision(link), target, need, since);
  };
  if (!choices) return onDevice();
  if (choices.box !== key.home) return { ok: false, why: 'unknown' };
  const read = await choices.read(key.person);
  // Before the first write, a device may still be carrying Off or a specific Whombat across an upgrade.
  // Never treat that gap (including a failed write) as consent to pick a different assistant manually.
  if (read.ok && read.record.revision === null) {
    const pending = homeAgentChoiceToCarry(local.get(key));
    if (pending) return { ok: false, why: pending.kind === 'off' ? 'off' : 'stale' };
  }
  if (read.ok)
    return homeAgentVerdict(read.record.link, 'home', read.record.revision ?? 'none', target, need, since);
  if (read.why === 'device') return onDevice();
  return { ok: false, why: read.why === 'unknown' ? 'unknown' : 'offline' };
}

/**
 * A device choice worth carrying to the Home box the first time it keeps the person's choice: a Whombat chosen, or the
 * assistant switched off (a damaged record reads off too). Nothing chosen and “Skip for now” stay behind: they would
 * read as Ask going anywhere on the person's other devices.
 */
export function homeAgentChoiceToCarry(link: HomeAgentLink): HomeAgentLink | null {
  if (link.kind === 'chosen') return homeAgentChoiceOfLink(link) ? link : { kind: 'off', at: link.at };
  if (link.kind === 'off') return link;
  return null;
}
