/**
 * Where Whombat Home sends the person for what only their own Whombat can do (docs/decisions/product-apps.md): asking
 * private Chat about a page of a home, and finding Home Assistant through a Whombat. The Home app holds no session with
 * a Whombat, so the person does it on the website in one tab, which holds their Home and Whombat sessions together the
 * way it always has, and keeps the reviewed question in that tab's memory.
 *
 * The address only navigates: it names the home and the page, nothing else. A question, a reading, a token, a file, a
 * grant or anything to do never goes in it, and nothing the website answers comes back through it. The person comes
 * back by closing the browser, and Home reads the home again. Pure and shared by the phone and its tests.
 */
import { clientTree } from '../i18n/catalog';
import { HOME_HANDOFF_WORDS } from '../i18n/messages/homeHandoff';
import { HOME_DOORS, type HomeDoorKey } from '../unified/homeDoors';
import { HOME_REVIEW_MS, type HomeThread } from './homeQuestion';
import { type HomeAskStart, homeQuestionWords } from './homeSnapshot';
import { homeBoxPath } from './menu';
import { fillWords } from './words';

export const homeHandoffWords = (locale?: string | null) => clientTree(locale, HOME_HANDOFF_WORDS);

/**
 * A page of a home the website opens: the page a question starts from, the move from Home Assistant, or the home's
 * assistant, where the person connects and picks one of their Whombats.
 */
export type HomeWebPage = HomeAskStart | { kind: 'connector' } | { kind: 'move' } | { kind: 'agent' };

/** The website's page of a home's assistant, under the home's own pages. */
export const HOME_AGENT_PAGE = '/assistant';
/** Navigation only. A question, selection or review never goes in the URL. */
export const HOME_CONNECTOR_ASK_PATH = '/connectors';

/** A Home box's key, as its pages' addresses name it. */
const BOX = /^12D3KooW[1-9A-HJ-NP-Za-km-z]{44}$/;
/** A device's id: letters, digits, `_` and `-`, nothing a path or query could read differently. */
const DEVICE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const DAY = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The website's path for a page of a home, or null when the home's key or the page isn't one the website has. The
 * energy page takes the day, as its own links do; nothing else of the page goes with it.
 */
export function homeWebPath(box: string, page: HomeWebPage): string | null {
  if (!BOX.test(box)) return null;
  switch (page.kind) {
    case 'connector':
      return homeBoxPath(box, HOME_CONNECTOR_ASK_PATH);
    case 'device':
      return DEVICE.test(page.device) ? homeBoxPath(box, `/devices/${page.device}`) : null;
    case 'energy':
      return homeBoxPath(box, DAY.test(page.day) ? `/energy?day=${page.day}` : '/energy');
    case 'rule':
      return homeBoxPath(box, '/automations');
    case 'move':
      return homeBoxPath(box, '/migrate');
    case 'agent':
      return homeBoxPath(box, HOME_AGENT_PAGE);
    default:
      return null;
  }
}

/**
 * The website's own origin, from the app's setting: https, or http on this computer for development, and nothing
 * after the host. Null for anything else, so a wrong setting opens nothing.
 */
export function homeWebOrigin(setting: string | null | undefined): string | null {
  if (!setting) return null;
  let url: URL;
  try {
    url = new URL(setting.trim());
  } catch {
    return null;
  }
  const local = url.protocol === 'http:' && LOCAL.has(url.hostname);
  if (url.protocol !== 'https:' && !local) return null;
  if (url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== ''))
    return null;
  return url.origin;
}

/** Inbox links use the same origin and box checks as the Home app's own links. */
export function homeDoorUrl(
  setting: string | null | undefined,
  box: string,
  key: HomeDoorKey,
): string | null {
  const origin = homeWebOrigin(setting);
  const door = HOME_DOORS.find((d) => d.key === key);
  return origin && door && BOX.test(box) ? `${origin}${homeBoxPath(box, door.path)}` : null;
}

/** What the person reads before Home opens the website, and the address it opens. */
export interface HomeWebHandoff {
  url: string;
  title: string;
  lines: readonly string[];
  private: string;
  back: string;
  open: string;
  cancel: string;
  failed: string;
}

/**
 * The address and the words of a hand-off to the website, or null when there is nothing to open (no website set, or
 * not a page it has). `ask` is the name of the button the person taps there (“Ask my Whombat”).
 */
export function homeWebHandoff(input: {
  origin: string | null | undefined;
  box: string;
  home: string;
  page: HomeWebPage;
  ask?: string;
  locale?: string | null;
}): HomeWebHandoff | null {
  const origin = homeWebOrigin(input.origin);
  const path = homeWebPath(input.box, input.page);
  if (!origin || !path) return null;
  const w = homeHandoffWords(input.locale);
  const site = new URL(origin).host;
  const fill = (s: string) => fillWords(s, { site, home: input.home, ask: input.ask ?? '' });
  const move = input.page.kind === 'move';
  return {
    url: `${origin}${path}`,
    title: move ? w.move.title : w.ask.title,
    lines: move
      ? [fill(w.move.lead), fill(w.move.signIn)]
      : [fill(w.ask.lead), fill(w.ask.signIn), w.ask.review],
    private: w.private,
    back: w.back,
    open: w.open,
    cancel: w.cancel,
    failed: w.failed,
  };
}

/**
 * What a thread says under a suggestion about a home that this app holds no review for (the question was asked in
 * another app or tab, or this one started again): while the question is under ten minutes old, where to review it;
 * after that, to ask again. Null when the latest reply suggests nothing for a home.
 */
export function homeSuggestionNote(
  thread: Pick<HomeThread, 'root' | 'replies'>,
  locale?: string | null,
  now: number = Date.now(),
): string | null {
  const card = thread.replies.at(-1)?.card;
  if (card?.kind === 'pill' && card.homeConnector) return homeQuestionWords(locale).connector.manual;
  if (card?.kind !== 'pill' || (!card.homeProposal && !card.homeRoutine)) return null;
  const age = now - Date.parse(thread.root.createdAt);
  return age >= 0 && age < HOME_REVIEW_MS
    ? homeHandoffWords(locale).elsewhere
    : homeQuestionWords(locale).expired;
}
