/**
 * The Security page (`things.security`, Whombat security-watch.md): the page's words in a locale, its groups and who a
 * question is about. The box says what each problem means, what fixes it and which places it compared, in the person's
 * language; the page adds only its own labels. Pure, for the web and the phone alike.
 */
import {
  type ChatSubject,
  SECURITY_GROUPS,
  type SecurityFinding,
  type SecurityGroup,
  type SecurityPlaceState,
  type SecuritySeverity,
  type SecurityView,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { formatUpdated } from '@whombat/core/text';
import { clientTree } from '../i18n/catalog';
import { SECURITY_PAGE_WORDS } from '../i18n/messages/security';
import type { StatusLevel } from './statusLevel';

/** Where the page is, in the web app and in the phone's links. */
export const SECURITY_PATH = '/security';

/** The page's words, in a locale (English when none is given). */
export function securityText(locale?: string | null) {
  const w = clientTree(locale, SECURITY_PAGE_WORDS);
  return {
    ...w,
    /** “Checked 12 minutes ago”. */
    checked: (at: string, now: Date | number, timeZone: string) =>
      interpolate(w.checked, { when: formatUpdated(at, now, timeZone, locale) }),
    checking: (name: string) => interpolate(w.checking, { name }),
    updating: (name: string) => interpolate(w.updating, { name }),
    more: (n: number) => interpolate(w.more, { n }),
    ignoredDone: (title: string) => interpolate(w.ignoredDone, { title }),
    backDone: (title: string) => interpolate(w.backDone, { title }),
  };
}

export interface SecurityGroupView {
  group: SecurityGroup;
  findings: SecurityFinding[];
  /** Folded closed until the person opens it: what asks nothing of them. */
  folded: boolean;
}

/** The findings by group, in the page's order, only the groups that have any. */
export function securityGroups(view: Pick<SecurityView, 'findings'>): SecurityGroupView[] {
  return SECURITY_GROUPS.map((group) => ({
    group,
    findings: view.findings.filter((f) => f.group === group),
    folded: group === 'fine' || group === 'ignored',
  })).filter((g) => g.findings.length > 0);
}

/** A severity's tag: critical and high stand out, the rest is quiet. */
export function severityTone(severity: SecuritySeverity): 'bad' | 'warn' | 'mut' {
  return severity === 'critical' ? 'bad' : severity === 'high' ? 'warn' : 'mut';
}

/** How each place shows: compared in full says nothing, the rest a mark beside its words. */
export const SECURITY_PLACE_LEVEL: Readonly<Record<SecurityPlaceState, StatusLevel>> = {
  read: 'connected',
  partly: 'learning',
  unread: 'needsLook',
  unsupported: 'learning',
};

/** The chat subject a finding's question is about: the first place it runs, when that is a server or a connection. */
export function securityAskSubject(finding: Pick<SecurityFinding, 'targets'>): ChatSubject | null {
  const target = finding.targets[0];
  const m = target ? /^(server|connection):(.+)$/.exec(target.thing) : null;
  if (!target || !m?.[2]) return null;
  return { kind: m[1] as 'server' | 'connection', id: m[2], name: target.name.slice(0, 120) };
}
