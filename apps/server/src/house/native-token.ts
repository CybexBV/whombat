/**
 * Shared hello token for authenticating the server to the local `@whombat/house` service.
 *
 * When `WHOMBAT_HOUSE_TOKEN_FILE` is set, reads that file. Otherwise generates a 256-bit token once,
 * seals it under the box's master key in `appliance_state.house_service_token_enc` (through the
 * account transaction helper), and reuses it across restarts and backups/restores.
 */
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { and, eq, isNull } from 'drizzle-orm';
import { applianceState } from '../db/schema/index';
import type { Services } from '../services';

const STATE_ID = 1;
const TOKEN_AAD = 'whombat/house-service-token/v1';

const cachedTokens = new WeakMap<Services, string>();

/** Returns the hello token for `@whombat/house`, creating and sealing one on first call when read-write. */
export async function ensureHouseServiceToken(services: Services): Promise<string> {
  const cached = cachedTokens.get(services);
  if (cached) return cached;

  const file = services.config.WHOMBAT_HOUSE_TOKEN_FILE?.trim();
  if (file) {
    const raw = readFileSync(file, 'utf8').trim();
    if (raw.length < 32) {
      throw new Error('WHOMBAT_HOUSE_TOKEN_FILE must contain a token of at least 32 characters.');
    }
    cachedTokens.set(services, raw);
    return raw;
  }

  const readStored = async (): Promise<string | null> => {
    const [row] = await services.db
      .select({ enc: applianceState.houseServiceTokenEnc })
      .from(applianceState)
      .where(eq(applianceState.id, STATE_ID));
    return row?.enc ? services.custody.open(TOKEN_AAD, row.enc) : null;
  };

  const existing = await readStored();
  if (existing) {
    cachedTokens.set(services, existing);
    return existing;
  }

  if (services.schemaAccess === 'read-only') {
    throw new Error('House service token is not stored yet and database is read-only.');
  }

  const fresh = `whh_${randomBytes(32).toString('base64url')}`;
  await services.pipeline.transactAccount(async (tx) => {
    await tx.insert(applianceState).values({ id: STATE_ID }).onConflictDoNothing();
    await tx
      .update(applianceState)
      .set({
        houseServiceTokenEnc: services.custody.seal(TOKEN_AAD, fresh),
        updatedAt: services.clock(),
      })
      .where(and(eq(applianceState.id, STATE_ID), isNull(applianceState.houseServiceTokenEnc)));
  });

  const stored = await readStored();
  if (!stored) throw new Error('House service token could not be stored.');
  cachedTokens.set(services, stored);
  return stored;
}
