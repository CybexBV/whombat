/**
 * A Whombat assistant on the Home machine itself (Home API 2.47, `assistant.host`): who sees it and where, what the page
 * says about how it stands, the steps the owner may approve, the one-time code as the apps may hold it, what to do once
 * it runs, and moving it to a Whombat of its own later. Pure and shared by the web and the phone;
 * `assistantHostReact.ts` reads the status and asks for a code.
 *
 * Only the owner sees any of it, from 2.47; they approve a step only on the home network. The page offers exactly the
 * steps the Home box's status offers, in its order, so a state that later offers another step (`start` after `disable`)
 * needs no new app. A first setup that didn't finish offers trying again or clearing it (`discard`): clearing erases
 * only that unfinished setup, with its disk if one was made, never Home or a Whombat that finished, and the page says
 * so, and that it can't be undone, before the owner asks for its code. A code is shown only when it answers the approval sent, for that step at the revision the owner saw
 * (`assistantHostAnswers`), and never for longer than the contract allows from when it came, so a Home box's clock that
 * runs wrong can't keep it up. The code is never put in a link, a cache, storage or a log.
 */
import {
  ASSISTANT_HOST_CODE_ATTEMPTS,
  ASSISTANT_HOST_CODE_SECONDS,
  ASSISTANT_HOST_DISCLOSURE,
  type AssistantHostAuthorizeInput,
  type AssistantHostOutput,
  type AssistantHostPurpose,
  type AssistantHostRefusal,
  type AssistantHostState,
  type AssistantHostStatus,
  assistantHostAnswers,
  assistantHostView,
  HOME_ASSISTANT_HOST_MINOR,
  type HomeApiVersion,
  type HomeRole,
  type HomeRoute,
} from '@whombat/home-api/v2';
import type { HomeViewOptions } from '../homeBox/when';
import { clientTree } from '../i18n/catalog';
import { ASSISTANT_HOST_WORDS } from '../i18n/messages/assistantHost';
import { ACCOUNT_SITE_URL, ADD_PAGE_PATH, DOWNLOAD_URL } from '../managed/home';
import { sinceText } from '../managed/updates';
import { homeWebOrigin } from './homeWebHandoff';
import { fillWords } from './words';

export type {
  AssistantHostFailure,
  AssistantHostPurpose,
  AssistantHostReason,
  AssistantHostRefusal,
  AssistantHostState,
  AssistantHostStatus,
} from '@whombat/home-api/v2';
export { HOME_ASSISTANT_HOST_MINOR } from '@whombat/home-api/v2';

export function homeAssistantHostWords(locale?: string | null) {
  return clientTree(locale, ASSISTANT_HOST_WORDS);
}
export type HomeAssistantHostWords = ReturnType<typeof homeAssistantHostWords>;

const words = (o: HomeViewOptions) => homeAssistantHostWords(o.locale);
const fill = (text: string, vars: Record<string, string | number>) =>
  fillWords(text, Object.fromEntries(Object.entries(vars).map(([k, v]) => [k, String(v)])));

/* Who sees it, and where ----------------------------------------------------------------------------------------- */

/** Who asks: the Home API the session speaks, their role and the route of the session open now. */
export interface HomeAssistantHostAsker {
  version: Pick<HomeApiVersion, 'major' | 'minor'> | null | undefined;
  role: HomeRole | null | undefined;
  route: HomeRoute | null | undefined;
}

/**
 * What the page shows of the assistant on this Home box: nothing below 2.47 (`older`) or to anyone but the owner
 * (`unavailable`), the status (`status`: the owner away from home) or the status and the steps to approve (`approve`).
 * A role or route the session hasn't said yet shows nothing more than it allows.
 */
export type HomeAssistantHostPlace = 'older' | 'unavailable' | 'status' | 'approve';

export function homeAssistantHostPlace(asker: HomeAssistantHostAsker): HomeAssistantHostPlace {
  const v = asker.version;
  if (v?.major !== 2) return 'older';
  if (!asker.role) return v.minor >= HOME_ASSISTANT_HOST_MINOR ? 'unavailable' : 'older';
  // No route said yet: never the home network's, so nothing more than the status shows.
  return assistantHostView(v.minor, { role: asker.role, route: asker.route ?? 'own_link' });
}

/* The status, as words ------------------------------------------------------------------------------------------- */

/** How the status reads at a glance: its dot's tone. */
export type HomeAssistantHostTone = 'ok' | 'warn' | 'bad' | 'mut';

const TONES: Record<AssistantHostState, HomeAssistantHostTone> = {
  unknown: 'mut',
  unsupported: 'mut',
  available: 'ok',
  installing: 'warn',
  running: 'ok',
  stopped: 'mut',
  failed: 'bad',
  disabled: 'mut',
  attention: 'bad',
};

/** How the downloads go now: both ways, through the box's own Link, straight from the download site, or neither. */
export type HomeAssistantHostDownloads = 'both' | 'link' | 'direct' | 'none';

export function homeAssistantHostDownloads(
  status: Pick<AssistantHostStatus, 'downloads'>,
): HomeAssistantHostDownloads {
  const { ownLink, direct } = status.downloads;
  return ownLink && direct ? 'both' : ownLink ? 'link' : direct ? 'direct' : 'none';
}

/** One step the owner may approve, as a button says it. */
export interface HomeAssistantHostAction {
  purpose: AssistantHostPurpose;
  label: string;
  /** The step that moves the assistant on (set up, start, switch on): the page's main button. */
  primary: boolean;
}

/** The label of a step's button, by the state it is offered in. */
export function homeAssistantHostActionLabel(
  purpose: AssistantHostPurpose,
  state: AssistantHostState,
  o: HomeViewOptions = {},
): string {
  const w = words(o).act;
  switch (purpose) {
    case 'install':
      return state === 'disabled' ? w.switchOn : state === 'failed' ? w.installAgain : w.install;
    case 'start':
      return state === 'disabled' ? w.switchOn : w.start;
    case 'stop':
      return w.stop;
    case 'disable':
      return w.disable;
    case 'discard':
      return w.discard;
  }
}

/** The steps the status offers, in its order, as buttons. */
export function homeAssistantHostActions(
  status: Pick<AssistantHostStatus, 'state' | 'offers'>,
  o: HomeViewOptions = {},
): HomeAssistantHostAction[] {
  return status.offers.map((purpose) => ({
    purpose,
    label: homeAssistantHostActionLabel(purpose, status.state, o),
    primary: purpose === 'install' || purpose === 'start',
  }));
}

/** What the page says about the assistant on this machine, from one `status`. */
export interface HomeAssistantHostView {
  state: AssistantHostState;
  tone: HomeAssistantHostTone;
  /** The short status beside the title (“Running”). */
  badge: string;
  title: string;
  line: string;
  /** Why the hardware can't run it (only when it can't). */
  reasons: string[];
  /** Why the last install or run failed (only when it did). */
  failure: string | null;
  /** Whether it uses the internet here, and how Home downloads it; null where neither is known. */
  internet: string | null;
  downloads: HomeAssistantHostDownloads;
  downloadsLine: string | null;
  /** An approval that waits at the machine: its step and end, never its code. */
  pending: { purpose: AssistantHostPurpose; text: string } | null;
  /** “Checked 10:02”; null when the machine never reported. */
  reported: string | null;
  actions: HomeAssistantHostAction[];
  /**
   * Whether a finished assistant exists on this machine, so moving it elsewhere is worth explaining. Never for a first
   * setup that didn't finish: that is tried again or cleared, not moved.
   */
  installed: boolean;
}

/** The time of day, or the day, an ISO time is (`10:07`, `19 December`). */
function whenText(iso: string, o: HomeViewOptions): string {
  return sinceText(iso, o.now ?? new Date(), o.timeZone, o.locale);
}

export function homeAssistantHostView(
  status: AssistantHostStatus,
  o: HomeViewOptions = {},
): HomeAssistantHostView {
  const w = words(o);
  const now = (o.now ?? new Date()).getTime();
  const known = status.state !== 'unknown';
  const downloads = homeAssistantHostDownloads(status);
  const pendingEnds = status.pending ? Date.parse(status.pending.expires) : Number.NaN;
  // A pending approval whose end has passed by this device's clock is gone at the machine too.
  const pending =
    status.pending && Number.isFinite(pendingEnds) && pendingEnds > now
      ? {
          purpose: status.pending.purpose,
          text: fill(w.pending, {
            step: w.steps[status.pending.purpose],
            time: whenText(status.pending.expires, o),
          }),
        }
      : null;
  return {
    state: status.state,
    tone: TONES[status.state],
    badge: w.badge[status.state],
    title: w.state[status.state].title,
    line: w.state[status.state].line,
    reasons: status.state === 'unsupported' ? status.reasons.map((r) => w.reasons[r]) : [],
    failure: status.state === 'failed' && status.failure ? w.failure[status.failure] : null,
    internet:
      known && status.state !== 'unsupported' && status.state !== 'attention'
        ? status.internet
          ? w.internet.yes
          : w.internet.no
        : null,
    downloads,
    downloadsLine:
      status.state === 'available' || status.state === 'failed' || status.state === 'disabled'
        ? w.downloads[downloads]
        : null,
    pending,
    reported: status.reported ? fill(w.reported, { time: whenText(status.reported, o) }) : null,
    actions: homeAssistantHostActions(status, o),
    installed: status.state === 'running' || status.state === 'stopped' || status.state === 'disabled',
  };
}

/* Approving a step ---------------------------------------------------------------------------------------------- */

/** The approval to send for one step, at the revision the owner saw; null when the status doesn't offer it. */
export function homeAssistantHostAuthorizeInput(
  status: Pick<AssistantHostStatus, 'revision' | 'offers' | 'internet'>,
  purpose: AssistantHostPurpose,
): AssistantHostAuthorizeInput | null {
  if (status.revision === null || !status.offers.includes(purpose)) return null;
  if (purpose === 'install')
    return {
      action: 'authorize',
      purpose,
      revision: status.revision,
      disclosure: ASSISTANT_HOST_DISCLOSURE,
      internet: status.internet,
    };
  return { action: 'authorize', purpose, revision: status.revision };
}

/** What an approval of `purpose` tells the owner before they ask for its code. */
export interface HomeAssistantHostApproval {
  title: string;
  lead: string;
  /** What the step does, one fact a line; an install's are the disclosure the code is asked under. */
  facts: string[];
  /** That the step can't be undone, said apart from the facts: only for clearing an unfinished setup. */
  final: string | null;
  /** Where the installer can come from without the internet: only for an install. */
  usb: { title: string; line: string; link: string; href: string } | null;
}

export function homeAssistantHostApproval(
  status: Pick<AssistantHostStatus, 'internet' | 'downloads' | 'state' | 'installerFile'>,
  purpose: AssistantHostPurpose,
  o: HomeViewOptions = {},
): HomeAssistantHostApproval {
  const w = words(o);
  const a = w.approve;
  if (purpose === 'discard') {
    const d = a.discard;
    return {
      title: a.title.discard,
      lead: a.lead,
      facts: [d.what, d.never, d.console, d.after, d.usb],
      final: d.final,
      usb: null,
    };
  }
  if (purpose !== 'install')
    return { title: a.title[purpose], lead: a.lead, facts: [a[purpose]], final: null, usb: null };
  const downloads = homeAssistantHostDownloads(status);
  return {
    title: a.title.install,
    lead: a.lead,
    facts: [
      a.install.own,
      // Trying a failed first setup again clears what it left first, if anything; never more.
      ...(status.state === 'failed' ? [a.install.again] : []),
      a.install.home,
      status.internet ? w.internet.yes : w.internet.no,
      w.downloads[downloads],
      a.install.provider,
    ],
    final: null,
    usb: {
      title: a.usb.title,
      line: a.usb.line,
      link: status.installerFile ?? a.usb.link,
      href: status.installerFile
        ? `https://downloads.whombat.com/${encodeURIComponent(status.installerFile)}`
        : DOWNLOAD_URL,
    },
  };
}

/**
 * A code as the apps hold it, in memory only: the step it is for, the digits, when it ends by this device's clock, the
 * tries at the machine and the revision it was given at.
 */
export interface HomeAssistantHostCode {
  purpose: AssistantHostPurpose;
  code: string;
  /** Milliseconds since the epoch. */
  expires: number;
  attempts: number;
  revision: string;
}

/**
 * An approval's answer as the app may show it, or null to drop it: it must answer the approval sent, for that step at
 * that revision, and end within what the contract allows from `now`.
 */
export function homeAssistantHostCode(
  input: AssistantHostAuthorizeInput,
  output: AssistantHostOutput,
  now: number,
): HomeAssistantHostCode | null {
  if (output.status !== 'authorized' || !assistantHostAnswers(input, output)) return null;
  if (!/^[0-9]+$/.test(output.code)) return null;
  const expires = Math.min(Date.parse(output.expires), now + ASSISTANT_HOST_CODE_SECONDS * 1000);
  if (!Number.isFinite(expires) || expires <= now) return null;
  const attempts = Math.min(Math.max(1, Math.trunc(output.attempts)), ASSISTANT_HOST_CODE_ATTEMPTS);
  return { purpose: output.purpose, code: output.code, expires, attempts, revision: output.revision };
}

/** `4:32` left. */
export function homeAssistantHostLeft(until: number, now: number): string {
  const s = Math.max(0, Math.ceil((until - now) / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/** The code in groups of three for the eye (`482 915`), the way it is typed. */
export function homeAssistantHostGroups(code: string): string {
  return code.length > 4 ? `${code.slice(0, 3)} ${code.slice(3)}` : code;
}

/** The code digit by digit, for a screen reader: “Code: 4 8 2 9 1 5”. */
export function homeAssistantHostSpelled(code: string, o: HomeViewOptions = {}): string {
  return fill(words(o).code.spelled, { digits: [...code].join(' ') });
}

/**
 * What the code's panel says, in order: where to type it, and what comes after. Clearing an unfinished setup names its
 * step on the console and the Y it asks for before the code, and that a USB stick may come out once it is done.
 */
export function homeAssistantHostConsoleSteps(
  o: HomeViewOptions = {},
  purpose?: AssistantHostPurpose,
): {
  console: string;
  keys: string;
  type: string;
  after: string;
} {
  const w = words(o).code;
  const discard = purpose === 'discard';
  return {
    console: w.console,
    keys: w.consoleKeys,
    type: discard ? w.typeDiscard : w.type,
    after: discard ? w.afterDiscard : w.after,
  };
}

/** How an approval came out, for what the page says. */
export type HomeAssistantHostSaid =
  | { kind: 'refused'; why: AssistantHostRefusal }
  /** It isn't known whether the Home box made a code: nothing is sent again by itself. */
  | { kind: 'lost' }
  /** The answer wasn't one for the approval sent: dropped, with any code. */
  | { kind: 'bad' }
  | { kind: 'expired' }
  /** The session, route, role or Home box changed while a code showed: it was put away. */
  | { kind: 'session' }
  /** The owner put the code away. */
  | { kind: 'hidden' };

export function homeAssistantHostSaidText(
  said: HomeAssistantHostSaid,
  o: HomeViewOptions = {},
): { alert: boolean; text: string } {
  const w = words(o);
  switch (said.kind) {
    case 'refused':
      return { alert: true, text: w.said[said.why] };
    case 'lost':
      return { alert: true, text: w.said.lost };
    case 'bad':
      return { alert: true, text: w.said.bad };
    case 'expired':
      return { alert: true, text: w.said.expired };
    case 'session':
      return { alert: true, text: w.said.session };
    case 'hidden':
      return { alert: false, text: w.code.hidden };
  }
}

/**
 * Whether the status is read once more after this outcome: what the owner saw is no longer what the machine says
 * (another revision, another offer, another disclosure, no readable report), or they put a code away and want to see
 * where the step stands. A single read, caused by what the owner did; nothing is ever read on a timer.
 */
export function homeAssistantHostReadsAgain(said: HomeAssistantHostSaid): boolean {
  if (said.kind === 'hidden') return true;
  if (said.kind !== 'refused') return false;
  return (
    said.why === 'stale' || said.why === 'not_offered' || said.why === 'disclosure' || said.why === 'unknown'
  );
}

/* Once it runs, and moving it later ------------------------------------------------------------------------------ */

/** The account site's pages the guides link to: adding a Whombat, its backups, the installer. Nothing else goes in them. */
export interface HomeAssistantHostLinks {
  /** Where a new Whombat is added with the code on its screen. */
  add: string;
  /** A Whombat's backups, on the website (the Whombat the browser opens). */
  backups: string;
  download: string;
  /** The website's host, for the words (`app.whombat.com`). */
  site: string;
}

/** The pages on `origin` (the website the app opens; the account site when none is set). */
export function homeAssistantHostLinks(origin?: string | null): HomeAssistantHostLinks {
  const base = homeWebOrigin(origin) ?? ACCOUNT_SITE_URL;
  return {
    add: `${base}${ADD_PAGE_PATH}`,
    backups: `${base}/settings?tab=backups`,
    download: DOWNLOAD_URL,
    site: new URL(base).host,
  };
}

/** The steps after the assistant first runs: an ordinary Whombat's setup, with nothing included that isn't. */
export function homeAssistantHostSetup(links: HomeAssistantHostLinks, o: HomeViewOptions = {}) {
  const w = words(o).setup;
  return {
    title: w.title,
    lead: w.lead,
    steps: [
      { key: 'screen', text: w.screen },
      {
        key: 'add',
        text: fill(w.claim, { site: links.site }),
        link: { label: w.claimLink, href: links.add },
      },
      { key: 'provider', text: w.provider },
      { key: 'yours', text: w.yours },
      { key: 'pick', text: w.pick },
    ] as const,
  };
}

/**
 * Moving the assistant to a dedicated Whombat: a whole backup away from this machine and a way back in first, then this
 * one kept off, then the new one brought back from that backup with Whombat's own whole-box restore. Disabling is
 * offered only once the owner said both are in hand; nothing here deletes anything.
 */
export function homeAssistantHostMove(links: HomeAssistantHostLinks, o: HomeViewOptions = {}) {
  const w = words(o).move;
  return {
    title: w.title,
    lead: w.lead,
    show: w.show,
    backup: { text: w.backup, link: { label: w.backupLink, href: links.backups } },
    check: { text: w.check, haveBackup: w.haveBackup, haveKey: w.haveKey },
    off: { text: w.off, act: w.offNow, already: w.offAlready, first: w.offFirst },
    restore: { text: w.restore, link: { label: w.restoreLink, href: links.add } },
    verify: w.verify,
    safe: w.safe,
  };
}

/** Whether the move may switch this assistant off now: the owner has both in hand, and the status offers it. */
export function homeAssistantHostMayMoveOff(
  status: Pick<AssistantHostStatus, 'offers'> | null,
  ready: { backup: boolean; key: boolean },
): boolean {
  return !!status && ready.backup && ready.key && status.offers.includes('disable');
}
