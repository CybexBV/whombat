/**
 * The engine until nothing moves, for the automation integration tests: passes until one writes nothing, at most
 * `times`. The world's own `settle` always runs all six passes, and each pass reads every active run and automation.
 * A pass that moves anything commits a command or signs an event; when one did neither, the passes after it changed
 * nothing in any of this folder's tests (checked against the runs, steps, events, messages, dispatches, approvals and
 * trigger cursors), so they were most of these files' time.
 */
import type { Pipeline } from '../../commit/pipeline';
import type { AutomationWorld } from '../../test/automations';

const counted = new WeakMap<Pipeline, { writes: number }>();

/** How many transactions `pipeline` has run since it was first counted. */
function writesOf(pipeline: Pipeline): { writes: number } {
  const known = counted.get(pipeline);
  if (known) return known;
  const count = { writes: 0 };
  const transact = pipeline.transact.bind(pipeline);
  // Every pass opens a transaction to scan for triggers; one that signed nothing (no run started, no step moved) only
  // moved the trigger cursor past events that start nothing. Commands always count.
  pipeline.transact = (async (burrowId, fn) => {
    const done = await transact(burrowId, fn);
    if (done.eventIds.length) count.writes++;
    return done;
  }) as Pipeline['transact'];
  const commit = pipeline.commit.bind(pipeline);
  pipeline.commit = ((command, input, options) => {
    count.writes++;
    return commit(command, input, options);
  }) as Pipeline['commit'];
  counted.set(pipeline, count);
  return count;
}

/** Makes `world.settle` stop after the first pass that writes nothing. Call once, next to `useAutomationWorld`. */
export function settleUntilQuiet(world: AutomationWorld): void {
  world.settle = async (times = 6) => {
    for (let i = 0; i < times; i++) {
      // After `restart()` these are new services: count the current ones.
      const count = writesOf(world.services.pipeline);
      const before = count.writes;
      await world.services.automations.tick();
      if (count.writes === before) return;
    }
  };
}
