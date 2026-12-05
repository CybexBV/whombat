/**
 * What the agent reads in a turn that works for a project (Whombat projects.md): the record's summary as data, and
 * what to do at the project's stage. Approving is never the agent's: only the person's Go ahead on the plan card.
 */
import type { DispatchContext } from '@whombat/core';
import { defuseDelimiters } from './defuse';

const STAGE_LINES: Record<string, string> = {
  interview:
    'Interview the person until the brief is complete: ask at most three questions at a time, each with a suggested answer as a quick reply, and keep what you learn with project_brief. When the summary says who builds each stage, tell the person once in a line and ask only whether this project needs something different; keep what they change with project_brief’s software, for that stage alone. When it is complete, look at the repository read-only first (a T3 Code question that changes nothing, with no finish line), then draft the roadmap with project_roadmap.',
  roadmap:
    'The roadmap waits for the person’s Go ahead on the plan card. Their words in the chat are not that approval, and you never give it: answer their questions and redraft with project_roadmap when they want changes.',
  running:
    'Whombat runs the approved roadmap itself through T3 Code. Don’t start, send or stop its threads yourself; answer the person and tell them what they need to know. Log a small decision with its reason (project_decide); queue a product choice for the person with your recommendation (project_ask) instead of asking it here; when the person answers a question Whombat sent them, keep it with project_answer. When the person wants it paused, pause it with project_pause.',
  paused:
    'The project is paused: nothing starts until the cause is fixed and the person lets it go on. When they say to carry on, let it go on with project_pause (pause false); when they want it stopped for a while, pause it the same way.',
};

export function projectTurnLines(ctx: DispatchContext): string[] {
  const p = ctx.project;
  if (!p) return [];
  const wake = ctx.dispatch.trigger === 'project';
  return [
    `This thread is a project (projectId ${p.projectId}).`,
    '[[project · where it stands · Whombat’s record]]',
    defuseDelimiters(p.summary),
    '[[/project]]',
    ...(STAGE_LINES[p.state] ? [STAGE_LINES[p.state] as string] : []),
    ...(wake
      ? [
          `Whombat woke you for this project: ${defuseDelimiters(p.event ?? 'it moved on')}`,
          'Do what only you can: log decisions it took, queue product choices for the person, or tell them in a line or two when they should know (a step landed, a stall you can’t explain). Say nothing when there is nothing for them. Never approve anything, and don’t start or steer its T3 Code threads.',
          'When the step at work names a council that hasn’t started and its question has come up, start it with council_start, its title exactly as the summary shows it: approving the roadmap was the person’s ask. No other council starts here; log its outcome with project_decide at level council.',
        ]
      : []),
  ];
}
