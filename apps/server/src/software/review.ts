/**
 * The reviewers a coding job has under Settings → Software development (docs/decisions/software-development.md): the
 * job's own thread starts them in T3 Code once its change is ready, each a thread of its own that only reads, the way a
 * council's lead starts its seats. Whombat writes who they are, at which effort, and the rule they keep into the brief.
 *
 * - Must agree: it lands only when every reviewer passes; a failing round is fixed and reviewed again, at most three
 *   rounds, then the thread stops with what is open and the person is asked.
 * - Otherwise: one round, and the builder takes the points that hold up before it finishes.
 */
import type { SoftwareKindSetup, SoftwareModel } from '@whombat/core';
import { PLAN_WAIT_MARKER } from '../t3code/brief';
import { chooseReviewer, modelWords, type T3Caps } from './choose';

/** The line a brief carries once, when the job has reviewers: never added twice. */
export const REVIEWERS_MARK = 'Reviewers from Settings:';

/** The most rounds a job's reviewers get before the person is asked. */
export const REVIEW_ROUNDS = 3;

interface Seat {
  name: string;
  target: Record<string, unknown>;
}

/** Each reviewer as `delegate_task` takes it, and the ones T3 Code can't run now. */
export function reviewSeats(
  reviewers: readonly SoftwareModel[],
  caps: T3Caps | null,
): { seats: Seat[]; left: string[] } {
  const seats: Seat[] = [];
  const left: string[] = [];
  for (const m of reviewers) {
    const ai = chooseReviewer(m, caps);
    if (ai.use === 'model')
      seats.push({
        name: ai.label,
        target: {
          providerInstanceId: ai.selection.instanceId,
          model: ai.selection.model,
          options: Object.fromEntries(ai.selection.options.map((o) => [o.id, o.value])),
        },
      });
    // T3 Code couldn't be asked: name the model as saved and let T3 Code pick its effort.
    else if (ai.use === 'default' && ai.why === 'unknown')
      seats.push({ name: modelWords(m), target: { providerInstanceId: m.provider, model: m.model } });
    else left.push(modelWords(m));
  }
  return { seats, left };
}

const seatLine = (s: Seat) => `- ${s.name}: target ${JSON.stringify(s.target)}`;

const TELL =
  'Tell every reviewer: work on your own; change nothing (reading files, read-only commands and running the app to look at it are fine); run only the few tests you need, never whole suites or full builds; don’t ask questions or delegate. Give each the goal, your checkout’s path and the diff, and ask for the problems that must change, most important first, ending with a line “Verdict: pass” or “Verdict: fail”.';

/**
 * What a job's brief says about its reviewers, or null when the kind has none that can run. `project`: the brief of a
 * project's own review thread, which is the first reviewer and starts the others.
 */
export function reviewLines(
  k: SoftwareKindSetup,
  caps: T3Caps | null,
  how: 'job' | 'project',
): string | null {
  const reviewers = how === 'project' ? k.reviewers.slice(1) : k.reviewers;
  const { seats, left } = reviewSeats(reviewers, caps);
  if (!seats.length) return null;
  const start = `start one reviewer per model below with delegate_task (role "review", mode "async", isolation "shared" so each sees your checkout as it is), with exactly this target, titled “Review · <the model’s name> · <round>”:`;
  const lines =
    how === 'project'
      ? [
          `${REVIEWERS_MARK} you are the first reviewer; before you give your verdict, ${start}`,
          ...seats.map(seatLine),
          TELL,
          'Your verdict passes only when yours and every one of theirs passes; put their failing points in your list. A reviewer T3 Code refuses, or that hasn’t answered within an hour: go on without it and say so.',
        ]
      : [
          `${REVIEWERS_MARK} when your change is ready, before you open a pull request, merge or land anything, ${start}`,
          ...seats.map(seatLine),
          TELL,
          ...(k.mustAgree
            ? [
                `It may go further only when every reviewer’s verdict is pass. When one fails, fix what holds up and start fresh reviewers on the same models for the next round. When one still fails after round ${REVIEW_ROUNDS}, don’t open, merge or land anything: end with what is still open, in plain words for the person, with ${PLAN_WAIT_MARKER} alone (verbatim) as the very last line, and wait for them.`,
              ]
            : [
                'Read their points once, fix what holds up, then go on to your finish line: one round, no second.',
              ]),
          'A reviewer T3 Code refuses, or that hasn’t answered within an hour: go on without it and say so. These reviewers are the person’s standing choice, not a council. Your report says who reviewed and each verdict.',
        ];
  if (left.length)
    lines.push(
      `${left.join(' and ')} can’t run in T3 Code now: the review goes on without ${left.length > 1 ? 'them' : 'it'}.`,
    );
  return lines.join('\n');
}

/** A launch's message with the job's reviewers added once. */
export function withReviewers(message: unknown, lines: string | null): unknown {
  if (!lines || typeof message !== 'string' || !message.trim() || message.includes(REVIEWERS_MARK))
    return message;
  return `${message.trimEnd()}\n\n${lines}`;
}
