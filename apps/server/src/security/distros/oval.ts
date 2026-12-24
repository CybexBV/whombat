/**
 * Reads the definitions out of a packed OVAL file: how Ubuntu and Red Hat publish what each of their advisories
 * fixes. Their test, object and state parts, most of the file, repeat what the definitions' comments already say and
 * are never unpacked.
 */
import { bunzip2 } from './bunzip2';
import { breathe } from './fetch';
import { DistroError } from './types';

/** The most text the definitions may be, so a small file can't unpack without end. */
const TEXT_MAX = 256 * 1024 * 1024;
const END = '</definition>';

/** Calls `take` with the XML of each `<definition>`. Throws when the file is damaged or stops halfway. */
export async function eachDefinition(packed: Uint8Array, take: (xml: string) => void): Promise<void> {
  let rest = '';
  let total = 0;
  for (const chunk of bunzip2(packed)) {
    total += chunk.length;
    if (total > TEXT_MAX) throw new DistroError('an advisory list is too large');
    // Everything read from it is ASCII; latin1 can't be cut inside a character.
    rest += Buffer.from(chunk.buffer, chunk.byteOffset, chunk.length).toString('latin1');
    let at = 0;
    for (let end = rest.indexOf(END); end >= 0; end = rest.indexOf(END, at)) {
      take(rest.slice(at, end));
      at = end + END.length;
    }
    rest = rest.slice(at);
    if (rest.includes('</definitions>')) return;
    await breathe();
  }
  throw new DistroError('an advisory list stops halfway');
}

/** The CVEs a definition refers to. */
export function cvesOf(xml: string): string[] {
  return [...new Set([...xml.matchAll(/\bref_id="(CVE-\d{4}-\d{4,})"/g)].map((m) => m[1] as string))];
}

const SEVERITIES = {
  negligible: 'low',
  low: 'low',
  medium: 'medium',
  moderate: 'medium',
  high: 'high',
  important: 'high',
  critical: 'critical',
} as const;

/** The maker's word for how bad it is, as Whombat's; nothing for “None”. */
export function severityOf(word: string | undefined): {
  severity?: (typeof SEVERITIES)[keyof typeof SEVERITIES];
} {
  const severity = SEVERITIES[(word ?? '').toLowerCase() as keyof typeof SEVERITIES];
  return severity ? { severity } : {};
}
