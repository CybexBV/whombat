/**
 * The Home box's side of `assistant.choice` (Home API 2.47) for the made-up Home boxes (`fake.ts`, `fakeWorldBox.ts`)
 * and the tests: each owner's and admin's choice with its revision, written only over the revision the app read, as
 * the contract says. `createFakeAssistantChoiceBox` adds the person's sessions with it (one per device), so a test
 * changes the choice on one and watches another. Only for tests and fixtures.
 */
import {
  type AssistantChoice,
  AssistantChoiceInput,
  type AssistantChoiceOutput,
  assistantChoiceKept,
  assistantChoiceSetCheck,
  assistantChoiceWhere,
  assistantChoiceWithBring,
  HOME_ASSISTANT_CHOICE_MINOR,
  type HomeCallOutput,
  type HomeError,
  type HomeLiveMessage,
  type HomeRole,
} from '@whombat/home-api/v2';
import type { HomeAppSession, HomeLiveEvent, HomeSessionState } from '../homeBox/v2/session';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeAgentChoiceConnection } from './agentChoice';
import type { HomeConnectionState } from './connection';
import type { FakeWorldHome } from './fakeWorld';

/** The two demo boxes have known wiring for the lights, heating and valves. Leave covers unverified. */
export function fakeAssistantDevice(output: unknown, minor: number) {
  const page = output as HomeCallOutput<'device'>;
  return minor >= HOME_ASSISTANT_CHOICE_MINOR && ['light', 'climate', 'valve'].includes(page.device.kind)
    ? { ...page, assistantRule: true as const }
    : page;
}

interface Kept {
  revision: string;
  choice: AssistantChoice;
}

export type FakeAssistantChoiceAnswer =
  | { ok: true; output: AssistantChoiceOutput; changed: boolean }
  | { ok: false; error: HomeError };

export interface FakeAssistantChoices {
  /** One `assistant.choice` call of `asker` in a session at `minor`; `changed` says the person's choice was written. */
  answer(asker: { person: string; role: HomeRole }, input: unknown, minor: number): FakeAssistantChoiceAnswer;
  /** The person left, was removed, or stopped being an owner or admin: their choice goes. */
  drop(person: string): void;
  /** What the Home box holds for a person, for tests. */
  held(person: string): { revision: string | null; choice: AssistantChoice };
}

type SavedChoices = NonNullable<FakeWorldHome['assistants']>;
export function createFakeAssistantChoices(options: {
  now: () => Date;
  initial?: SavedChoices | undefined;
  save?: (value: SavedChoices) => void;
}): FakeAssistantChoices {
  const kept = new Map<string, Kept>(options.initial?.entries);
  let made = options.initial?.made ?? 0;
  const save = () => options.save?.({ made, entries: [...kept] });
  const revision = () => {
    made += 1;
    return made.toString(16).padStart(32, '0');
  };
  const held = (person: string) => {
    const k = kept.get(person);
    return k
      ? { revision: k.revision, choice: k.choice }
      : { revision: null, choice: { kind: 'unset' } as const };
  };
  return {
    answer(asker, raw, minor) {
      if (minor < HOME_ASSISTANT_CHOICE_MINOR)
        return { ok: false, error: { code: 'unknown_call', call: 'assistant.choice' } };
      if (assistantChoiceWhere(minor, asker.role) !== 'home')
        return { ok: false, error: { code: 'not_allowed', need: 'admin' } };
      const parsed = AssistantChoiceInput.safeParse(raw);
      if (!parsed.success) return { ok: false, error: { code: 'invalid_input', paths: [] } };
      const input = parsed.data;
      const now = held(asker.person);
      if (input.action === 'read') return { ok: true, output: { status: 'choice', ...now }, changed: false };
      if (assistantChoiceSetCheck(input, now.revision) === 'stale')
        return { ok: true, output: { status: 'stale', ...now }, changed: false };
      const next: Kept = {
        revision: revision(),
        choice: assistantChoiceKept(
          assistantChoiceWithBring(input.choice, now.choice),
          options.now().toISOString(),
        ),
      };
      kept.set(asker.person, next);
      save();
      return { ok: true, output: { status: 'choice', ...next }, changed: true };
    },
    drop(person) {
      if (kept.delete(person)) save();
    },
    held,
  };
}

/* The person's sessions with it, for tests ---------------------------------------------------------------------------- */

export interface FakeAssistantChoiceDevice {
  /** What the app hands `useHomeAgentLink` and `homeAgentCheck`. */
  connection: HomeAgentChoiceConnection;
  /** The calls its session was asked, by name and action. */
  calls: string[];
  /** Opens a new session (as after a reconnect), or closes it. */
  open(): void;
  close(): void;
  /** The next call never reaches the Home box (`unreachable`), once. */
  dropNext(): void;
  /** The next call reaches the Home box, which does it, but its answer is lost (`unreachable`), once. */
  loseNext(): void;
  /** The next call's answer, made at once, arrives only when `release` is called. */
  holdNext(): () => void;
}

export interface FakeAssistantChoiceBox {
  readonly box: string;
  choices: FakeAssistantChoices;
  /** A device of `person`'s with its own session, open at once. */
  device(input: {
    person: string;
    role?: HomeRole;
    minor?: number;
    name?: string;
  }): FakeAssistantChoiceDevice;
  /** Tells every open session of `person`, as the Home box does when their choice changed. */
  tell(person: string, message: HomeLiveMessage): void;
}

/**
 * A Home box keeping choices, and each person's devices with a session to it. A write tells the person's other
 * sessions at 2.47 or newer that `you` changed, as the Home box does.
 */
export function createFakeAssistantChoiceBox(input: {
  box: string;
  now?: () => Date;
}): FakeAssistantChoiceBox {
  const choices = createFakeAssistantChoices({ now: input.now ?? (() => new Date()) });
  const devices = new Set<{
    person: string;
    minor: number;
    live: (event: HomeLiveEvent) => void;
    open: () => boolean;
  }>();
  const tell = (person: string, message: HomeLiveMessage, except?: unknown) => {
    for (const d of [...devices])
      if (d !== except && d.person === person && d.open() && d.minor >= HOME_ASSISTANT_CHOICE_MINOR)
        d.live({ type: 'message', seq: 0, message });
  };
  return {
    box: input.box,
    choices,
    tell: (person, message) => tell(person, message),
    device({ person, role = 'owner', minor = HOME_ASSISTANT_CHOICE_MINOR, name = 'Mara' }) {
      const stateListeners = new Set<() => void>();
      const liveListeners = new Set<(event: HomeLiveEvent) => void>();
      const calls: string[] = [];
      let session: HomeAppSession | null = null;
      let drop = false;
      let lose = false;
      let hold: Promise<void> | null = null;
      const api = { major: 2, minor };
      const tellState = () => {
        for (const l of [...stateListeners]) l();
      };
      const entry = {
        person,
        minor,
        live: (event: HomeLiveEvent) => {
          for (const l of [...liveListeners]) l(event);
        },
        open: () => session !== null,
      };
      devices.add(entry);
      const makeSession = (): HomeAppSession => {
        const s: HomeAppSession = {
          box: input.box,
          state: (): HomeSessionState =>
            session === s
              ? { state: 'open', you: { person, name, role }, way: 'hw_fakeway', route: 'home_network', api }
              : { state: 'closed', why: 'unreachable' },
          onState: () => () => {},
          onLive: () => () => {},
          close: async () => {},
          call: (async (call: string, callInput: unknown) => {
            calls.push(`${call}:${(callInput as { action?: string }).action ?? ''}`);
            const unreachable = () =>
              new HomeBoxV2Error({ code: 'unreachable', since: new Date(0).toISOString() });
            if (session !== s || drop) {
              drop = false;
              throw unreachable();
            }
            if (call !== 'assistant.choice') throw new HomeBoxV2Error({ code: 'unknown_call', call });
            const answer = choices.answer({ person, role }, callInput, minor);
            if (answer.ok && answer.changed) tell(person, { kind: 'changed', what: ['you'] }, entry);
            const waiting = hold;
            hold = null;
            if (waiting) await waiting;
            if (lose) {
              lose = false;
              throw unreachable();
            }
            if (session !== s) throw unreachable();
            if (!answer.ok) throw new HomeBoxV2Error(answer.error);
            return answer.output;
          }) as HomeAppSession['call'],
        };
        return s;
      };
      session = makeSession();
      const connection: HomeAgentChoiceConnection = {
        box: input.box,
        state: (): HomeConnectionState =>
          session
            ? { phase: 'open', you: { person, name, role }, route: 'home_network', api, reach: null }
            : { phase: 'closed', why: 'unreachable', since: new Date(0).toISOString(), retryAt: null },
        subscribe(listener) {
          stateListeners.add(listener);
          return () => {
            stateListeners.delete(listener);
          };
        },
        session: () => session,
        onLive(listener) {
          liveListeners.add(listener);
          return () => {
            liveListeners.delete(listener);
          };
        },
      };
      return {
        connection,
        calls,
        open() {
          session = makeSession();
          tellState();
          entry.live({ type: 'read_again', why: 'reopened' });
        },
        close() {
          session = null;
          tellState();
        },
        dropNext() {
          drop = true;
        },
        loseNext() {
          lose = true;
        },
        holdNext() {
          let release = () => {};
          hold = new Promise<void>((resolve) => {
            release = resolve;
          });
          return release;
        },
      };
    },
  };
}
