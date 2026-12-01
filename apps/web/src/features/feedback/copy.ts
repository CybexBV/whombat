/**
 * Whombat Feedback copy for the web app (docs/decisions/feedback.md; not in the mocks): Settings → Feedback and
 * the report details. Outcome and error wording follows the rest of the app (“Couldn’t …”, “Waiting for a person
 * to approve (approval #N).”). Pure.
 */
import {
  ApiError,
  agentFallbackName,
  type CommitResult,
  InvalidRequestError,
  NetworkError,
  problemText,
} from '@whombat/client';
import { FEEDBACK_DROP_TEXT, type FeedbackIntegrationHealth } from '@whombat/core/contracts';
import type {
  FeedbackEvidence,
  FeedbackIntegration,
  FeedbackReproduction,
  FeedbackSeverity,
} from '@whombat/core/domain';
import { liveT, liveText, liveWords } from '../../i18n/live';
import { currentLocale } from '../../i18n/provider';

/**
 * Settings → Feedback's own words in English: the source of `FEEDBACK_TEXT`, which reads each one from the web catalog
 * (`feedbackText.*`) in the page's language. `copy.test.ts` checks the catalog says every one the same.
 */
export const FEEDBACK_TEXT_EN = {
  intro:
    'A form for your website where visitors report bugs and ideas: each one comes to Feedback, where your agent looks into it.',
  integrations: 'INTEGRATIONS',
  newIntegration: 'New integration',
  none: 'No integrations yet. Create one to get the snippet for your website.',
  locked: 'Feedback integrations can’t be set up on this Whombat.',
  loadFailed: 'Couldn’t load feedback integrations. Try again in a moment.',
  open: 'Open',
  /** The integration's chat with the agent (feedback-chat.md AP-1832). */
  openChat: 'Open the chat',
  /** Health's first fact in chat mode: whose chat the reports land in (AP-1832). */
  reportsGoTo: 'Reports go to',
  kicker: 'FEEDBACK INTEGRATION',
  editSettings: 'Edit settings',
  accepting: 'Accepting reports',
  intakeOff: 'Intake off',
  assessmentOn: 'Assessment on',
  assessmentPaused: 'Assessment paused',
  noAgent: 'Not assessed',
  acceptReports: 'Accept reports',
  acceptReportsHint:
    'Off hides the form from your website and refuses new reports. Reports already received keep their state, and queued assessments still run.',
  assessReports: 'Assess new reports',
  assessReportsHint:
    'Paused keeps the form open: new reports are posted and wait until you resume, then they are assessed in turn.',
  assessNoAgent: 'Your agent can’t assess these reports yet. Check its AI in Settings → AI and model.',
  install: 'INSTALL',
  installMethod: 'INSTALLATION METHOD',
  floatingMethod: 'Feedback button (default)',
  customMethod: 'Use my own Feedback button',
  installHint:
    'Choose one method. Replace any existing widget script; don’t add a second script or button. Both methods open the same form, with bug and idea choices inside.',
  basicHint: 'Paste this before </body> on every page that should show the Feedback button.',
  customHint:
    'Use this instead of the default snippet. Reuse your existing button by adding data-whombat-feedback; add the example button only if you don’t have one. No floating button is added.',
  copySnippet: 'Copy snippet',
  copyCsp: 'Copy',
  snippetCopied: 'Snippet copied.',
  cspCopied: 'CSP copied.',
  cspHint: 'If your website sends a Content-Security-Policy, allow this Whombat:',
  health: 'HEALTH',
  settings: 'SETTINGS',
  publicAddress: 'Public address',
  noPublicAddress: 'Not set. Set PUBLIC_URL so websites can reach the form.',
  managedUnavailable:
    'Website feedback isn’t available on a managed Whombat yet. Reports from your website need a public address that only a self-hosted Whombat has today.',
  // A managed Whombat's delivery through the encrypted drop (AP-105, Whombat FD-26). The policy sentence is the
  // runtime's own (`FEEDBACK_DROP_TEXT.policy`, the reason of `appliance.status` policy `feedbackIntake`).
  widgetAddress: 'Widget address',
  delivery: 'Delivery',
  deliveryDrop: FEEDBACK_DROP_TEXT.policy,
  published: 'Site published',
  notPublished: 'Not yet',
  lastCollected: 'Last collected',
  notCollected: 'Nothing yet',
  // The integration pages (docs/decisions/ui-improvements.md AP-400…AP-409).
  back: '← Website feedback',
  status: 'STATUS',
  testReport: 'SEND A TEST REPORT',
  checkReports: 'Check for reports',
  testIntakeOff: 'Accept reports is off, so your website doesn’t show the form. Switch it on first.',
  next: 'Next',
  previous: 'Back',
  cancel: 'Cancel',
  create: 'Create integration',
  done: 'Done',
  created: 'Created. Install it on your website, then send a test report.',
  save: 'Save changes',
  discard: 'Discard',
  unsaved: 'Unsaved changes',
  noChanges: 'No unsaved changes',
  leaveConfirm: 'Leave this page? Your changes to this integration aren’t saved.',
  advanced: 'Privacy and limits',
  advancedHint: 'Optional. What reports keep, and how many a site may send. The defaults suit most sites.',
  steps: 'Setup steps',
  // The navigation trail and reporter sign-in (AP-434, CT-161, CT-162).
  pagesVisited: 'PAGES VISITED',
  pagesVisitedOn: 'Send the last 10 pages',
  pagesVisitedOff: 'Don’t send',
  reporterSignIn: 'REPORTER SIGN-IN',
  reporterSignInOn: 'Let visitors sign in to follow their reports',
  reporterSignInOff: 'Off',
  pagesBefore: 'Pages before reporting',
  emailVerified: 'Email verified',
  // i18n-ignore: the English source of a liveWords table; copy.test.ts checks the catalog has it.
  emailVerifiedLabel: 'Email verified: the visitor signed in with this address',
  notFound: 'This integration no longer exists.',
  loadOneFailed: 'Couldn’t load this integration. Try again in a moment.',
} as const;

/** Settings → Feedback's own words, in the page's language. */
export const FEEDBACK_TEXT: typeof FEEDBACK_TEXT_EN = liveWords(FEEDBACK_TEXT_EN, 'feedbackText');

/** A trail step's page as the details show it: the path (all steps are on the site), or the URL as sent. */
export function trailPath(url: string): string {
  try {
    return new URL(url).pathname;
  } catch {
    return url;
  }
}

/**
 * How long before sending the visitor got to a page (`at` against the report's `sentAt`, both the visitor's clock):
 * “under a minute before”, “8 min before”, “1 h 5 min before”. Null without `sentAt` or with a time that doesn't
 * parse; a step after sending (a wrong clock) reads as “under a minute before”.
 */
export function trailBefore(at: string, sentAt: string | null): string | null {
  if (!sentAt) return null;
  const ms = Date.parse(sentAt) - Date.parse(at);
  if (Number.isNaN(ms)) return null;
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return liveT('feedbackCopy.underAMinute');
  if (minutes < 60) return liveT('feedbackCopy.minBefore', { min: minutes });
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  return m ? liveT('feedbackCopy.hMinBefore', { h, min: m }) : liveT('feedbackCopy.hBefore', { h });
}

/**
 * The install snippet as the website needs it: with pages visited off, the loader must not record them
 * (`data-trail="off"`, CT-161). The runtime builds snippets with core's generator, which doesn't know the attribute, so
 * the page adds it before `defer` unless the snippet already has one (AP-435).
 */
export function snippetForTrail(snippet: string, trail: 'on' | 'off'): string {
  if (trail !== 'off' || snippet.includes('data-trail=')) return snippet;
  return snippet.replace(/\n( *)defer\n/, '\n$1data-trail="off"\n$1defer\n');
}

/**
 * One installation method, using the runtime's basic script without changing its address, key or privacy
 * attributes. Older runtimes' complete custom examples contain a second, bug-specific button; don't display
 * or copy those. The app supplies one neutral example control instead.
 */
export function snippetForLauncher(snippet: string, launcher: 'floating' | 'custom'): string {
  const floating = snippet.replace(/\n *data-launcher="custom"/, '');
  if (launcher === 'floating') return floating;
  const custom = floating.replace(/\n( *)defer\n/, '\n$1data-launcher="custom"\n$1defer\n');
  return `${custom}\n\n<!-- Reuse your existing button; add this only if you don't have one. -->\n<button type="button" data-whombat-feedback>Feedback</button>`;
}

/** `Step 2 of 4`. */
export function stepCounter(n: number, of: number): string {
  return liveT('feedbackCopy.stepOf', { n: String(n), of: String(of) });
}

/** `Last changed 29 Sep by Jamie · revision 4`: the edit page's save bar when nothing is unsaved. */
export function lastChangedLine(date: string, by: string | null, revision: number): string {
  const vars = { date, revision: String(revision) };
  return by ? liveT('feedbackCopy.lastChangedBy', { ...vars, by }) : liveT('feedbackCopy.lastChanged', vars);
}

/** How to send a test report: the real widget on the website, with its own button or the floating one. */
export function testReportText(
  i: Pick<FeedbackIntegration, 'launcher' | 'launcherLabel'>,
  /** Where it lands: “Feedback”, or “your chat with Dusty” (AP-1832). */
  where: string,
): string {
  return i.launcher === 'floating'
    ? liveT('feedbackCopy.testFloating', { label: i.launcherLabel, where })
    : liveT('feedbackCopy.testCustom', { where });
}

/**
 * Whether a managed Whombat takes website reports through the encrypted drop (AP-105): its health has a `delivery`
 * (a runtime before contracts 0.13 sends none, which reads as null) and no `drop_unsupported` warning (its manager or
 * Whombat's cloud can't carry the drop, Whombat FD-25/FD-38). Otherwise the INSTALL section keeps AP-102's notice.
 */
export function dropAvailable(health: Pick<FeedbackIntegrationHealth, 'delivery' | 'warnings'>): boolean {
  return health.delivery != null && !health.warnings.some((w) => w.code === 'drop_unsupported');
}

/** Health warnings about the public address and the widget build, which a managed Whombat has neither of (AP-102). */
export const SELF_HOSTED_WARNINGS: ReadonlySet<string> = new Set([
  'public_url_missing',
  'public_url_not_https',
  'widget_not_built',
]);

export function intakeLabel(i: Pick<FeedbackIntegration, 'intake'>): string {
  return i.intake === 'enabled' ? FEEDBACK_TEXT.accepting : FEEDBACK_TEXT.intakeOff;
}

/** `assesses`: whether the agent can assess reports now (`assessorProblem`, one-agent.md AP-4935). */
export function assessmentLabel(
  i: Pick<FeedbackIntegration, 'assessment'>,
  words: Pick<FeedbackWords, 'noAgent'> = feedbackWords(agentFallbackName(currentLocale())),
  assesses = true,
): string {
  if (!assesses) return words.noAgent;
  return i.assessment === 'active' ? FEEDBACK_TEXT.assessmentOn : FEEDBACK_TEXT.assessmentPaused;
}

/** `No reports in the last 24 h`, `1 report in the last 24 h`. */
export function reportsLine(n: number): string {
  return n === 0 ? liveT('feedbackCopy.noReports24h') : liveT('feedbackCopy.reports24h', { n });
}

export function warningsLine(n: number): string {
  return liveT('feedbackCopy.warnings', { n });
}

export const REPRODUCTION_LABELS: Readonly<Record<FeedbackReproduction, string>> = liveText({
  not_attempted: 'feedbackCopy.reproduction.not_attempted',
  attempted_not_reproduced: 'feedbackCopy.reproduction.attempted_not_reproduced',
  reproduced: 'feedbackCopy.reproduction.reproduced',
  unknown: 'feedbackCopy.reproduction.unknown',
});

export const SEVERITY_LABELS: Readonly<Record<FeedbackSeverity, string>> = liveText({
  critical: 'feedbackCopy.severity.critical',
  high: 'feedbackCopy.severity.high',
  medium: 'feedbackCopy.severity.medium',
  low: 'feedbackCopy.severity.low',
  none: 'feedbackCopy.severity.none',
  unknown: 'feedbackCopy.severity.unknown',
});

export const EVIDENCE_KIND_LABELS: Readonly<Record<FeedbackEvidence['kind'], string>> = liveText({
  file: 'feedbackCopy.evidence.file',
  test: 'feedbackCopy.evidence.test',
  doc: 'feedbackCopy.evidence.doc',
  observation: 'feedbackCopy.evidence.observation',
  report: 'feedbackCopy.evidence.report',
});

export const CONFIDENCE_LABELS = liveText({
  low: 'feedbackCopy.confidence.low',
  medium: 'feedbackCopy.confidence.medium',
  high: 'feedbackCopy.confidence.high',
});

export const ATTEMPT_STATE_LABELS = liveText({
  running: 'feedbackCopy.attempt.running',
  done: 'feedbackCopy.attempt.done',
  failed: 'feedbackCopy.attempt.failed',
  cancelled: 'feedbackCopy.attempt.cancelled',
  blocked: 'feedbackCopy.attempt.blocked',
});

/**
 * What a write that did not simply succeed tells the person: waiting on an approval, blocked (the server's
 * words), or null when it went through.
 */
export function outcomeText(result: CommitResult<unknown>): string | null {
  if (result.status === 'ok') return null;
  if (result.status === 'pending_approval')
    return liveT('feedbackCopy.waitingApproval', { n: String(result.approvalNumber) });
  return result.message;
}

/** A feedback write's body: the commit outcome itself (`commitOutcome` in the contract). */
export type FeedbackOutcome<T> =
  | ({ status: 'ok' } & T)
  | { status: 'pending_approval'; approvalNumber: number; message: string }
  | { status: 'blocked'; message: string };

export type Settled<T> = { ok: true; data: T } | { ok: false; pending: boolean; text: string };

/**
 * Unwraps a feedback write: the keys engine may answer on the HTTP level (202 / 403, `CommitResult`) or the
 * command in its body (`{status: 'pending_approval' | 'blocked'}`); either way the person reads one sentence.
 */
export function settle<T extends object>(result: CommitResult<FeedbackOutcome<T>>): Settled<T> {
  if (result.status !== 'ok')
    return {
      ok: false,
      pending: result.status === 'pending_approval',
      text: outcomeText(result) ?? '',
    };
  const body = result.data;
  if (body.status === 'ok') return { ok: true, data: body };
  if (body.status === 'pending_approval')
    return {
      ok: false,
      pending: true,
      text: body.message || liveT('feedbackCopy.waitingApproval', { n: String(body.approvalNumber) }),
    };
  return { ok: false, pending: false, text: body.message };
}

export interface ErrorWords {
  /** 501: the server has this endpoint registered but not built yet. */
  notAvailable?: string;
  /** 404: the thing is gone, or the viewer may not see it. */
  notFound?: string;
}

/** A refused or failed write in plain words. The server's own message when it gave one. */
export function errorText(err: unknown, words: ErrorWords = {}): string {
  if (err instanceof ApiError) {
    if (err.status === 501 || err.code === 'not_implemented')
      return words.notAvailable ?? liveT('feedbackCopy.cantYet');
    if (err.status === 404 && words.notFound) return words.notFound;
    return problemText(err, liveT('feedbackCopy.wentWrong'), currentLocale());
  }
  if (err instanceof InvalidRequestError) return liveT('feedbackCopy.checkFields');
  if (err instanceof NetworkError) return liveT('feedbackCopy.unreachable');
  return err instanceof Error && err.message ? err.message : liveT('feedbackCopy.wentWrong');
}

/**
 * Website feedback's words, the agent by its name (less-is-more.md AP-1804; one-agent.md AP-4935): it assesses every
 * report and builds the fix once you say yes (Whombat one-agent.md OA-16). Reports come to your Feedback room (chat-channel.md
 * AP-2410). Pure.
 */
export interface FeedbackWords {
  intro: string;
  assessor: string;
  /** Under ASSESSED BY. */
  assessorHint: string;
  repoHint: string;
  reposFailed: string;
  contextHint: string;
  handoff: string;
  developer: string;
  developerHint: string;
  noAgent: string;
  assessNoAgent: string;
  noteLabel: string;
  noteHint: string;
  /** Where reports go (feedback-chat.md AP-1827). */
  chat: FeedbackChatWords;
}

/** The words of where reports go (AP-1828). */
export interface FeedbackChatWords {
  label: string;
  /** “Feedback”, or “Your chat with Dusty”. */
  yours: string;
  /** The same inside a sentence. */
  inSentence: string;
  hint: string;
  /** The link to it. */
  open: string;
}

/** Every site's reports come to Feedback (Whombat chat-channel.md CHT-03; app chat-channel.md AP-2410). */
const CHAT_WORDS: FeedbackChatWords = liveText({
  label: 'feedback.chat.label',
  yours: 'feedback.chat.yours',
  inSentence: 'feedback.chat.yours',
  hint: 'feedback.chat.hint',
  open: 'feedback.chat.open',
});

export function feedbackWords(agent: string): FeedbackWords {
  const name = { name: agent, Name: agent.charAt(0).toUpperCase() + agent.slice(1) };
  return {
    intro: liveT('feedbackCopy.words.intro', name),
    assessor: liveT('feedbackCopy.words.assessor'),
    assessorHint: liveT('feedbackCopy.words.assessorHint', name),
    repoHint: liveT('feedbackCopy.words.repoHint', name),
    reposFailed: liveT('feedbackCopy.words.reposFailed', name),
    contextHint: liveT('feedbackCopy.words.contextHint', name),
    handoff: liveT('feedbackCopy.words.handoff'),
    developer: liveT('feedbackCopy.words.developer'),
    developerHint: liveT('feedbackCopy.words.developerHint', name),
    noAgent: liveT('feedbackCopy.words.noAgent'),
    assessNoAgent: liveT('feedbackCopy.words.assessNoAgent', name),
    noteLabel: liveT('feedbackCopy.words.noteLabel', name),
    noteHint: liveT('feedbackCopy.words.noteHint', name),
    chat: CHAT_WORDS,
  };
}
