/**
 * Signed burrow audit entries for logins handed over to Whombat Home.
 *
 * Each sealed handover appends one signed `connection.handed_over` event (kind `Keys`) in the connection's burrow,
 * signed by the owner's person principal in that burrow, naming only which connection (and ESPHome device) was given
 * to which home and Home box. No key, password, username, ticket or sealed ciphertext ever enters the event.
 */
import type { BringFamily, BringLogin } from '@whombat/home-api/v2';
import { and, eq, isNull } from 'drizzle-orm';
import type { CatalogConnectionRow } from '../connections/types';
import { principals } from '../db/schema/index';
import { languageOf } from '../i18n/catalog';
import { configuredAccountLocale } from '../i18n/locale';
import type { Services } from '../services';

const WHERE = 'Settings · Connections';

export interface HandOverAuditEntry {
  readonly row: CatalogConnectionRow;
  readonly accountId: string;
  readonly family: BringFamily;
  readonly loginKind: Exclude<BringLogin, 'none'>;
  readonly home: string;
  readonly box: string;
  readonly deviceName?: string;
  readonly lang?: 'en' | 'nl';
}

/**
 * Formats the owner-visible audit line in English or Dutch (plain informal “je” style), naming only the connection
 * (and ESPHome device) and the home. Never includes any secret or login hint.
 */
export function handOverAuditText(
  input: Pick<HandOverAuditEntry, 'loginKind' | 'home' | 'deviceName'> & { connectionName: string },
  locale?: string | null,
): string {
  const lang = languageOf(locale);
  const connection = input.connectionName.trim() || 'Connection';
  const home = input.home.trim() || 'Home';
  if (input.loginKind === 'shared') {
    return lang === 'nl' ? `${connection} gedeeld met ${home}` : `Shared ${connection} with ${home}`;
  }
  if (input.loginKind === 'made') {
    return lang === 'nl'
      ? `Een Home-inlog gemaakt op ${connection} voor ${home}`
      : `Made a Home login on ${connection} for ${home}`;
  }
  const device = input.deviceName?.trim() || 'device';
  return lang === 'nl'
    ? `Sleutel van ${device} op ${connection} gedeeld met ${home}`
    : `Shared ${device} on ${connection} with ${home}`;
}

/** Finds the owner's active non-member person principal in `burrowId` to sign the audit event. */
async function ownerPrincipalInBurrow(
  services: Services,
  burrowId: string,
  accountId: string,
): Promise<string | null> {
  const [row] = await services.db
    .select({ id: principals.id })
    .from(principals)
    .where(
      and(
        eq(principals.burrowId, burrowId),
        eq(principals.accountId, accountId),
        eq(principals.kind, 'person'),
        isNull(principals.memberAccess),
        isNull(principals.memberRemovedAt),
      ),
    )
    .limit(1);
  return row?.id ?? null;
}

/**
 * Records a signed `connection.handed_over` event in the connection's burrow hash chain via the commit pipeline so the
 * owner sees afterwards on their Whombat what was given to which home.
 */
export async function recordHandOverAudit(services: Services, entry: HandOverAuditEntry): Promise<void> {
  const actorId = await ownerPrincipalInBurrow(services, entry.row.burrowId, entry.accountId);
  if (!actorId) throw new Error('owner principal not found in connection burrow');
  const configured = await configuredAccountLocale(services, entry.accountId).catch(() => null);
  const effectiveLocale = configured ?? entry.lang ?? 'en';
  const text = handOverAuditText(
    {
      connectionName: entry.row.label,
      loginKind: entry.loginKind,
      home: entry.home,
      ...(entry.deviceName !== undefined ? { deviceName: entry.deviceName } : {}),
    },
    effectiveLocale,
  );
  await services.pipeline.transact(entry.row.burrowId, async (session) => {
    await session.append(actorId, {
      type: 'connection.handed_over',
      kind: 'Keys',
      text,
      where: WHERE,
      createdAt: services.clock().toISOString(),
      payload: {
        connectionId: entry.row.id,
        catalogId: entry.row.catalogId,
        family: entry.family,
        login: entry.loginKind,
        home: entry.home,
        box: entry.box,
        ...(entry.deviceName ? { device: entry.deviceName } : {}),
      },
    });
  });
}
