/** Chat advice about known problems. Only the server adds links and markup. */
import {
  CveId,
  compareSeverity,
  type SecurityImportance,
  type SecuritySeverity,
  type SecurityVerdict,
} from '@whombat/core';
import type { SecurityFindingRow } from '../db/schema/index';
import { tServer } from '../i18n/catalog';

/** An advisory's public page. */
export function advisoryUrl(id: string): string {
  if (/^USN-\d+-\d+$/.test(id)) return 'https://ubuntu.com/security/notices/' + id;
  if (/^GHSA-[a-z0-9-]+$/.test(id)) return 'https://github.com/advisories/' + id;
  return id.startsWith('CVE-')
    ? `https://www.cve.org/CVERecord?id=${id}`
    : `https://security-tracker.debian.org/tracker/${encodeURIComponent(id)}`;
}

/** The assistant's words as plain text without a link or markup: it read what strangers wrote. */
export function plainSentence(text: string, max: number): string {
  const words = text
    .replace(/<[^>]*>/g, ' ')
    .replace(/[`*#|~[\]<>]/g, '')
    .replace(/(?<![\p{L}\d])_+|_+(?![\p{L}\d])/gu, '')
    .replace(/\S*(?:https?:|mailto:|data:|www\.)\S*/gi, ' ')
    .replace(/\S+\.[a-z]{2,}\/\S*/gi, ' ')
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim();
  return words.length > max ? `${words.slice(0, max - 1).trimEnd()}…` : words;
}

/** The public score describes the flaw. What matters here also depends on attacks and local impact. */
export function importanceOf(f: {
  severity: SecuritySeverity;
  exploited: boolean;
  verdict?: SecurityVerdict | null;
  urgent?: boolean;
}): SecurityImportance {
  if (f.verdict === 'not_affected') return 'low';
  if (f.exploited || (f.severity === 'critical' && (f.urgent || !f.verdict))) return 'extra high';
  if (f.urgent || f.severity === 'critical' || f.severity === 'high') return 'high';
  return f.severity === 'low' ? 'low' : 'medium';
}

const importanceKeys = {
  'extra high': 'security.importance.extraHigh',
  high: 'security.severity.high',
  medium: 'security.severity.medium',
  low: 'security.severity.low',
} as const;

type Advice = Pick<
  SecurityFindingRow,
  'verdict' | 'name' | 'targets' | 'advisories' | 'severity' | 'exploited' | 'why' | 'fixed'
>;

/** The public pages about it, the most serious first. Never a URL from a feed, a device or a model. */
export function advisoryLinks(f: Pick<Advice, 'advisories'>): { id: string; url: string }[] {
  const all = f.advisories.map((a) => a.id);
  return [
    ...all.filter((id) => CveId.safeParse(id).success),
    ...all.filter((id) => /^(?:D[SL]A-\d+(?:-\d+)?|USN-\d+-\d+|GHSA-[a-z0-9-]+)$/.test(id)),
  ].map((id) => ({ id, url: advisoryUrl(id) }));
}

function sources(f: Advice, locale: string): string {
  const ids = advisoryLinks(f);
  const shown = ids.slice(0, 3).map(({ id, url }) => `[${id}](${url})`);
  if (ids.length > shown.length)
    shown.push(tServer(locale, 'security.advice.more', { count: ids.length - shown.length }));
  return shown.join(' · ') || tServer(locale, 'security.advice.noCve');
}

/** A tilde changes Debian's version order. Keep the vendor's exact version or leave it out. */
function versionText(value: string | null | undefined): string {
  if (!value || value.length > 100) return '';
  if (/^(?:[0-9]+:)?v?\d[A-Za-z0-9.+_~:-]*$/.test(value) && !value.includes('~~')) return value;
  return plainSentence(value, 100) === value ? value : '';
}

/** The app whose image has this software built in (“flaresolverr” for its Chromium), or undefined. */
export function insideOf(t: SecurityFindingRow['targets'][number]): string | undefined {
  return t.how === 'container' && t.packages?.length
    ? t.container?.replace(/^docker:/, '').slice(0, 120) || undefined
    : undefined;
}

export function fixWords(f: Pick<Advice, 'name' | 'targets' | 'fixed'>, locale: string) {
  if (f.targets.length && f.targets.every((t) => t.kernel === 'restart'))
    return tServer(locale, 'security.fix.restart');
  if (f.targets.length && f.targets.every((t) => t.waits)) {
    const apps = [...new Set(f.targets.map(insideOf))];
    return apps.length === 1 && apps[0]
      ? tServer(locale, 'security.fix.waitsInside', {
          app: apps[0].slice(0, 40),
          name: plainSentence(f.name, 40),
        }).slice(0, 160)
      : tServer(locale, 'security.fix.waits');
  }
  const version = versionText(f.fixed);
  if (!version) return '';
  const key = f.targets.some((t) => t.how === 'container' && t.packages?.length)
    ? 'security.fix.image'
    : f.targets.some((t) => t.pro)
      ? 'security.fix.pro'
      : 'security.fix';
  return tServer(locale, key, { version }).slice(0, 160);
}

function detail(f: Advice, urgent: boolean, explanation: string, locale: string): string {
  const importance = tServer(
    locale,
    importanceKeys[
      importanceOf({ severity: f.severity, exploited: f.exploited, verdict: f.verdict, urgent })
    ],
  );
  const name = plainSentence(f.name, 120);
  const names = [...new Set(f.targets.map((t) => plainSentence(t.name, 100)).filter(Boolean))];
  const where =
    names.length > 2
      ? tServer(locale, 'security.advice.places', { count: names.length })
      : new Intl.ListFormat(locale).format(names);
  const versions = new Set(f.targets.map((t) => t.installed));
  const version = versions.size === 1 ? versionText(f.targets[0]?.installed) : '';
  const reason = version
    ? tServer(locale, 'security.advice.version', { version })
    : tServer(locale, 'security.advice.affected');
  const used = f.exploited ? tServer(locale, 'security.advice.used') : '';
  const action = fixWords(f, locale);
  return [
    [`**${importance} · ${name}**`, where].filter(Boolean).join(' · '),
    [reason, used, explanation].filter(Boolean).join(' '),
    [action, sources(f, locale)].filter(Boolean).join(' · '),
  ].join('\n');
}

/** One thread and one plan, with each update explained next to its own sources. */
export function securityMessage(
  urgent: readonly Advice[],
  along: readonly Advice[],
  summary: string,
  locale: string,
): string {
  const rows = [...urgent, ...along];
  const single = rows.length === 1;
  const details = rows.map((f, index) =>
    detail(f, index < urgent.length, single ? summary : (f.why ?? ''), locale),
  );
  return [...(single ? [] : [summary]), ...details].join('\n\n');
}

/** What matters most for this install. An available update may still be short of the fixed version. */
export function updateAdvice(
  rows: readonly SecurityFindingRow[],
  server: string,
  how: 'container' | 'package',
  names: string[],
  securityUpdate: boolean,
  locale: string,
): string {
  const matches = rows.filter(
    (f) =>
      !f.ignoredAt &&
      f.verdict !== 'not_affected' &&
      f.targets.some(
        (t) =>
          t.thing === `server:${server}` &&
          t.how === how &&
          (how === 'container'
            ? t.container && names.includes(t.container)
            : t.packages?.some((p) => names.includes(p))),
      ),
  );
  const ranked = matches
    .filter((f) => !f.key.startsWith('updates:'))
    .sort(
      (a, b) =>
        Number(b.exploited) - Number(a.exploited) ||
        Number(b.urgent) - Number(a.urgent) ||
        compareSeverity(a.severity, b.severity),
    );
  const top = ranked[0];
  if (top) {
    // The CVEs belong to the software across all its versions. Name the affected places together.
    return detail(top, top.urgent, top.why || tServer(locale, 'security.plain.summary'), locale);
  }
  const security = securityUpdate || matches.length > 0;
  const grade = tServer(locale, security ? 'security.severity.medium' : 'security.severity.low');
  const words = tServer(locale, security ? 'security.advice.pending' : 'security.advice.routine');
  return `**${grade}** · ${words}\n${tServer(locale, 'security.advice.noCve')}`;
}
