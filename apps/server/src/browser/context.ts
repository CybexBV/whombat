/**
 * The browser in a turn (docs/decisions/hermes-engine.md HE-42; one-person.md OP-S113): Hermes's browser on the agent's
 * Chromium, beside its commands.
 * `DispatchContext.browser` — null unless the agent holds `browser.use` (never for a search answer or a Feedback
 * assessment, whose own is `feedback/browser.ts`) — and `DispatchContext.logins`, the person's `login` entries switched
 * on for the agent (none in an outsiders' turn, one-person.md OP-17).
 */
import type { DispatchBrowser, DispatchLogin, Grant } from '@whombat/core';
import { and, asc, eq } from 'drizzle-orm';
import type { Db, Tx } from '../db/client';
import { vaultEntries } from '../db/schema/index';
import { loadGrants, type PrincipalRow } from '../read/principals';
import { dispatchPerson } from '../runtime/person';
import type { Services } from '../services';
import { vaultless } from '../vault/context';
import { destinationProblem } from '../vault/net';
import { onForAgent } from '../vault/store';
import { siteOf } from './sites';

/**
 * The `login` entries switched on for the agent with a site and an origin, as a turn carries them: an `https` page, or an
 * `http` one (a router's or a printer's admin page) while the Vault may reach its address now (the home network list or
 * “Agents may reach your local network”, the rule its address passed when it was saved; vault-simplify.md VLT-50).
 */
export async function loginsOf(services: Services, agentId: string): Promise<DispatchLogin[]> {
  const logins = await loginRows(services.db, agentId);
  const out: DispatchLogin[] = [];
  for (const login of logins)
    if (!login.origin.startsWith('http:') || (await plainHttpReachable(services, login.origin)))
      out.push(login);
  return out;
}

/** Whether the Vault may reach a plain-http page now: an address on the home network it is allowed to sign in to. */
async function plainHttpReachable(services: Services, origin: string): Promise<boolean> {
  return (await destinationProblem(services, origin, 'call')) === null;
}

/** The `login` entries switched on for the agent with a site and an http(s) origin. */
async function loginRows(db: Db | Tx, agentId: string): Promise<DispatchLogin[]> {
  const rows = await db
    .select({
      entryId: vaultEntries.id,
      name: vaultEntries.name,
      url: vaultEntries.url,
      auth: vaultEntries.auth,
      totp: vaultEntries.totpSealed,
    })
    .from(vaultEntries)
    .where(and(onForAgent(agentId), eq(vaultEntries.kind, 'login')))
    .orderBy(asc(vaultEntries.name), asc(vaultEntries.id));
  return rows.flatMap((r) => {
    const site = r.url ? siteOf(r.url) : null;
    const origin = r.url ? originOf(r.url) : null;
    if (!site || !origin) return [];
    return [
      {
        entryId: r.entryId,
        name: r.name.slice(0, 80) || site,
        origin,
        username: (r.auth && 'username' in r.auth ? r.auth.username : '').slice(0, 320),
        otp: Boolean(r.totp),
      },
    ];
  });
}

/** The http(s) origin of an entry's URL (`DispatchLogin.origin`), or null. */
function originOf(url: string): string | null {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.origin : null;
  } catch {
    return null;
  }
}

/**
 * `DispatchContext.browser`, or null when the agent doesn't hold `browser.use` or the turn never browses. A turn a
 * member who may only ask started has none: the agent's browser is signed in as the owner on the sites it keeps.
 */
export async function browserContextFor(
  services: Services,
  agent: PrincipalRow,
  dispatch: Parameters<typeof vaultless>[0] & { capped?: boolean | null },
  /** The agent's grants, when the caller already read them. */
  grants?: readonly Grant[],
): Promise<DispatchBrowser | null> {
  if (vaultless(dispatch) || dispatch.capped || agent.kind !== 'agent') return null;
  const held = (grants ?? (await loadGrants(services.db, agent.id))).some(
    (g) => g.keyId === 'browser.use' && g.tier !== 'cannot',
  );
  return held ? { sites: null } : null;
}

/** `DispatchContext.logins`: the person's logins the agent holds keys to, with a browser only. */
export async function turnLoginsFor(
  services: Services,
  agent: PrincipalRow,
  dispatch: { burrowId: string; onBehalfOfAccountId: string | null; capped?: boolean | null },
  browser: DispatchBrowser | null,
  /** Who the turn is for, when the caller already read it (null: nobody, an outsiders' turn). */
  person?: PrincipalRow | null,
): Promise<DispatchLogin[]> {
  // A turn a member who may only ask started signs in nowhere as the owner.
  if (!browser || dispatch.capped) return [];
  if (!(person === undefined ? await dispatchPerson(services.db, dispatch) : person)) return [];
  return loginsOf(services, agent.id);
}
