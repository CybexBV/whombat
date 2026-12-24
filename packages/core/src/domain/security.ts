/**
 * Known security problems in what the person runs (Whombat docs/decisions/security-watch.md): every hour the box reads
 * the public lists of security problems, compares them on the box itself with what is installed on the servers and
 * which versions the connected services run, and has the assistant judge what matches. What affects the person and is
 * serious is told once, with the updates as one plan; the rest is on the Security page. The page's words are the
 * server's, in the person's language.
 */
import { z } from 'zod';
import { ConversationId, MessageId } from '../ids.js';
import { Timestamp } from './common.js';
import { HomeHref } from './home-href.js';
import { LOOK_SUMMARY_MAX, LOOK_TITLE_MAX } from './look-research.js';

/** How bad the advisory says it is (CVSS: 9.0 and up, 7.0, 4.0, below); `unknown` without a score. */
export const SECURITY_SEVERITIES = ['critical', 'high', 'medium', 'low', 'unknown'] as const;
export const SecuritySeverity = z.enum(SECURITY_SEVERITIES);
export type SecuritySeverity = z.infer<typeof SecuritySeverity>;

/** How important an update is here, distinct from the advisory’s score. */
export const SecurityImportance = z.enum(['low', 'medium', 'high', 'extra high']);
export type SecurityImportance = z.infer<typeof SecurityImportance>;

/**
 * Where a finding is on the page: `now` it affects the person and is worth doing soon, `later` an update for a
 * convenient moment (or one the assistant couldn't tell about), `fine` looked at and it doesn't affect them, `ignored`
 * the person said so.
 */
export const SECURITY_GROUPS = ['now', 'later', 'fine', 'ignored'] as const;
export const SecurityGroup = z.enum(SECURITY_GROUPS);
export type SecurityGroup = z.infer<typeof SecurityGroup>;

/** What the assistant said about a finding. */
export const SECURITY_VERDICTS = ['affects', 'not_affected', 'unsure'] as const;
export const SecurityVerdict = z.enum(SECURITY_VERDICTS);
export type SecurityVerdict = z.infer<typeof SecurityVerdict>;

/** The longest reason the assistant gives for one finding. */
export const SECURITY_WHY_MAX = 240;
/** At most this many findings in one turn. */
export const SECURITY_ITEMS_MAX = 8;
/** At most this many advisories told per finding. */
export const SECURITY_ADVISORIES_MAX = 8;

/** A CVE's id as people write it. */
export const CveId = z.string().regex(/^CVE-\d{4}-\d{4,7}$/);

/** One place the software runs. */
export const SecurityTarget = z.object({
  /** The server or connection (`server:pve-02`, `connection:con_…`). */
  thing: z.string().min(3).max(220),
  /** “pve-02”, “Immich on nas-01”. */
  name: z.string().min(1).max(160),
  href: HomeHref.optional(),
  /** The version that runs there; absent when only the waiting update is known. */
  installed: z.string().min(1).max(120).optional(),
});
export type SecurityTarget = z.infer<typeof SecurityTarget>;

/** One finding: one piece of software with every known problem that matches it, and where it runs. */
export const SecurityFinding = z.object({
  id: z.string().min(1).max(64),
  /** “spiceterm”, “Immich”. */
  title: z.string().min(1).max(120),
  /** In one or two sentences: what it means for the person, or why it doesn't. */
  words: z.string().min(1).max(400),
  /** “Update to 3.4.3”; absent when no fixed version is known. */
  fix: z.string().min(1).max(160).optional(),
  severity: SecuritySeverity,
  /** The severity in words (“Critical”), as the page's tag says it. */
  severityWords: z.string().min(1).max(40),
  /** Attackers already use it, according to CISA's list. */
  exploited: z.boolean(),
  group: SecurityGroup,
  /** The assistant is looking at it now. */
  checking: z.boolean(),
  targets: z.array(SecurityTarget).max(40),
  /** The advisories behind it, worst first, each with its public page. */
  advisories: z.array(z.object({ id: z.string().min(1).max(40), url: z.string().url().max(300) })).max(12),
  /** How many more advisories there are. */
  more: z.number().int().nonnegative(),
  foundAt: Timestamp,
  /** The question “Ask Dusty” starts with. */
  ask: z.string().min(1).max(300),
  /**
   * Whombat can update it itself (session minor 148): `ready` for the person's yes (`things.updateSecurity`), `doing` it
   * now. Absent: the person updates it, or an older Whombat.
   */
  update: z.enum(['ready', 'doing']).optional(),
  /** The thread it was told in. */
  thread: z.object({ conversationId: ConversationId, threadRootId: MessageId }).optional(),
});
export type SecurityFinding = z.infer<typeof SecurityFinding>;

/**
 * A place Whombat compares: `read` everything it can see there, `partly` some of it (the words say what is missing),
 * `unread` it couldn't read it now, `unsupported` it can't compare this kind of system (a Mac, a Windows PC, a cloud
 * service).
 */
export const SecurityPlaceState = z.enum(['read', 'partly', 'unread', 'unsupported']);
export type SecurityPlaceState = z.infer<typeof SecurityPlaceState>;

export const SecurityPlace = z.object({
  thing: z.string().min(3).max(220).optional(),
  name: z.string().min(1).max(120),
  state: SecurityPlaceState,
  words: z.string().min(1).max(300),
  href: HomeHref.optional(),
});
export type SecurityPlace = z.infer<typeof SecurityPlace>;

/** `things.updateSecurity`: update what these findings name, everywhere Whombat can. The press is the yes. */
export const SecurityUpdateInput = z.object({
  findingIds: z.array(z.string().min(1).max(64)).min(1).max(24),
});
export type SecurityUpdateInput = z.infer<typeof SecurityUpdateInput>;

/** Where it is carried out: the thread in the person's Chat that says how it goes. */
export const SecurityUpdateResult = z.object({ conversationId: ConversationId, threadRootId: MessageId });
export type SecurityUpdateResult = z.infer<typeof SecurityUpdateResult>;

/** `things.security`: the Security page. */
export const SecurityView = z.object({
  /** In the page's order: `now`, `later`, `fine`, `ignored`, each worst first. */
  findings: z.array(SecurityFinding).max(300),
  places: z.array(SecurityPlace).max(200),
  /** “1 thing to update now · 3 for later”, “Nothing you run has a known security problem.” */
  summary: z.string().min(1).max(200),
  /** What the page can't promise, in one or two sentences. */
  note: z.string().min(1).max(400),
  /** When the public lists were last read; null before the first time. */
  readAt: Timestamp.nullable(),
  /** The lists couldn't be read lately, in words. */
  problem: z.string().min(1).max(200).optional(),
});
export type SecurityView = z.infer<typeof SecurityView>;

/* The assistant's turn -------------------------------------------------------------------------------------------- */

/** One advisory as the turn reads it: strangers' words, always data. */
export const SecurityAdvisoryFacts = z.object({
  id: z.string().min(1).max(40),
  title: z.string().max(200),
  text: z.string().max(1200),
  score: z.number().min(0).max(10).nullable(),
  vector: z.string().max(200).optional(),
  exploited: z.boolean(),
  /** A public proof of concept exists, according to CISA's assessment. */
  poc: z.boolean().optional(),
  published: Timestamp.optional(),
});
export type SecurityAdvisoryFacts = z.infer<typeof SecurityAdvisoryFacts>;

/** One finding as the turn judges it, by its `ref` (`s1`…). */
export const SecurityCheckItem = z.object({
  ref: z.string().regex(/^s\d{1,2}$/),
  software: z.string().min(1).max(120),
  severity: SecuritySeverity,
  exploited: z.boolean(),
  /** The version that fixes it, when known. */
  fixed: z.string().max(120).optional(),
  advisories: z.array(SecurityAdvisoryFacts).max(SECURITY_ADVISORIES_MAX),
  moreAdvisories: z.number().int().nonnegative(),
  targets: z
    .array(
      z.object({
        name: z.string().min(1).max(160),
        installed: z.string().max(120).optional(),
        /** What Whombat knows about that place: its system, what of it the internet reaches, whether the fix waits. */
        facts: z.array(z.string().min(1).max(200)).max(8),
      }),
    )
    .max(10),
  moreTargets: z.number().int().nonnegative(),
});
export type SecurityCheckItem = z.infer<typeof SecurityCheckItem>;

/** `DispatchContext.security`: what a `security` turn judges. */
export const SecurityDispatchContext = z.object({
  items: z.array(SecurityCheckItem).min(1).max(SECURITY_ITEMS_MAX),
});
export type SecurityDispatchContext = z.infer<typeof SecurityDispatchContext>;

/** `security_report`'s input: a verdict per item and, when one is urgent, the message for the person. */
export const SecurityReportInput = z.object({
  items: z
    .array(
      z.object({
        ref: z.string().regex(/^s\d{1,2}$/),
        verdict: SecurityVerdict,
        /** It affects them and shouldn't wait for the next regular update. */
        urgent: z.boolean(),
        why: z.string().trim().min(1).max(SECURITY_WHY_MAX),
      }),
    )
    .min(1)
    .max(SECURITY_ITEMS_MAX),
  /** Only with an urgent item: what is wrong, in 3 to 10 words. */
  title: z.string().trim().min(1).max(LOOK_TITLE_MAX).optional(),
  /** Only with an urgent item: one to three plain sentences. */
  summary: z.string().trim().min(1).max(LOOK_SUMMARY_MAX).optional(),
});
export type SecurityReportInput = z.infer<typeof SecurityReportInput>;

/** The one tool a security check's turn is served. */
export const SECURITY_REPORT_TOOL_NAMES = ['security_report'] as const;

/* Pure helpers ---------------------------------------------------------------------------------------------------- */

/** The severity of a CVSS score. */
export function severityOfScore(score: number | null | undefined): SecuritySeverity {
  if (score === null || score === undefined || !Number.isFinite(score)) return 'unknown';
  if (score >= 9) return 'critical';
  if (score >= 7) return 'high';
  if (score >= 4) return 'medium';
  return 'low';
}

const SEVERITY_RANK: Readonly<Record<SecuritySeverity, number>> = {
  critical: 0,
  high: 1,
  unknown: 2,
  medium: 3,
  low: 4,
};

/** Worst first: critical, high, unknown, medium, low. */
export function compareSeverity(a: SecuritySeverity, b: SecuritySeverity): number {
  return SEVERITY_RANK[a] - SEVERITY_RANK[b];
}

/** The CVE ids a text names (“https://cve.now/CVE-2026-1234”), each once, in order. */
export function cveIdsIn(text: string): string[] {
  return [...new Set([...text.matchAll(/\bCVE-\d{4}-\d{4,7}\b/gi)].map((m) => m[0].toUpperCase()))];
}

/** The key of a security message's plan (`look_researches.look_key`): not a look, so no look's going ends it. */
const SECURITY_KEY = 'security:';
export function securityKey(id: string): string {
  return `${SECURITY_KEY}${id}`;
}
export function isSecurityKey(key: string): boolean {
  return key.startsWith(SECURITY_KEY);
}
