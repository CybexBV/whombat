/**
 * The tracker report on a run's page (docs/decisions/report-trackers.md AP-1024…AP-1026; contracts 0.69, CT-325;
 * Whombat TA-14, TA-15): how the report reads — its heading, where it comes from, its tags, the reporter, the
 * conversation — what a person may send to the reporter (a reply, a status, both), when that can't go yet, the
 * request id a retry reuses so the tracker replays it instead of emailing twice, what the customer got and the
 * `tracker_decision` step's outcome. The write-back and reply steps' outcomes, where the report's fix is and the lines
 * that name the tracker (its driver's words, `trackerItemText`) are the words the phone says too: `@whombat/client`'s.
 * Pure, so the rules are tested without a screen. Everything the customer wrote is plain text.
 */
import { decisionWaiting, trackerItemText } from '@whombat/client';
import {
  type AutomationRun,
  TRACKER_REPLY_MAX,
  type TrackerFixView,
  type TrackerItemMessage,
  type TrackerItemView,
  TrackerUpdateStatus,
  type TrackerWords,
  trackerAssessmentLabels,
  trackerFindingLabel,
  trackerPriorityLabels,
  trackerStatusLabel,
} from '@whombat/core';
import { formatLocaleNumber } from '@whombat/core/i18n';
import { TRACKER_STATUS_LABELS } from '../../i18n/clientWords';
import { liveT, liveText } from '../../i18n/live';
import { currentLocale } from '../../i18n/provider';

/** The report's own words, in the page's language; the lines that name the tracker are `trackerItemText`'s. */
export const TRACKER_TEXT = liveText({
  section: 'trackerItem.section',
  retry: 'trackerItem.retry',
  reporter: 'trackerItem.reporter',
  filed: 'trackerItem.filed',
  happened: 'trackerItem.happened',
  expected: 'trackerItem.expected',
  screenshot: 'trackerItem.screenshot',
  conversation: 'trackerItem.conversation',
  fix: 'trackerItem.fix',
  nothingWritten: 'trackerItem.nothingWritten',
  noReplies: 'trackerItem.noReplies',
  notGiven: 'trackerItem.notGiven',
  enlarge: 'trackerItem.enlarge',
  screenshotAlt: 'trackerItem.screenshotAlt',
  reply: 'trackerItem.reply',
  setStatus: 'trackerItem.setStatus',
  replyTitle: 'trackerItem.replyTitle',
  statusTitle: 'trackerItem.statusTitle',
  replyLabel: 'trackerItem.replyLabel',
  replyPlaceholder: 'trackerItem.replyPlaceholder',
  alsoStatus: 'trackerItem.alsoStatus',
  statusLabel: 'trackerItem.statusLabel',
  statusReplyHint: 'trackerItem.statusReplyHint',
  cancel: 'trackerItem.cancel',
  sendReply: 'trackerItem.sendReply',
  sendStatus: 'trackerItem.sendStatus',
  unreachable: 'trackerItem.unreachable',
});

/** “#15 · The rollout never finishes”. */
export const reportHeading = (r: Pick<TrackerItemView, 'number' | 'title'>): string =>
  `#${r.number} · ${r.title}`;

/** `production` → “Production”; whatever else the tracker says, capitalised. */
export function environmentLabel(environment: string): string {
  const text = environment.replace(/_/g, ' ').trim();
  return text ? `${text[0]?.toUpperCase()}${text.slice(1)}` : environment;
}

/** “Acme Desk dev · HollowMere College · Production”: the organization and environment when the tracker names them. */
export function reportPlace(r: Pick<TrackerItemView, 'connection' | 'organization' | 'environment'>): string {
  return [
    r.connection,
    ...(r.organization ? [r.organization] : []),
    ...(r.environment ? [environmentLabel(r.environment)] : []),
  ].join(' · ');
}

/** The report's tags: what it is (first, in ink), its status, its priority and the tracker's assessment when set. */
export function reportTags(
  r: Pick<TrackerItemView, 'type' | 'status' | 'priority' | 'assessment'>,
): string[] {
  const TRACKER_PRIORITY_LABELS = trackerPriorityLabels(currentLocale());
  const TRACKER_ASSESSMENT_LABELS = trackerAssessmentLabels(currentLocale());
  const label = (labels: Readonly<Record<string, string>>, value: string) =>
    labels[value] ?? environmentLabel(value);
  return [
    r.type === 'finding'
      ? trackerFindingLabel(currentLocale())
      : liveT(r.type === 'bug' ? 'actionText.tracker.bug' : 'actionText.tracker.feature'),
    trackerStatusLabel(r.status),
    ...(r.priority
      ? [liveT('actionText.tracker.priority', { priority: label(TRACKER_PRIORITY_LABELS, r.priority) })]
      : []),
    ...(r.assessment ? [label(TRACKER_ASSESSMENT_LABELS, r.assessment)] : []),
  ];
}

/** “Anna de Vries · anna@hollowmere.example”, either alone, else “Not given” (people only: agents never see it). */
export function reporterLine(reporter: TrackerItemView['reporter']): string {
  const parts = [reporter.name?.trim(), reporter.email?.trim()].filter((p): p is string => !!p);
  return parts.length ? parts.join(' · ') : TRACKER_TEXT.notGiven;
}

/** Who wrote a message of the conversation, as the tracker shows it: “The reporter”, or its team (“Acme team”). */
export const authorLabel = (author: TrackerItemMessage['author'], words: TrackerWords): string =>
  author === 'reporter' ? liveT('actionText.tracker.reporter') : trackerItemText(words).teamAuthor;

/** “Released in console 0.1.132.” when the tracker recorded the fix's release. */
export const releaseLine = (release: NonNullable<TrackerItemView['release']>): string =>
  liveT('actionText.tracker.released', { component: release.component, version: release.version });

/** The run started from a tracker's report: its page shows the report (TA-14). */
export const fromTrackerItem = (run: Pick<AutomationRun, 'trigger'>): boolean =>
  run.trigger.kind === 'tracker';

/* Sending to the reporter (TA-15) ----------------------------------------------------------------------------- */

/** The statuses a person sets, in the tracker vocabulary's order and words (never `available`, `new`, `confirmed`, `duplicate`). */
export const STATUS_CHOICES: readonly { id: TrackerUpdateStatus; readonly label: string }[] =
  TrackerUpdateStatus.options.map((id) => ({
    id,
    get label() {
      return TRACKER_STATUS_LABELS[id] ?? id;
    },
  }));

export type UpdateMode = 'reply' | 'status';

/** What the modal holds: a reply, a status ('' none chosen), or both. */
export interface UpdateDraft {
  mode: UpdateMode;
  message: string;
  status: TrackerUpdateStatus | '';
}

/** What goes to `tracker.update` besides the request id: the reply trimmed, the status when chosen. */
export function updateBody(draft: UpdateDraft): { message?: string; status?: TrackerUpdateStatus } {
  const message = draft.message.trim();
  return { ...(message ? { message } : {}), ...(draft.status ? { status: draft.status } : {}) };
}

/** Why it can't be sent yet, in the modal's words; null: it can. `current` is the report's status now. */
export function updateProblem(draft: UpdateDraft, current: string): string | null {
  const body = updateBody(draft);
  if (draft.message.length > TRACKER_REPLY_MAX)
    return liveT('actionText.tracker.replyMax', {
      max: formatLocaleNumber(TRACKER_REPLY_MAX, currentLocale()),
    });
  if (draft.mode === 'reply') {
    if (!body.message) return liveT('actionText.tracker.writeReply');
    return null;
  }
  if (!body.status) return liveT('actionText.tracker.chooseStatus');
  if (body.status === 'not_planned' && !body.message) return liveT('actionText.tracker.whyNotPlanned');
  if (body.status === current && !body.message)
    return liveT('actionText.tracker.already', { status: trackerStatusLabel(current) });
  return null;
}

/** The request id of one submission, and what it sent (`message` and `status`, as JSON). */
export interface UpdateRequest {
  id: string;
  key: string;
}

/**
 * The request id to send (AP-1025): a retry of the same reply and status after a lost or refused answer reuses the last
 * one, so the tracker replays it and the reporter is emailed once; anything changed is a new submission with a new id.
 * After a success the modal forgets it (`null`), so the next one is new too.
 */
export function nextRequest(
  previous: UpdateRequest | null,
  body: ReturnType<typeof updateBody>,
  make: () => string,
): UpdateRequest {
  const key = JSON.stringify([body.message ?? null, body.status ?? null]);
  return previous?.key === key ? previous : { id: make(), key };
}

/** The toast once the tracker has it: “Sent to the reporter, and set to In progress.”, “Set to Closed.”. */
export function updateDoneText(body: ReturnType<typeof updateBody>): string {
  const status = body.status ? trackerStatusLabel(body.status) : null;
  if (body.message && status) return liveT('actionText.tracker.sentAndSet', { status });
  if (body.message) return liveT('actionText.tracker.sent');
  return liveT('actionText.tracker.set', { status: status ?? liveT('actionText.tracker.it') });
}

/* Replying to the customer (0.75, TA-27) ------------------------------------------------------------------------- */

/** What the customer got (AP-1110): the step's `message` as the tracker sent it, signature included; null when nothing went. */
export function trackerReplySent(output: Record<string, unknown>): string | null {
  if (output.sent !== true || typeof output.message !== 'string') return null;
  return output.message.trim() || null;
}

/* A feature request put to the person (3.12) -------------------------------------------------------------------- */

/**
 * A `tracker_decision` step's outcome: the server keeps the step's state in its words in `inputSummary` —
 * “Asked you about feature request #21” while it waits (then where to answer), “Approved by John · Planned”, “Declined by
 * John · “It only helps one customer.”” or “John asked the customer · “…”” once decided, why it was skipped (“Not a
 * feature request.”, “A newer assessment of this report replaced it.”) — said once, as a sentence. Null without one.
 */
export function trackerDecisionOutcome(step: { state: string; inputSummary: string }): string | null {
  const said = step.inputSummary.trim();
  if (!said) return null;
  // A sentence ends with its stop; one that ends in a quote (the person's own words) has it inside.
  const sentence = /[\p{L}\p{N}]$/u.test(said) ? `${said}.` : said;
  return step.state === 'waiting' ? `${sentence} ${decisionWaiting(currentLocale())}` : sentence;
}

/* The report's fix (0.75, TA-29…TA-33) ---------------------------------------------------------------------------- */

/** The pull request's address when it is GitHub's own (`https://`), for the line's link; null otherwise. */
export function fixPullRequestUrl(fix: Pick<TrackerFixView, 'prUrl'>): string | null {
  return fix.prUrl?.startsWith('https://') ? fix.prUrl : null;
}
