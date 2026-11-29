/**
 * The assistant tells its person something in their chat (the DM Chat lives in), as the disk alerts do
 * (`managed/host-disk-alerts.ts`): the power (DK-10) and five wrong PINs on the screen (DK-04).
 */
import { applyContext } from '../commit/pipeline';
import { postMessage } from '../domain/messages';
import { agentContext, personalPlace } from '../guides/place';
import { iso } from '../lib/time';
import { toActor } from '../read/principals';
import type { Services } from '../services';

/** Posts `text` from the person's assistant in their DM, notifying them. False when they have no assistant here. */
export async function tellPerson(
  services: Services,
  burrowId: string,
  personId: string,
  text: string,
): Promise<boolean> {
  const { result } = await services.pipeline.transact(burrowId, async (session) => {
    const where = await personalPlace(session.tx, burrowId, personId);
    if (!where) return false;
    const now = services.clock();
    const ctx = applyContext(session, {
      burrow: where.burrow,
      actor: toActor(where.agent),
      now,
      at: iso(now),
      decision: null,
      requirement: null,
      approvalId: null,
      onBehalfOf: {},
    });
    await postMessage(agentContext(ctx, where.agent), {
      conversation: where.dm,
      text,
      dispatch: false,
      notifyDmPerson: true,
    });
    return true;
  });
  return result;
}
