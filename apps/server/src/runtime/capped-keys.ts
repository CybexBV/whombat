/**
 * A capped turn's keys (docs/decisions/members-channels.md MC-23): a member who may only ask gets answers, and every
 * change the assistant would make for them waits for the owner's yes. So in a capped turn every key the agent holds at
 * Go ahead counts as Ask me first, except the keys that only look (reading repositories, mail, calendars, files,
 * contacts and connections, searching messages, reading the web): looking stays free. Applied where the server reads the
 * agent's grants (`loadGrants`, in a capped dispatch scope) and in the turn's keys (`DispatchContext.agent.keys`), so the
 * commit pipeline, connections, commands and settings all ask the same way. Pure.
 */
import { type Grant, KEY_CATALOG, type KeyId } from '@whombat/core';

/** The keys that only look: a capped turn keeps them as they are. */
export const LOOK_ONLY_KEYS: ReadonlySet<KeyId> = new Set<KeyId>([
  'repos.read',
  'repos.read_all',
  'messages.search',
  'web.browse',
  'customers.read',
  'packs.tool.read',
  'mail.read',
  'calendar.read',
  'files.read',
  'contacts.read',
  'connections.read',
]);

/**
 * The grants as a capped turn holds them: Go ahead becomes Ask me first, the looking keys stay. A key that only looks
 * and that a capped bundle brought in (“Use a web browser” brings “Browse the web”) stays Go ahead in its own right.
 */
export function capGrants<G extends Pick<Grant, 'agentId' | 'keyId' | 'tier'>>(grants: readonly G[]): G[] {
  const out: G[] = grants.map((g) =>
    g.tier === 'can' && !LOOK_ONLY_KEYS.has(g.keyId) ? { ...g, tier: 'ask' as const } : g,
  );
  const held = new Set(grants.map((g) => `${g.agentId}\u0000${g.keyId}`));
  for (const g of grants) {
    if (g.tier !== 'can' || LOOK_ONLY_KEYS.has(g.keyId)) continue;
    for (const implied of (KEY_CATALOG[g.keyId]?.implies ?? []) as readonly KeyId[]) {
      const key = `${g.agentId}\u0000${implied}`;
      if (!LOOK_ONLY_KEYS.has(implied) || held.has(key)) continue;
      held.add(key);
      out.push({ ...g, keyId: implied, tier: 'can' as const });
    }
  }
  return out;
}
