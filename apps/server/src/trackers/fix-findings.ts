/**
 * Fix-following helpers specific to proactive monitoring findings (`tracker_fixes.kind === 'finding'`):
 * findings never send notices to customers, never trigger `releaseFor`, and tell the person in one line
 * in the run's thread once the target environment runs the fix.
 */
import type { TrackerFixState } from '@whombat/core';

/** The marker a finding fix's pull request names its finding by (`TRACKER_FINDING_PR_MARKER` rendered). */
export const FINDING_MARKER_RE = /<!--\s*whombat-tracker-finding:([A-Za-z0-9_-]{1,100}):(\d{1,12})\s*-->/g;

export function findingStoppedLine(label: string, number: number): string {
  return `Stopped following the fix for ${label} finding #${number} — it wasn’t live after 90 days.`;
}

export function findingClosedLine(link: string): string {
  return `Closed ${link} without merging.`;
}

export function findingNotLiveText(label: string, number: number, host: string): string {
  return `The fix for ${label} finding #${number} was merged over an hour ago, but as far as Whombat can see ${host} doesn’t run it yet. It needs you.`;
}

export function findingGitHubErrorText(label: string, number: number): string {
  return `The fix for ${label} finding #${number} was merged over an hour ago, but GitHub keeps not answering about it. It needs you.`;
}

export function findingLiveLine(host: string, version: string | null, product: string): string {
  const ver = version ? ` (${product} ${version})` : '';
  return `The fix is live on ${host}${ver}.`;
}

export function findingMergePatch(args: {
  merged: {
    mergeSha: string | null;
    mergedAt: string;
    prUrl: string | null;
    separate?: 'only' | 'also' | 'none';
  };
  deviceAgent: boolean;
  separateNote: string;
  hasDevelopment: boolean;
  link: string;
  saidMerge: boolean;
}): {
  set: Record<string, unknown>;
  line: string | null;
} {
  if (args.deviceAgent) {
    return {
      set: { ...args.merged, state: 'stopped' as TrackerFixState, note: args.separateNote },
      line: `Merged ${args.link}. It ships in a separate release.`,
    };
  }
  return {
    set: {
      ...args.merged,
      state: (args.hasDevelopment ? 'merged' : 'development') as TrackerFixState,
      note: null,
    },
    line: args.saidMerge ? null : `Merged ${args.link}.`,
  };
}

export function findingStagePatch(args: {
  stage: 'development' | 'production';
  final: boolean;
  host: string;
  version: string | null;
  product: string;
  at: string;
}): {
  set: Record<string, unknown>;
  line: string | null;
} {
  return {
    set: {
      state: (args.final ? 'live' : 'development') as TrackerFixState,
      ...(args.stage === 'development'
        ? { developmentHost: args.host, developmentVersion: args.version, developmentAt: args.at }
        : { productionHost: args.host, productionVersion: args.version, productionAt: args.at }),
      note: null,
    },
    line: args.final ? findingLiveLine(args.host, args.version, args.product) : null,
  };
}
