/**
 * The bank link's pilot (docs/decisions/finance.md): until Ponto Connect, a link is the owner's own Ponto integration,
 * which only boxes in the pilot set up. Off on every box; support turns it on (or off again) through the runtime's root
 * socket, as the owner would, and Settings offers a new link only while it is on. Links made already keep reading
 * either way.
 */
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import type { Db, Tx } from '../../db/client';
import { financeModule } from '../../db/schema/index';
import { thePerson } from '../../domain/the-person';
import type { Services } from '../../services';
import { financeCommand, publishFinanceChanged } from '../module';
import { bankLinkReport } from './report';

/** Whether a box is in the bank link's pilot. */
export async function bankLinkPilot(db: Db | Tx, burrowId: string): Promise<boolean> {
  const [row] = await db
    .select({ on: financeModule.bankLinkPilot })
    .from(financeModule)
    .where(eq(financeModule.burrowId, burrowId));
  return row?.on ?? false;
}

export const financeBankLinkPilot = financeCommand({
  name: 'finance_bank_link_pilot',
  schema: z.object({ on: z.boolean() }),
  async apply(tx, ctx, input, { ownerId }) {
    const [row] = await tx
      .update(financeModule)
      .set({ bankLinkPilot: input.on })
      .where(eq(financeModule.burrowId, ctx.burrow.id))
      .returning({ on: financeModule.bankLinkPilot });
    if (!row) throw new Error('finance module missing');
    await ctx.emit({
      type: 'finance.bank_link_pilot',
      kind: 'System',
      text: null,
      where: null,
      payload: { on: input.on },
    });
    publishFinanceChanged(ctx, ownerId, null, ['bank']);
    return { on: row.on };
  },
});

const PilotBody = z.strictObject({ on: z.boolean() });

type Answer = { status: number; body: unknown };
const problem = (status: number, code: string, message: string): Answer => ({
  status,
  body: { error: { code, message } },
});

/**
 * The root socket's bank link paths (`../../managed/root-socket.ts`): `GET /finance/bank-links` the report, and
 * `POST /finance/bank-links/pilot` `{on}` the pilot switch, committed as the owner. The burrow is looked up only for a
 * request the paths answer.
 */
export async function bankLinkRootAnswer(
  services: Services,
  method: string,
  rest: readonly string[],
  burrowOf: () => Promise<string>,
  body: unknown,
): Promise<Answer> {
  if (rest.length === 0) {
    if (method !== 'GET') return problem(405, 'method_not_allowed', 'GET.');
    const burrowId = await burrowOf();
    services.log.info({}, 'root socket: read the bank link’s state');
    const [report, pilot] = await Promise.all([
      bankLinkReport(services.db, burrowId, services.clock()),
      bankLinkPilot(services.db, burrowId),
    ]);
    return { status: 200, body: { pilot, ...report } };
  }
  if (rest.length !== 1 || rest[0] !== 'pilot') return problem(404, 'not_found', 'No such path.');
  if (method !== 'GET' && method !== 'POST') return problem(405, 'method_not_allowed', 'GET or POST.');
  const parsed = method === 'POST' ? PilotBody.safeParse(body) : null;
  if (parsed && !parsed.success) return problem(400, 'bad_request', 'Send {"on": true} or {"on": false}.');
  const burrowId = await burrowOf();
  if (!parsed) {
    services.log.info({}, 'root socket: read the bank link’s pilot switch');
    return { status: 200, body: { on: await bankLinkPilot(services.db, burrowId) } };
  }
  const owner = await thePerson(services.db, burrowId);
  if (!owner) return problem(404, 'not_found', 'This burrow has no owner.');
  const res = await services.pipeline.commit(financeBankLinkPilot, parsed.data, {
    burrowId,
    actorId: owner.id,
  });
  if (res.status !== 'ok') return problem(409, res.status, 'The switch wasn’t changed.');
  services.log.info({ on: res.result.on }, 'root socket: switched the bank link’s pilot');
  return { status: 200, body: res.result };
}
