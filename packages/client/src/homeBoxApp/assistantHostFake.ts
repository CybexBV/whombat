/**
 * A stand-in Home box for the assistant on its own machine (Home API 2.47, `assistant.host`), for tests and the visual
 * harness: one connection, its session, the status it reports and the code it answers, made by the contract's own
 * checks (`assistantHostAuthorizeCheck`). The revisions and codes are invented; nothing is installed or run. A test
 * changes what the machine says (`report`), opens a new session (`reopen`), drops it (`drop`) or answers an approval its
 * own way (`answerWith`), and reads what was asked (`calls`).
 */
import {
  ASSISTANT_HOST_CODE_ATTEMPTS,
  ASSISTANT_HOST_CODE_SECONDS,
  ASSISTANT_HOST_OFFERS,
  type AssistantHostAuthorizeInput,
  type AssistantHostInput,
  type AssistantHostOutput,
  type AssistantHostState,
  type AssistantHostStatus,
  assistantHostAuthorizeCheck,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import { HomeBoxV2Error } from '../homeBox/v2/whombat';
import type { HomeConnection, HomeConnectionState } from './connection';

/** Revisions the stand-in machine reports, one per report: lower-case hex, as the contract has them. */
const REVISIONS = [
  '0f1e2d3c4b5a69788796a5b4c3d2e1f0',
  '9a8b7c6d5e4f30211203f4e5d6c7b8a9',
  'c4d5e6f708192a3b4c5d6e7f8091a2b3',
  '1b2c3d4e5f60718293a4b5c6d7e8f901',
  'f0e1d2c3b4a5968778695a4b3c2d1e0f',
  '2a3b4c5d6e7f80910a1b2c3d4e5f6071',
] as const;

/** The code the stand-in machine answers first; each next approval counts one up. */
export const FAKE_ASSISTANT_HOST_CODE = '482915';

/** A status as the machine would report it in `state`, with the steps that state offers. */
export function fakeAssistantHostStatus(
  state: AssistantHostState,
  over: Partial<Omit<AssistantHostStatus, 'status' | 'state' | 'offers'>> = {},
  at = '2026-12-19T09:58:00Z',
): AssistantHostStatus {
  const unknown = state === 'unknown';
  return {
    status: 'host',
    revision: unknown ? null : REVISIONS[0],
    state,
    reasons: state === 'unsupported' ? ['memory', 'storage'] : [],
    failure: state === 'failed' ? 'download' : null,
    internet: !unknown,
    downloads: { ownLink: true, direct: false },
    offers: [...ASSISTANT_HOST_OFFERS[state]],
    pending: null,
    reported: unknown ? null : at,
    ...over,
  };
}

export interface FakeAssistantHostOptions {
  status: AssistantHostStatus;
  box?: string;
  role?: HomeRole;
  route?: HomeRoute;
  minor?: number;
  now?: () => number;
}

export interface FakeAssistantHost {
  answer(input: AssistantHostInput, route: HomeRoute): AssistantHostOutput;
  connection: HomeConnection;
  /** Every `assistant.host` input the session got, in order. */
  calls: AssistantHostInput[];
  /** What the machine says now. */
  status(): AssistantHostStatus;
  /** The machine reports something new: a new revision, unless one is given. */
  report(next: Partial<AssistantHostStatus> & { state?: AssistantHostState }): void;
  /** A new session over the same connection: on another route or with another role, if given. */
  reopen(next?: { route?: HomeRoute; role?: HomeRole }): void;
  /** The session ends. */
  drop(): void;
  /** Answers approvals this way from now on (an `Error` is thrown as the session's failure). */
  answerWith(answer: ((input: AssistantHostAuthorizeInput) => AssistantHostOutput | Error) | null): void;
}

export function createFakeAssistantHost(options: FakeAssistantHostOptions): FakeAssistantHost {
  const box = options.box ?? '12D3KooWBirchRowHomeBox00000000000000000000000000';
  const now = options.now ?? (() => Date.now());
  const api: HomeApiVersion = { major: 2, minor: options.minor ?? 47 };
  let status = options.status;
  let role: HomeRole = options.role ?? 'owner';
  let route: HomeRoute = options.route ?? 'home_network';
  let reports = 0;
  let given = 0;
  let answer: ((input: AssistantHostAuthorizeInput) => AssistantHostOutput | Error) | null = null;
  const calls: AssistantHostInput[] = [];
  const listeners = new Set<() => void>();

  const respond = (asked: AssistantHostInput, route: HomeRoute): AssistantHostOutput => {
    calls.push(asked);
    if (asked.action === 'status') return status;
    if (answer) {
      const out = answer(asked);
      if (out instanceof Error) throw out;
      return out;
    }
    const check = assistantHostAuthorizeCheck(asked, {
      route,
      view: status,
      authorizedLastHour: given,
    });
    if (check.do === 'refuse') return { status: 'refused', why: check.why, revision: check.revision };
    given += 1;
    const expires = new Date(now() + ASSISTANT_HOST_CODE_SECONDS * 1000).toISOString();
    status = { ...status, pending: { purpose: asked.purpose, expires } };
    return {
      status: 'authorized',
      purpose: asked.purpose,
      code: String(Number(FAKE_ASSISTANT_HOST_CODE) + given - 1).padStart(6, '0'),
      expires,
      attempts: ASSISTANT_HOST_CODE_ATTEMPTS,
      revision: asked.revision,
    } satisfies AssistantHostOutput;
  };
  const you = () => ({ person: 'ps_ivo', name: 'Ivo', role });
  const makeSession = () => {
    const opened = { state: 'open' as const, you: you(), way: 'wy_phone', route, api };
    const session = {
      box,
      state: () => (current === session ? opened : { state: 'closed' as const, why: 'unreachable' as const }),
      onState: () => () => {},
      onLive: () => () => {},
      close: async () => {},
      async call(call: string, input: unknown) {
        if (call !== 'assistant.host') throw new HomeBoxV2Error({ code: 'unknown_call', call } as never);
        const asked = input as AssistantHostInput;
        return respond(asked, route);
      },
    };
    return session;
  };
  let current: ReturnType<typeof makeSession> | null = makeSession();
  const openState = (): HomeConnectionState => ({ phase: 'open', you: you(), route, api, reach: null });
  let state: HomeConnectionState = openState();
  const changed = () => {
    for (const l of [...listeners]) l();
  };

  const connection: HomeConnection = {
    box,
    state: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    session: () => (state.phase === 'open' ? (current as never) : null),
    onLive: () => () => {},
    retry() {},
    signInWithPasskey: async () => 'unreachable',
    close() {},
  };

  return {
    connection,
    calls,
    status: () => status,
    answer: respond,
    report(next) {
      reports += 1;
      const s = next.state ?? status.state;
      status = {
        ...status,
        ...next,
        state: s,
        offers: next.offers ?? [...ASSISTANT_HOST_OFFERS[s]],
        revision:
          next.revision !== undefined
            ? next.revision
            : s === 'unknown'
              ? null
              : (REVISIONS[reports % 6] ?? null),
      };
    },
    reopen(next = {}) {
      if (next.route) route = next.route;
      if (next.role) role = next.role;
      current = makeSession();
      state = openState();
      changed();
    },
    drop() {
      current = null;
      state = { phase: 'closed', why: 'unreachable', since: new Date(now()).toISOString(), retryAt: null };
      changed();
    },
    answerWith(next) {
      answer = next;
    },
  };
}
