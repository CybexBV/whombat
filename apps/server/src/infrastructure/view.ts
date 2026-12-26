/** The app, support and the assistant see the same evidence, including gaps in recent readings. */
import type { InfrastructureView } from '@whombat/core';
import { changeWindowOf } from '../care/window';
import type { BurrowRow } from '../commit/types';
import { withFollowUps } from '../recurring/follow';
import { recurringProblems } from '../recurring/patterns';
import type { Services } from '../services';
import { infrastructureGraph } from './graph';

export async function infrastructureView(services: Services, burrow: BurrowRow): Promise<InfrastructureView> {
  const [graph, problems] = await Promise.all([
    infrastructureGraph(services, burrow.id),
    recurringProblems(services, burrow.id).then((rows) => withFollowUps(services, burrow.id, rows)),
  ]);
  return { ...graph, problems, changeWindow: changeWindowOf(burrow), timeZone: burrow.timeZone };
}
