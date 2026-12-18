/**
 * What’s new for each app, Whombat and Whombat Home, from one changelog (`docs/changelog.md`). A line may start with
 * the app it is about: `- [Home] …` for Whombat Home only, `- [Whombat and Home] …` (or `[Both]`) for both apps. A
 * line without a tag, or with `[Whombat]`, is Whombat's, as every line was before Home had an app of its own, so the
 * file's earlier lines and readers keep their meaning. Each app reads its own lines and the shared ones, without the
 * tag; a day with none of them is left out. Pure, shared by the web and the phone.
 */
import { type AppProduct, appProductOf } from '@whombat/protocol/session';
import { WHATS_NEW_APPS_WORDS } from '../i18n/messages/whatsNewApps';
import { clientTree } from '../i18n/tree';
import { WHATS_NEW_PATH, whatsNewText } from './updates';

/** Which app a changelog line is about: one of them, or both. */
export type ChangelogAudience = AppProduct | 'both';

/** The app a tag names, or null when the brackets hold something else (the line is then an untagged one). */
function audienceOfTag(tag: string): ChangelogAudience | null {
  const words = tag
    .trim()
    .toLowerCase()
    .replace(/\bwhombat\s+home\b/g, 'home')
    .split(/\s*(?:,|&|\+|\/|\band\b)\s*/)
    .filter(Boolean);
  if (!words.length) return null;
  let whombat = false;
  let home = false;
  for (const word of words) {
    if (word === 'both') {
      whombat = true;
      home = true;
    } else if (word === 'whombat') whombat = true;
    else if (word === 'home') home = true;
    else return null;
  }
  return whombat && home ? 'both' : home ? 'home' : 'whombat';
}

const TAG = /^\[([^\]\n]{1,40})\]\s*/;

/**
 * A point's audience and its words without the tag: `[Home] Scenes …` is Home's, `[Whombat and Home] …` both apps'.
 * Without a tag (or with brackets that name no app) the point is Whombat's and keeps its words.
 */
export function changelogPointAudience(point: string): { audience: ChangelogAudience; text: string } {
  const tag = TAG.exec(point);
  const audience = tag ? audienceOfTag(tag[1] as string) : null;
  return audience && tag
    ? { audience, text: point.slice(tag[0].length) }
    : { audience: 'whombat', text: point };
}

/** Whether `app`'s What’s new shows a point about `audience`. */
export function appReadsPoint(app: AppProduct, audience: ChangelogAudience): boolean {
  return audience === 'both' || audience === app;
}

/** Home's page heads the changelog, which is English like every line under it (LegalPage says so to a Dutch reader). */
const HOME_HEAD =
  // i18n-ignore: part of the English changelog it heads.
  '# What’s new in Whombat Home\n\nNew things and fixes in Whombat Home you can notice, newest first.';
/** The line under Home's heading while no line is about Home yet, English as the changelog is. */
const HOME_EMPTY =
  // i18n-ignore: part of the English changelog.
  'Nothing new to tell yet. New things and fixes in Whombat Home will show here.';

/**
 * The changelog as `app` reads it, and how many days it has: its own points and the shared ones, without their tags.
 * Whombat keeps the file's own heading and opening lines; Home gets its own. Stops at the first `---` (the note for
 * those who keep the file). A day left without a point goes, its heading too.
 */
export function changelogForApp(
  markdown: string,
  app?: AppProduct | null,
): { markdown: string; days: number } {
  const reader = appProductOf(app);
  const lines = markdown.replace(/\r\n/g, '\n').split('\n');
  const cut = lines.findIndex((line) => /^---[ \t]*$/.test(line));
  const body = cut === -1 ? lines : lines.slice(0, cut);
  const firstDay = body.findIndex((line) => /^##\s/.test(line));
  const head = (firstDay === -1 ? body : body.slice(0, firstDay)).join('\n').trim();
  const out: string[] = [reader === 'home' ? HOME_HEAD : head];
  let days = 0;
  let day: { heading: string; lines: string[]; points: number } | null = null;
  let keep = false;
  const endDay = () => {
    if (day && day.points > 0) {
      out.push([day.heading, '', ...day.lines].join('\n').trimEnd());
      days += 1;
    }
    day = null;
  };
  for (const line of firstDay === -1 ? [] : body.slice(firstDay)) {
    if (/^##\s/.test(line)) {
      endDay();
      day = { heading: line, lines: [], points: 0 };
      keep = false;
      continue;
    }
    if (!day) continue;
    const current: { lines: string[]; points: number } = day;
    const bullet = /^([-*]\s+)(.*)$/.exec(line);
    if (bullet) {
      const point = changelogPointAudience(bullet[2] as string);
      keep = appReadsPoint(reader, point.audience);
      if (keep) {
        current.lines.push(`${bullet[1]}${point.text}`);
        current.points += 1;
      }
    } else if (/^\s+\S/.test(line)) {
      // A point's next line: it goes where its point goes.
      if (keep) current.lines.push(line);
    } else {
      keep = false;
      // Blank lines between points and anything else a day holds stay with the day, without doubling up.
      if (line.trim() || current.lines.at(-1)?.trim()) current.lines.push(line);
    }
  }
  endDay();
  if (reader === 'home' && days === 0) out.push(HOME_EMPTY);
  return { markdown: `${out.filter(Boolean).join('\n\n').trimEnd()}\n`, days };
}

/** The app an address's search names for What’s new (`?app=home`); anything else is Whombat's. */
export function whatsNewAppOf(search: string | URLSearchParams | null | undefined): AppProduct {
  const params = typeof search === 'string' || !search ? new URLSearchParams(search ?? '') : search;
  return params.get('app') === 'home' ? 'home' : 'whombat';
}

/**
 * The address of `app`'s What’s new on the web app: `/settings/whats-new` for Whombat, as every earlier link has it,
 * and with `?app=home` for Whombat Home.
 */
export function whatsNewPathFor(app?: AppProduct | null): string {
  return appProductOf(app) === 'home' ? `${WHATS_NEW_PATH}?app=home` : WHATS_NEW_PATH;
}

/**
 * The words of an app's What’s new row: its name (“What’s new”), what it holds, its button (“Read”) and what a screen
 * reader hears on that button. Whombat's name and line are the row's words as before.
 */
export function whatsNewAppText(
  app: AppProduct | null | undefined,
  locale?: string | null,
): { link: string; linkMeta: string; open: string; readLabel: string } {
  const news = whatsNewText(locale);
  const words = clientTree(locale, WHATS_NEW_APPS_WORDS);
  return appProductOf(app) === 'home'
    ? { link: news.link, linkMeta: words.home.linkMeta, open: news.open, readLabel: words.home.readLabel }
    : { link: news.link, linkMeta: news.linkMeta, open: news.open, readLabel: words.whombat.readLabel };
}
