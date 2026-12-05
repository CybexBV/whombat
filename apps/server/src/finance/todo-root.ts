/**
 * To do through the runtime's root socket (`managed/root-socket.ts`): the list exactly as the owner's newest app reads
 * it, so support can see what a statement or a reading put in To do without asking the owner to look. Reads only.
 */
import { FinanceTodoQuery } from '@whombat/core';
import { SESSION_PROTOCOL } from '@whombat/protocol/session';
import { eq } from 'drizzle-orm';
import { burrows } from '../db/schema/index';
import type { Services } from '../services';
import { dayIn } from './dates';
import { financeEnabled } from './module';
import { financeTodo } from './todo';

type Answer = { status: number; body: unknown };

const OFF: Answer = {
  status: 409,
  body: { error: { code: 'finance_off', message: 'Finance is off on this box.' } },
};

/** `GET /finance/todo?…`: To do's own query (`administrationId`, `staging`, `group`, `only`, `limit`, `cursor`). */
export async function todoRootAnswer(
  services: Services,
  method: string,
  params: URLSearchParams,
  burrowId: () => Promise<string>,
): Promise<Answer> {
  if (method !== 'GET')
    return { status: 405, body: { error: { code: 'method_not_allowed', message: 'GET.' } } };
  const asked = Object.fromEntries([...params].filter(([k]) => k !== 'burrowId'));
  const query = FinanceTodoQuery.safeParse(asked);
  if (!query.success) {
    return { status: 400, body: { error: { code: 'bad_request', message: query.error.issues[0]?.message } } };
  }
  const id = await burrowId();
  const [burrow] = await services.db
    .select({ timeZone: burrows.timeZone })
    .from(burrows)
    .where(eq(burrows.id, id));
  if (!burrow) return { status: 404, body: { error: { code: 'not_found', message: 'No such burrow.' } } };
  // As the app's read: nothing of Finance while it is off, also when it is switched off during the read.
  if (!(await financeEnabled(services.db, id))) return OFF;
  const now = services.clock();
  const list = await financeTodo(
    services.db,
    id,
    query.data,
    SESSION_PROTOCOL.minor,
    await services.newerAutomations.financeRolesReady(),
    dayIn(now, burrow.timeZone),
    now,
  );
  if (!(await financeEnabled(services.db, id))) return OFF;
  return { status: 200, body: list };
}
