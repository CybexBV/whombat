/**
 * The reviewers a coding job has under Settings → Software development (docs/decisions/software-development.md): the
 * job's own thread starts them in T3 Code once its change is ready, each a thread of its own that only reads, the way a
 * council's lead starts its seats. Whombat writes who they are, at which effort, and the rule they keep into the brief.
 *
 * - Must agree: it lands only when every reviewer passes; a failing round is fixed and reviewed again, at most three
 *   rounds, then the thread stops with what is open and the person is asked.
 * - Otherwise: one round, and the builder takes the points that hold up before it finishes.
 */
import {
  kindSetupOf,
  type SoftwareKindSetup,
  type SoftwareModel,
  type SoftwareSetup,
  type WorkKind,
} from '@whombat/core';
import { PLAN_WAIT_MARKER } from '../t3code/brief';
import { evidenceLine } from '../t3code/review-evidence';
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

type Group = readonly { workKind: WorkKind | null }[];
const keyOf = (m: SoftwareModel) => m.provider + '/' + m.model;

function reviewersFor(kinds: readonly SoftwareKindSetup[]) {
  const required = new Map<string, SoftwareModel>();
  const advisory = new Map<string, SoftwareModel>();
  for (const k of kinds)
    for (const m of k.reviewers) {
      const key = keyOf(m);
      if (k.mustAgree) {
        required.set(key, m);
        advisory.delete(key);
      } else if (!required.has(key)) advisory.set(key, m);
    }
  return { required: [...required.values()], advisory: [...advisory.values()] };
}
const groupKinds = (software: SoftwareSetup, group: Group) =>
  group.flatMap((t) => (t.workKind ? [kindSetupOf(software, t.workKind)] : []));

export function requiredReviewsFor(software: SoftwareSetup, group: Group): string[] {
  return reviewersFor(groupKinds(software, group)).required.map(keyOf);
}

export function groupReviewLines(software: SoftwareSetup, group: Group, caps: T3Caps | null) {
  return jobReviews(groupKinds(software, group), caps);
}

const START =
  'start one reviewer per model below with delegate_task (role "review", mode "async", isolation "shared" so each sees your checkout as it is), with exactly this target, titled “Review · <the model’s name> · <round>”:';

function jobReviews(kinds: readonly SoftwareKindSetup[], caps: T3Caps | null): string | null {
  const { required, advisory } = reviewersFor(kinds);
  const must = reviewSeats(required, caps);
  const requiredSeats = must.left.length ? reviewSeats(required, null).seats : must.seats;
  const other = reviewSeats(advisory, caps);
  if (!required.length && !other.seats.length) return null;
  const lines = [REVIEWERS_MARK];
  if (must.left.length) {
    lines.push(
      `Required reviewers unavailable: ${must.left.join(', ')}. Stop before changing, pushing or landing anything. Tell the person who is missing and wait for them. End with ${PLAN_WAIT_MARKER} alone on the last line.`,
    );
    lines.push('When the person asks you to retry, use the same required reviewers. Never skip them.');
  }
  lines.push(
    `When the change is ready, before opening a pull request, merging or landing anything, ${START}`,
  );
  if (other.seats.length)
    lines.push(
      'Advisory reviewers:',
      ...other.seats.map(seatLine),
      'Take their points once and fix what holds up before required review. Only one round. You may go on without an advisory reviewer who can’t run or hasn’t answered in an hour. Say so.',
    );
  if (other.left.length)
    lines.push(`${other.left.join(' and ')} can’t run in T3 Code now. Skip only these advisory reviewers.`);
  if (required.length)
    lines.push(
      'Required reviewers:',
      ...requiredSeats.map(seatLine),
      `Commit the change before required review. Record each verdict against that exact commit. Proceed only when every required reviewer passes it. A new commit needs fresh passes from all required reviewers. Fix failures and repeat with fresh reviewers on the same models. If any required reviewer can’t run, is refused, has no verdict within an hour or still fails after round ${REVIEW_ROUNDS}, do not open, merge or land anything. Say who is missing or what remains and wait for the person, with ${PLAN_WAIT_MARKER} alone on the last line. This stop also applies when the plan was approved in advance.`,
      evidenceLine(required.map(keyOf)),
    );
  lines.push(
    TELL,
    'These reviewers are the person’s standing choice, not a council. Your report says who reviewed and each verdict.',
  );
  return lines.join('\n');
}

export function reviewLines(
  k: SoftwareKindSetup,
  caps: T3Caps | null,
  how: 'job' | 'project',
): string | null {
  if (how === 'job') return jobReviews([k], caps);
  const { seats, left } = reviewSeats(k.reviewers.slice(1), caps);
  if (!seats.length) return null;
  return [
    `${REVIEWERS_MARK} you are the first reviewer; before you give your verdict, ${START}`,
    ...seats.map(seatLine),
    TELL,
    'Your verdict passes only when yours and every one of theirs passes; put their failing points in your list. A reviewer T3 Code refuses, or that hasn’t answered within an hour: go on without it and say so.',
    ...(left.length ? [`${left.join(' and ')} can’t run in T3 Code now. Review without them.`] : []),
  ].join('\n');
}

/** A launch's message with the job's reviewers added once. */
export function withReviewers(message: unknown, lines: string | null): unknown {
  if (!lines || typeof message !== 'string' || !message.trim() || message.trimEnd().endsWith(lines))
    return message;
  return `${message.trimEnd()}\n\n${lines}`;
}
