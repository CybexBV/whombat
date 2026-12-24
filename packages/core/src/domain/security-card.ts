/**
 * Known security problems in the person's Chat, as a card that stays true (Whombat docs/decisions/security-watch.md
 * SEC-25; session minor 148): how important the update is, what it means, which version runs and which one has the fix,
 * how many problems there are and how bad, and what the person can press. The message keeps its words for notifications,
 * search and an app that doesn't know the card. Server-made only, resolved on read: an update shows while it runs, and a
 * finding is `fixed` once the fixed version runs there.
 */
import { z } from 'zod';
import { HomeHref } from './home-href.js';
import { LOOK_SUMMARY_MAX, LOOK_TITLE_MAX, LookPlanView } from './look-research.js';
import { SECURITY_WHY_MAX, SecurityImportance, SecuritySeverity } from './security.js';

/** At most this many findings on one card: the urgent ones and what goes along. */
export const SECURITY_CARD_ITEMS_MAX = 24;
/** The advisories a finding links to on its card. */
export const SECURITY_CARD_LINKS_MAX = 3;

/** `open` it still runs there, `fixed` the fixed version runs (or it is gone), `ignored` the person said so. */
export const SecurityCardState = z.enum(['open', 'fixed', 'ignored']);
export type SecurityCardState = z.infer<typeof SecurityCardState>;

/** One place the software runs, and what gets it fixed there. */
export const SecurityCardPlace = z.object({
  /** “pve-02”, “flaresolverr on blackbox”. */
  name: z.string().min(1).max(160),
  href: HomeHref.optional(),
  installed: z.string().min(1).max(120).optional(),
  /** Whombat can update it there itself, after the person's yes, and there is something newer to go to. */
  canUpdate: z.boolean(),
  /** Its maker has no newer version yet: there is nothing to update to, for Whombat or the person. */
  waiting: z.boolean().optional(),
  /** The app whose image has the software built in (“flaresolverr” for its Chromium): only a new image of it has the fix. */
  inside: z.string().min(1).max(120).optional(),
});
export type SecurityCardPlace = z.infer<typeof SecurityCardPlace>;

/** How many known problems a finding has, by how bad they are. `more`: at least this many, the list was cut. */
export const SecurityCounts = z.object({
  critical: z.number().int().nonnegative(),
  high: z.number().int().nonnegative(),
  medium: z.number().int().nonnegative(),
  low: z.number().int().nonnegative(),
  unknown: z.number().int().nonnegative(),
  /** Of all of them, how many attackers already use. */
  exploited: z.number().int().nonnegative(),
  more: z.boolean(),
});
export type SecurityCounts = z.infer<typeof SecurityCounts>;

export const SecurityCardItem = z.object({
  findingId: z.string().min(1).max(64),
  /** The software: “Chromium”, “spiceterm”. */
  name: z.string().min(1).max(120),
  state: SecurityCardState,
  importance: SecurityImportance,
  severity: SecuritySeverity,
  why: z.string().min(1).max(SECURITY_WHY_MAX).nullable(),
  places: z.array(SecurityCardPlace).max(40),
  /** The first version with the fix, when one is known. */
  fixed: z.string().min(1).max(120).nullable(),
  /** What gets it fixed, in a few words: “Update to 3.4.3”, “Restart to finish the update”. */
  fix: z.string().min(1).max(160).nullable(),
  counts: SecurityCounts,
  advisories: z
    .array(z.object({ id: z.string().min(1).max(40), url: z.string().url().max(300) }))
    .max(SECURITY_CARD_LINKS_MAX),
});
export type SecurityCardItem = z.infer<typeof SecurityCardItem>;

export const SecurityCard = z.object({
  kind: z.literal('security'),
  title: z.string().min(1).max(LOOK_TITLE_MAX),
  summary: z.string().max(LOOK_SUMMARY_MAX).nullable(),
  items: z.array(SecurityCardItem).min(1).max(SECURITY_CARD_ITEMS_MAX),
  /** The updates as one plan: waiting for the person's yes, being done, or done. Null: there is none yet. */
  plan: LookPlanView.nullable(),
});
export type SecurityCard = z.infer<typeof SecurityCard>;

/** Storage form: the findings by reference, with what was known when it was told for when a finding is long gone. */
export const StoredSecurityCard = z.object({
  kind: z.literal('security'),
  title: z.string().min(1).max(LOOK_TITLE_MAX),
  summary: z.string().max(LOOK_SUMMARY_MAX).nullable(),
  items: z.array(SecurityCardItem).min(1).max(SECURITY_CARD_ITEMS_MAX),
});
export type StoredSecurityCard = z.infer<typeof StoredSecurityCard>;

/** The parts of a version a person reads: `152.0.7977.82-1~deb12u1` is 152.0.7977.82, `v3.3.3` is 3.3.3. */
export function shortVersion(version: string): string {
  const upstream = version.replace(/^\d+:/, '').replace(/^v(?=\d)/, '');
  return /^\d+(?:\.\d+)+/.exec(upstream)?.[0] ?? upstream;
}

/**
 * How far behind the fix a version is, in releases of its first number that differs: 152.0 to 156.0 is 4 of the first,
 * 3.3.3 to 3.4.0 is 1 of the second. Null when either can't be read that way or it isn't behind.
 */
export function versionsBehind(installed: string, fixed: string): { part: number; count: number } | null {
  const read = (v: string) => {
    const short = shortVersion(v);
    return /^\d+(?:\.\d+)*$/.test(short) ? short.split('.').map(Number) : null;
  };
  const a = read(installed);
  const b = read(fixed);
  if (!a || !b) return null;
  for (let part = 0; part < Math.max(a.length, b.length); part++) {
    const count = (b[part] ?? 0) - (a[part] ?? 0);
    if (count !== 0) return count > 0 ? { part, count } : null;
  }
  return null;
}
