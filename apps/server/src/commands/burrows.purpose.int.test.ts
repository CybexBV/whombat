/**
 * Whombat purpose & accent commands (docs/decisions/unified-app.md): real Postgres tests for `burrows.create` with
 * purpose, owner-only `burrows.setPurpose` (refusing assistant and invited members), `Keys`-category LAN-reach audit,
 * Finance module activation and idempotency, custom accent preservation, `burrows.update` isolation, and backup
 * collect/restore round-trip for both non-null and explicit `null` purpose/accent.
 */
import { randomBytes } from 'node:crypto';
import { api, type BackupUploadView, buildPath, newId } from '@whombat/core';
import { and, eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { backupsFor } from '../backups/service';
import { addTestMember } from '../channels/testing';
import { accounts, burrows, events, financeModule } from '../db/schema/index';
import { IDS } from '../seed/test-world';
import { downloadBackup, uploadBackup } from '../test/backups';
import { useTestServer } from '../test/harness';
import { agentTokenFor, sessionFor } from '../test/tokens';
import { createBurrow, setBurrowPurpose } from './burrows';

const t = useTestServer({ seed: true, app: true });
const fresh = useTestServer({
  app: true,
  env: { WHOMBAT_MASTER_KEY: randomBytes(32).toString('base64') },
});

const b = { burrow: 'burrow-hq' };
const PASSWORD = 'purpose-round-trip-password';

async function callAs(
  server: typeof t,
  principalId: string,
  method: 'GET' | 'PUT' | 'PATCH' | 'POST',
  path: string,
  payload?: object,
) {
  const { cookie } = await sessionFor(server.services, principalId);
  const res = await server.api.inject({
    method,
    url: `/api/v1${path}`,
    headers: { cookie },
    ...(payload ? { payload } : {}),
  });
  return { status: res.statusCode, body: res.json() as Record<string, unknown>, cookie };
}

async function exportSettingsBackup(server: typeof t, principalId: string, slug: string): Promise<Buffer> {
  const { cookie } = await sessionFor(server.services, principalId);
  const created = await server.api.inject({
    method: 'POST',
    url: `/api/v1${buildPath(api.backups.create.path, { burrow: slug })}`,
    headers: { cookie },
    payload: { categories: ['settings'], password: PASSWORD },
  });
  expect(created.statusCode).toBe(201);
  await backupsFor(server.services).settle();
  const id = ((created.json() as { file?: { id: string } }).file?.id ?? '') as string;
  return downloadBackup(server.services, slug, cookie, id);
}

async function restoreSettingsBackup(
  server: typeof t,
  principalId: string,
  slug: string,
  bytes: Buffer,
): Promise<void> {
  const { cookie } = await sessionFor(server.services, principalId);
  const staged = await server.api.inject({
    method: 'POST',
    url: `/api/v1${buildPath(api.backups.stage.path, { burrow: slug })}`,
    headers: { cookie },
    payload: { fileName: 'settings.wbk', size: bytes.length },
  });
  expect(staged.statusCode).toBe(201);
  const uploadId = (staged.json() as { upload: BackupUploadView }).upload.id;
  await uploadBackup(server.services, slug, cookie, uploadId, bytes);
  const restored = await server.api.inject({
    method: 'POST',
    url: `/api/v1${buildPath(api.backups.restore.path, { burrow: slug, stagedBackupId: uploadId })}`,
    headers: { cookie },
    payload: { password: PASSWORD, categories: ['settings'], onDifferent: 'replace' },
  });
  expect(restored.statusCode).toBe(201);
  await backupsFor(server.services).settle();
}

describe('burrow purpose and accent (unified-app.md)', () => {
  it('sets owner-only purpose, logs Keys event on LAN change, enables Finance idempotently, and preserves custom accent', async () => {
    const path = buildPath(api.burrows.setPurpose.path, b);

    // 1. Assistant cannot call burrows.setPurpose via HTTP or directly through the command pipeline.
    const { token: agentToken } = await agentTokenFor(t.services, t.burrowId, IDS.dusty, IDS.billing);
    const agentAttempt = await t.api.inject({
      method: 'PUT',
      url: `/api/v1${path}`,
      headers: { authorization: `Bearer ${agentToken}` },
      payload: { purpose: 'finance', applyDefaults: true },
    });
    expect(agentAttempt.statusCode).toBe(401);
    const blocked = await t.services.pipeline.commit(
      setBurrowPurpose,
      { purpose: 'finance', applyDefaults: true },
      { burrowId: t.burrowId, actorId: IDS.dusty },
    );
    expect(blocked).toMatchObject({ status: 'blocked', keyNeeded: { id: 'burrow.manage' } });

    // 2. Invited member (even with `work` access) cannot call burrows.setPurpose.
    const memberId = await addTestMember(t, 'Noor', 'work', IDS.mara);
    const memberAttempt = await callAs(t, memberId, 'PUT', path, {
      purpose: 'helpdesk',
      applyDefaults: true,
    });
    expect(memberAttempt.status).toBe(403);

    // 3. `burrows.update` cannot mutate purpose or accent.
    const patchRes = await callAs(t, IDS.mara, 'PATCH', buildPath(api.burrows.update.path, b), {
      name: 'Burrow HQ',
      purpose: 'finance',
      accent: 'teal',
    });
    expect(patchRes.status).toBe(200);
    const [afterPatch] = await t.services.db.select().from(burrows).where(eq(burrows.id, t.burrowId));
    expect(afterPatch?.purpose).toBeNull();
    expect(afterPatch?.accent).toBeNull();

    // 4. Owner sets purpose to `finance` with `applyDefaults: true`: disables LAN reach with Keys event and enables Finance.
    const toFinance = await callAs(t, IDS.mara, 'PUT', path, { purpose: 'finance', applyDefaults: true });
    expect(toFinance.status).toBe(200);
    expect(toFinance.body.burrow).toMatchObject({
      purpose: 'finance',
      accent: 'teal',
      agentsReachLan: false,
    });

    const lanEvents = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'burrow.agents_lan_changed')));
    expect(lanEvents).toHaveLength(1);
    expect(lanEvents[0]).toMatchObject({
      kind: 'Keys',
      actorId: IDS.mara,
      payload: { agentsReachLan: false },
    });

    const [finRow] = await t.services.db
      .select()
      .from(financeModule)
      .where(eq(financeModule.burrowId, t.burrowId));
    expect(finRow?.enabled).toBe(true);
    const finEvents = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'finance.enabled')));
    expect(finEvents).toHaveLength(1);

    // 5. Re-applying finance defaults is a no-op and does NOT emit a duplicate finance.enabled event.
    const repeat = await callAs(t, IDS.mara, 'PUT', path, { purpose: 'finance', applyDefaults: true });
    expect(repeat.status).toBe(200);
    expect(repeat.body.eventId).toBeNull();
    const finEventsAfter = await t.services.db
      .select()
      .from(events)
      .where(and(eq(events.burrowId, t.burrowId), eq(events.type, 'finance.enabled')));
    expect(finEventsAfter).toHaveLength(1);

    // 6. Custom accent is preserved when switching purpose without explicitly passing accent.
    const customAccent = await callAs(t, IDS.mara, 'PUT', path, { purpose: 'finance', accent: 'purple' });
    expect(customAccent.status).toBe(200);
    expect(customAccent.body.burrow).toMatchObject({ purpose: 'finance', accent: 'purple' });

    const switchKeepCustom = await callAs(t, IDS.mara, 'PUT', path, { purpose: 'helpdesk' });
    expect(switchKeepCustom.status).toBe(200);
    expect(switchKeepCustom.body.burrow).toMatchObject({ purpose: 'helpdesk', accent: 'purple' });

    // Switching back to the purpose's default accent allows the next purpose change to adopt the new default.
    await callAs(t, IDS.mara, 'PUT', path, { purpose: 'helpdesk', accent: 'amber' });
    const switchAdoptDefault = await callAs(t, IDS.mara, 'PUT', path, {
      purpose: 'home',
      applyDefaults: true,
    });
    expect(switchAdoptDefault.status).toBe(200);
    expect(switchAdoptDefault.body.burrow).toMatchObject({
      purpose: 'home',
      accent: 'green',
      agentsReachLan: true,
    });
  });

  it('applies Finance defaults on burrows.create and round-trips non-null and null purpose/accent through backup restore', async () => {
    const accountId = newId('account');
    await fresh.services.db.insert(accounts).values({
      id: accountId,
      email: 'mara@burrowhq.example',
      name: 'Mara Okafor',
      createdAt: fresh.services.clock(),
    });
    const created = await createBurrow(fresh.services, accountId, 'Bookkeeping', {
      purpose: 'finance',
      timeZone: 'Europe/Amsterdam',
    });
    const [createdRow] = await fresh.services.db
      .select()
      .from(burrows)
      .where(eq(burrows.id, created.burrowId));
    expect(createdRow).toMatchObject({
      purpose: 'finance',
      accent: 'teal',
      agentsReachLan: false,
    });
    const [finRow] = await fresh.services.db
      .select()
      .from(financeModule)
      .where(eq(financeModule.burrowId, created.burrowId));
    expect(finRow?.enabled).toBe(true);

    // Set `t` to purpose='home', accent='green', back up, and restore onto `fresh` with replace.
    await callAs(t, IDS.mara, 'PUT', buildPath(api.burrows.setPurpose.path, b), {
      purpose: 'home',
      accent: 'green',
    });
    const homeBytes = await exportSettingsBackup(t, IDS.mara, 'burrow-hq');
    const slug = createdRow?.slug ?? '';
    expect(slug).toBeTruthy();
    await restoreSettingsBackup(fresh, created.principalId, slug, homeBytes);
    const [restoredHome] = await fresh.services.db
      .select()
      .from(burrows)
      .where(eq(burrows.id, created.burrowId));
    expect(restoredHome).toMatchObject({ purpose: 'home', accent: 'green' });

    // Now clear purpose & accent on `t` to explicit null, back up, and verify restore resets `fresh` to null.
    await t.services.db
      .update(burrows)
      .set({ purpose: null, accent: null })
      .where(eq(burrows.id, t.burrowId));
    const nullBytes = await exportSettingsBackup(t, IDS.mara, 'burrow-hq');
    await restoreSettingsBackup(fresh, created.principalId, slug, nullBytes);
    const [restoredNull] = await fresh.services.db
      .select()
      .from(burrows)
      .where(eq(burrows.id, created.burrowId));
    expect(restoredNull).toMatchObject({ purpose: null, accent: null });
  });
});
