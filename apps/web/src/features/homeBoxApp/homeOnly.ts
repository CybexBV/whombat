/**
 * What a Home box's own pages stand on (docs/decisions/home.md): `/homebox/<key>` and an invite at `/home/join` on
 * app.whombat.com, never inside a Whombat's pages. The Home pages were made inside a Whombat and read its services;
 * here there is none, so they get a Whombat session that never opens. Every read of a Home box goes through this
 * browser's own sealed session with it at its own Whombat Link address.
 */
import type { ApplianceSession, ConnectionState } from '@whombat/client/session';
import { createHomeBoxHub, type HomeBoxHub } from './hub';
import { webHubBasics } from './webHub';

const CLOSED: ConnectionState = { status: 'closed', reason: 'offline' };
const NOT_HERE = () => Promise.reject(new Error('No Whombat here'));

/** A Whombat session that never opens: the Home-only pages have no Whombat, and nothing may wait for one. */
export function noWhombatSession(): ApplianceSession {
  return {
    state: () => CLOSED,
    onState: () => () => {},
    onNotice: () => () => {},
    connect: () => {},
    reconnectNow: () => {},
    close: () => {},
    supports: () => false,
    call: NOT_HERE,
    invoke: NOT_HERE,
    status: NOT_HERE,
    subscribe: () => ({ setTopics: () => {}, close: () => {} }),
    openResource: NOT_HERE,
    upload: NOT_HERE,
    openCollab: () => null,
    openConsole: () => null,
  } as ApplianceSession;
}

/**
 * The Home boxes service: this browser's own list and its key, so each Home box is reached at its own address through
 * its own Link. `open` goes to a Home box's pages; `leave` back to the account site's Whombats.
 */
export function homeOnlyHub(input: {
  open: (box: string, path?: string) => void;
  leave: () => void;
  basics?: ReturnType<typeof webHubBasics>;
}): HomeBoxHub {
  return createHomeBoxHub({
    ...(input.basics ?? webHubBasics()),
    open: input.open,
    openWhombat: () => input.leave(),
  });
}
