/** The app, support and the assistant see the same evidence, including gaps in recent readings. */
import { type InfrastructureView, infrastructureRisks } from '@whombat/core';
import { changeWindowOf } from '../care/window';
import type { BurrowRow } from '../commit/types';
import { withFollowUps } from '../recurring/follow';
import { recurringProblems } from '../recurring/patterns';
import type { Services } from '../services';
import { infrastructureGraph } from './graph';

export async function infrastructureView(services: Services, burrow: BurrowRow): Promise<InfrastructureView> {
  const reading = infrastructureGraph(services, burrow.id);
  const [graph, problems] = await Promise.all([
    reading,
    recurringProblems(services, burrow.id, reading).then((rows) => withFollowUps(services, burrow.id, rows)),
  ]);
  return {
    ...graph,
    problems,
    risks: infrastructureRisks(graph),
    changeWindow: changeWindowOf(burrow),
    timeZone: burrow.timeZone,
  };
}
