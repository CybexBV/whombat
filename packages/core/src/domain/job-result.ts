/**
 * The result of a job handed to T3 Code, as a message in the thread it was handed over from (Whombat t3code.md
 * T3-55…T3-61; app job-result.md): the message's text is T3 Code's own report, as it wrote it, and `Message.jobResult`
 * carries the facts the box knows (how the tests went, what changed, how long it took, on which AI) and the answers the
 * person sent to what the report left for them. An app that doesn't know the field shows the report as an ordinary
 * message.
 */
import { z } from 'zod';
import { AttachmentId } from '../ids.js';
import { Count, Timestamp } from './common.js';
import { DeployEnvironmentName, DeployUrl } from './deployment.js';
import { HandoffOutcome, HandoffPullRequest } from './handoff.js';

/** The longest report a result message keeps (the rest is in T3 Code): well inside a message's own limit. */
export const JOB_REPORT_MAX = 24_000;
/** At most this many points of a report can be answered in one sending, and at most this many sendings are kept. */
export const JOB_RESULT_POINTS_MAX = 20;
export const JOB_RESULT_SENDS_MAX = 10;

/**
 * The step a job shows while its thread's council reviews what it wasn't sure about (`Handoff.steps`): the apps show
 * the council's faces on the job's line for it.
 */
export const HANDOFF_COUNCIL_STEP = 'the council is reviewing';

/**
 * The person's answer to one point the report left for them: the point's number and title as the report gave them, and
 * the choice they marked, their own words, or both.
 */
export const JobResultAnswer = z
  .object({
    point: z.number().int().min(1).max(99),
    title: z.string().trim().min(1).max(300),
    choice: z.string().trim().min(1).max(200).nullable(),
    words: z.string().trim().min(1).max(2000).nullable(),
  })
  .refine((a) => a.choice !== null || a.words !== null, { message: 'An answer needs a choice or words.' });
export type JobResultAnswer = z.infer<typeof JobResultAnswer>;

/** Answers the person sent together: T3 Code carries them out in one run. */
export const JobResultSend = z.object({
  at: Timestamp,
  answers: z.array(JobResultAnswer).min(1).max(JOB_RESULT_POINTS_MAX),
  /** When the run that carried them out ended; null while T3 Code works on them. */
  doneAt: Timestamp.nullable(),
  /** How that run ended; null while it works. */
  outcome: HandoffOutcome.nullable(),
});
export type JobResultSend = z.infer<typeof JobResultSend>;

/** At most this many screens a job shows pictures of: two files each stay inside a message's ten. */
export const JOB_PICTURES_MAX = 4;
/** A screen's name, in characters. */
export const JOB_PICTURE_NAME_MAX = 60;

/** One screen the job changed: what it shows and its pictures, files of the message. No `beforeId`: it is new. */
export const JobPicture = z.object({
  name: z.string().trim().min(1).max(JOB_PICTURE_NAME_MAX),
  beforeId: AttachmentId.nullable(),
  afterId: AttachmentId,
});
export type JobPicture = z.infer<typeof JobPicture>;

export const JobResult = z.object({
  /** The T3 Code thread that did the job: its hand-over's id. */
  handoffId: z.string().min(1).max(300),
  /** How the run the report is of ended. */
  outcome: HandoffOutcome,
  endedAt: Timestamp,
  /** How its last tests went; null when the box read none. */
  tests: z.enum(['passed', 'failed']).nullable(),
  /** What its pull request changes; null without one. */
  changes: z.object({ files: Count, additions: Count, deletions: Count }).nullable(),
  pullRequest: HandoffPullRequest.nullable(),
  durationMs: Count.nullable(),
  /** The AI program and model it ran on (“Claude · claude-opus-5-5”). */
  program: z.string().max(80).nullable(),
  /** Where its work was put live after it ended, once the agent recorded that deploy; absent before. */
  live: z
    .object({
      environment: DeployEnvironmentName,
      url: DeployUrl.nullable(),
      at: Timestamp,
    })
    .nullable()
    .optional(),
  /** The thread's page in T3 Code. */
  url: z.string().max(2000).nullable(),
  /** The report was longer than `JOB_REPORT_MAX`: the message keeps its start. */
  cut: z.boolean(),
  /** The screens it changed, in the order T3 Code sent them; absent without pictures. */
  pictures: z.array(JobPicture).max(JOB_PICTURES_MAX).optional(),
  /** What the person answered to the report's open points, oldest first. */
  sends: z.array(JobResultSend).max(JOB_RESULT_SENDS_MAX),
});
export type JobResult = z.infer<typeof JobResult>;

/** `messages.jobAnswers`: the answers the person marked on a result message, sent together. */
export const JobAnswersBody = z.object({
  answers: z.array(JobResultAnswer).min(1).max(JOB_RESULT_POINTS_MAX),
});
export type JobAnswersBody = z.infer<typeof JobAnswersBody>;

/** The line a thread's brief carries once it was told how to write its report: never told twice. */
export const JOB_REPORT_MARK = 'How to write your last message';

/**
 * The exact last line T3 Code writes when it ends a turn only to wait for work that still runs. Whombat then holds that
 * end back: the job isn't over, and the line is nothing for the person's chat.
 */
export const JOB_WAITS_MARKER = '[whombat: still at work]';

/**
 * What a T3 Code thread started from a person's chat is told about its last message: it is written for the person, in a
 * shape the apps lay out (`jobReport`, `@whombat/client`), short enough to show without anything to open. The numbers
 * become a chart Whombat draws. Every heading is optional; a short answer has none.
 */
export const JOB_REPORT_LINES: readonly string[] = [
  `${JOB_REPORT_MARK}: when all the work is done, your last message is shown to the person in their chat as the result of this job. Write it for them, not for another agent, in plain words someone who doesn’t read code understands, and keep it short: no file paths, function names, commit ids or commands outside “Technical detail”. A short answer needs no headings. For a job that changed things use this shape, leaving out any section with nothing in it:`,
  '',
  '<Start with what improved for the person, in plain words, and say honestly what improved least or missed their goal. Say where the change is available or what blocks it. At most two short sentences. Even after a fix or deployment, cover the original task.>',
  '',
  '## Before and after: <what it measures, such as How long you wait>',
  'Goal: <only when the person gave one, such as 80% less>',
  '- <what the person notices, in a few words>: <before> -> <after>',
  '',
  '## What changed',
  '- **<Area>:** <what is different for the person now, in one short sentence>',
  '',
  '## Left for you',
  '1. **<The question in a few words?>** <what it is about, in one or two sentences>',
  '   - Advice: <what you or the council advise, and why>',
  '   - Choices: <the first choice, in a few words> | <the second choice, in a few words>',
  '',
  '## Technical detail',
  '<what you and the council decided and why, how you measured, files, commands, checks and whatever else only a developer needs>',
  '',
  'Whombat draws “Before and after” as a chart, so use it for everything you measured before and after: speed, memory, size, cost, counts. At most six lines, what the person notices most first, always with what got worse or hardly moved. Each line has one number with its unit on both sides, like `- Find a flight number: 1.3 s -> 0.02 s`; add (higher is better) where that is so. Only numbers you measured; how you measured goes in one short sentence under the lines. Numbers followed over time go under “## Over time: <what>”, one `- <day or moment>: <number and unit>` per line, oldest first. Keep “What changed” to five lines. Put a choice of yours that the person may want to undo under “Left for you”.',
  '',
  `Don’t write the report before the work is over: when you end a turn to wait for tests, a deploy or other work that still runs, say in one line what you wait for, with ${JOB_WAITS_MARKER} alone as the very last line, and write the report in the message that ends the job. When the person answers what you left for them, carry it out and write the whole report again, updated.`,
];

/** What a later message to such a thread repeats: its brief may be long ago, and this report is for the person too. */
export const JOB_REPORT_AGAIN = `Your last message goes to the person in their chat again: write it for them as you were asked at the start of this thread (at most two plain sentences on what it means for them, then only the sections with something new). Commit ids, paths, addresses, commands and checks go under “## Technical detail”. When you end a turn only to wait for something, say so in one line with ${JOB_WAITS_MARKER} alone as the last line.`;

/**
 * The message T3 Code gets when the person sends their answers: each point by its number and title with what they
 * chose or wrote, then what to do with them.
 */
export function jobAnswersMessage(answers: readonly JobResultAnswer[]): string {
  const said = (a: JobResultAnswer) =>
    a.choice !== null && a.words !== null ? `${a.choice}. ${a.words}` : (a.choice ?? a.words ?? '');
  return [
    'My answers to what you left for me:',
    ...[...answers].sort((a, b) => a.point - b.point).map((a) => `${a.point}. ${a.title}: ${said(a)}`),
    '',
    'Carry these out in one go and keep the tests passing. Leave the points I didn’t answer open. Then write your whole report again, updated, in the same shape as before: what I answered moves to what changed or what was decided, and “Left for you” keeps only what is still open.',
  ].join('\n');
}
