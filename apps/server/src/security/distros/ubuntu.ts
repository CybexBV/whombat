/** Ubuntu's own list: every security notice (USN) for one release, as OVAL. */
import type { Services } from '../../services';
import { getChanged } from './fetch';
import { cvesOf, eachDefinition, severityOf } from './oval';
import { DistroError, type DistroFix, type DistroRead } from './types';

const urlOf = (codename: string) =>
  `https://security-metadata.canonical.com/oval/com.ubuntu.${codename}.usn.oval.xml.bz2`;

/** The fixes in one notice. */
export function ubuntuFixes(release: string, xml: string): DistroFix[] {
  if (!/\bclass="patch"/.test(xml)) return [];
  const [, advisory, title] = /<title>(USN-\d+-\d+) -- ([^<]*)/.exec(xml) ?? [];
  // It repairs what an earlier fix broke; the problem itself was already gone.
  if (!advisory || /\bregressions?\b/i.test(title ?? '')) return [];
  const codename = release.slice(release.indexOf(':') + 1);
  const text = /<description>([^<]*)/.exec(xml)?.[1] ?? '';
  let cves = cvesOf(xml);
  // Some notices name their problems only in the text; one that names none there either (new certificates) fixes none.
  if (!cves.length) cves = [...new Set(text.match(/\bCVE-\d{4}-\d{4,}/g) ?? [])];
  if (!cves.length && !/\bvulnerabilit/i.test(title ?? '')) return [];
  // A kernel's fix doesn't say so in its pocket's name, only in the text.
  const proOnly = text.includes('with Ubuntu Pro') && !text.includes('No subscription required');
  const severity = severityOf(/<severity>([^<]*)/.exec(xml)?.[1]);
  const out: DistroFix[] = [];
  const said =
    /comment="'?([a-z0-9][a-z0-9.+-]*)'? (source package|kernel) in ([a-z/-]+)[^"]*?\(note: '([^']+)'\)/g;
  for (const m of xml.matchAll(said)) {
    const pocket = m[3] as string;
    if (pocket !== codename && !pocket.endsWith(`/${codename}`)) continue;
    out.push({
      release,
      source: m[1] as string,
      fixed: m[4] as string,
      cves,
      ...severity,
      vendor: 'ubuntu.com',
      advisory,
      ...(m[2] === 'kernel' ? { kernel: true } : {}),
      ...(pocket !== codename || proOnly ? { pro: true } : {}),
    });
  }
  return out;
}

export async function readUbuntu(
  services: Services,
  release: string,
  before: DistroRead | null,
): Promise<DistroRead> {
  const url = urlOf(release.slice(release.indexOf(':') + 1));
  const got = await getChanged(services, url, before?.cursor ?? {});
  if (!got) return before as DistroRead;
  const fixes: DistroFix[] = [];
  await eachDefinition(got.body, (xml) => fixes.push(...ubuntuFixes(release, xml)));
  if (!fixes.length) throw new DistroError('Ubuntu’s list has no fixes');
  return { release, fixes, cursor: got.cursor };
}
