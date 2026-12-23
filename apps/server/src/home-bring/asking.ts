/**
 * What a hand-over asks the service its lock points at (`logins.ts`, `frigate.ts`). Every question goes to the lock's own
 * address, all of them within one deadline that also ends a sign-in on the way, and an answer counts only when the machine
 * there showed the lock's certificate. What went wrong comes back as the app's word for it, never as an error: an error could
 * repeat what was sent.
 */
import type { JsonValue } from '@whombat/core';
import type { BringProblem, ConnectionLock } from '@whombat/home-api/v2';
import { ConnectionChangedError } from '../connections/call-target';
import { currentRow } from '../connections/http';
import { type CatalogConnectionRow, ConnectionAuthError } from '../connections/types';
import type { Services } from '../services';
import { lockMatchesVerifiedTlsSocket } from './crypto';
import {
  type BringFetchRequest,
  type BringFetchResponse,
  type BringProbeDeps,
  defaultSignedFetch,
  defaultUnsignedFetch,
  raceDeadline,
} from './targets';

export interface Question {
  readonly method?: 'GET' | 'POST' | 'DELETE';
  readonly path: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly json?: JsonValue;
  /** The answer isn't worth waiting for longer than this, in ms. */
  readonly within?: number;
}

export type Asked =
  | ({ readonly ok: true } & Pick<BringFetchResponse, 'status' | 'headers' | 'body'>)
  | { readonly ok: false; readonly problem: BringProblem };

export interface Asking {
  /** With the login the Whombat keeps for this connection. */
  signed(question: Question): Promise<Asked>;
  /** Without any login of the Whombat's. */
  plain(question: Question): Promise<Asked>;
  /**
   * The way the Home box asks: at the bare address, without a name and without a login. Behind a proxy one certificate can
   * stand for several services, and what Home sends would go to whichever of them comes first there.
   */
  asHome(question: Question): Promise<Asked>;
}

/** The connection isn't what it was when the work began: removed, or edited. */
export async function problemForChangedConnection(
  services: Services,
  connectionId: string,
): Promise<BringProblem> {
  return (await currentRow(services, connectionId)) ? 'moved' : 'not_connected';
}

export function askingAt(
  services: Services,
  at: {
    readonly row: CatalogConnectionRow;
    /** `callTarget` of the connection when the work began: its login goes nowhere else. */
    readonly target: string;
    readonly origin: string;
    readonly port: number;
    readonly lock: ConnectionLock;
    /** The certificate the Whombat keeps for it. Null: a public authority signed it. */
    readonly pinned: string | null;
    readonly deadlineAt: number;
  },
  deps: BringProbeDeps,
): Asking {
  const { row, lock } = at;
  const signedFetch = deps.signedFetch ?? defaultSignedFetch;
  const plainFetch = deps.unsignedFetch ?? defaultUnsignedFetch;

  const request = (question: Question): BringFetchRequest => ({
    method: question.method ?? 'GET',
    url: `${at.origin}${question.path}`,
    headers: {
      Accept: 'application/json',
      ...(question.json !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...question.headers,
    },
    ...(question.json !== undefined ? { body: JSON.stringify(question.json) } : {}),
    requireAddress: lock.address,
  });

  async function ask(
    question: Question,
    send: (request: BringFetchRequest, ms: number) => Promise<BringFetchResponse>,
  ): Promise<Asked> {
    const ms = Math.min(at.deadlineAt - Date.now(), question.within ?? Number.POSITIVE_INFINITY);
    if (ms <= 0) return { ok: false, problem: 'unreachable' };
    let res: BringFetchResponse | null;
    try {
      res = await raceDeadline(send(request(question), ms), ms, null);
    } catch (err) {
      if (err instanceof ConnectionChangedError)
        return { ok: false, problem: await problemForChangedConnection(services, row.id) };
      return { ok: false, problem: err instanceof ConnectionAuthError ? 'sign_in' : 'unreachable' };
    }
    if (!res) return { ok: false, problem: 'unreachable' };
    const known = lockMatchesVerifiedTlsSocket(lock, {
      peerAddress: res.peerAddress,
      peerCertSha256: res.peerCertSha256,
      pinnedCertificate: at.pinned,
    });
    if (!known) return { ok: false, problem: 'moved' };
    return { ok: true, status: res.status, headers: res.headers, body: res.body };
  }

  return {
    signed: (question) =>
      ask(question, (req, ms) => signedFetch(services, row, { ...req, target: at.target }, ms)),
    plain: (question) => ask(question, (req, ms) => plainFetch(services, row, req, ms)),
    asHome: (question) => {
      const host = at.port === 443 ? lock.address : `${lock.address}:${at.port}`;
      return ask({ ...question, headers: { ...question.headers, Host: host } }, (req, ms) =>
        plainFetch(services, row, { ...req, ...(lock.certificate ? { pin: lock.certificate } : {}) }, ms),
      );
    },
  };
}
