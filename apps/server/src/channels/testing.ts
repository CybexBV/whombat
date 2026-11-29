/** Test helper: a member the owner invited, with an account of their own, made straight in the database. */
import type { MemberAccess } from '@whombat/core';
import { eq } from 'drizzle-orm';
import { accounts, principals } from '../db/schema/index';
import { insertPerson } from '../domain/members';
import type { TestServer } from '../test/harness';

export async function addTestMember(
  t: TestServer,
  name: string,
  access: MemberAccess,
  invitedById: string,
): Promise<string> {
  const accountId = `acc_${name.toLowerCase()}`;
  const email = `${accountId}@member.whombat.invalid`;
  await t.services.db.insert(accounts).values({ id: accountId, email, name });
  const { result } = await t.services.pipeline.transact(t.burrowId, async (session) =>
    insertPerson(session, {
      burrowId: t.burrowId,
      name,
      email,
      accountId,
      tone: '#a9c3d9',
      createdAt: t.services.clock(),
    }),
  );
  await t.services.db
    .update(principals)
    .set({ memberAccess: access, invitedById })
    .where(eq(principals.id, result));
  return result;
}
