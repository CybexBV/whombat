/**
 * The names a person may say to Whombat (dictation.md), apart from Talk so the voice service reads them without the rest
 * of it.
 */
import { eq } from 'drizzle-orm';
import { catalogConnections } from '../db/schema/index';
import { arr, obj } from '../hosts/map';
import { hostsFor } from '../hosts/service';
import type { Services } from '../services';
import type { Vocabulary } from './talk';

/**
 * The names the person may say in a burrow: the assistant's, the servers' and the things'. Whisper is told
 * them when it hears the desk's questions and voice typing (dictation.md).
 */
export async function namesToHear(
  services: Services,
  burrowId: string,
  assistant: string | null,
): Promise<Vocabulary> {
  const hosts = hostsFor(services);
  const servers =
    hosts.present && (await hosts.serves(burrowId).catch(() => false))
      ? await hosts
          .fleetRaw()
          .then((fleet) => arr(fleet.servers).map((s) => String(obj(s).id ?? '')))
          .catch(() => [] as string[])
      : [];
  const things = await services.db
    .select({ label: catalogConnections.label })
    .from(catalogConnections)
    .where(eq(catalogConnections.burrowId, burrowId))
    .limit(40);
  return { assistant, servers: servers.filter(Boolean), things: things.map((t) => t.label) };
}
