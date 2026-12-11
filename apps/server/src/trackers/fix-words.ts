/**
 * Thread messages posted while following a tracker fix through review, merge, release, and live checks.
 * Re-exported through `fixes.ts` so callers keep one entry point.
 */

/** “[PR #52](…)”, or “PR #52” without its address. */
export function prLink(prNumber: number, url: string | null): string {
  return url ? `[PR #${prNumber}](${url})` : `PR #${prNumber}`;
}

/** “Acme Desk 2.4” in brackets, when the version is known. */
function versionOf(version: string | null, product: string): string {
  return version?.trim() ? ` (${product} ${version.trim()})` : '';
}

/** Why the customer wasn't told, in the thread's words. */
export type NotTold =
  | { why: 'asks' }
  | { why: 'off' }
  | { why: 'resolved'; label: string; product: string }
  | { why: 'refused'; text: string; product: string };

export function notToldText(n: NotTold): string {
  switch (n.why) {
    case 'asks':
      return 'The customer wasn’t told: this automation asks before replying to customers, so tell them on the run page.';
    case 'off':
      return 'The customer wasn’t told: this automation doesn’t reply to customers, so tell them on the run page.';
    case 'resolved':
      return `The customer wasn’t told: the report is ${n.label} in ${n.product}.`;
    case 'refused':
      return `The customer wasn’t told: ${n.product} refused it (${n.text.replace(/[.\s]+$/, '')}), so tell them on the run page.`;
  }
}

export const FIX_WORDS = {
  /** Opened pull request when replies are enabled. */
  opened(link: string, alreadyOpen: boolean, developmentHost: string | null): string {
    const where = alreadyOpen ? `${link} was already open.` : `Opened ${link}.`;
    return developmentHost
      ? `${where} The customer hears once the fix is live on ${developmentHost}.`
      : `${where} The customer hears once it’s merged.`;
  },
  /** Merged pull request when replies are enabled. */
  merged(link: string, developmentHost: string): string {
    return `${link} was merged. The customer hears once it’s live on ${developmentHost}.`;
  },
  /** Merged pull request without automatic customer replies. */
  mergedQuiet(link: string, number: number, product: string): string {
    return `${link} was merged. If the customer should hear, set ${product} #${number} to “Fixed, waiting for a release” on the run page.`;
  },
  /** Where the fix went live and what the customer heard. */
  live(
    where: { host: string; version: string | null; product: string } | { merged: string },
    told: 'try' | 'coming' | NotTold,
    ready = false,
  ): string {
    const head =
      'merged' in where
        ? `${where.merged} was merged`
        : ready
          ? `The fix is ready for customers’ computers on ${where.host}${versionOf(where.version, where.product)}`
          : `The fix is live on ${where.host}${versionOf(where.version, where.product)}`;
    if (told === 'try')
      return ready
        ? `${head}, so the customer was told how to get it and asked to try it.`
        : `${head}, so the customer was told and asked to try it.`;
    if (told === 'coming')
      return `${head}, so the customer was told it’s fixed and comes with the next update.`;
    return `${head}. ${notToldText(told)}`;
  },
  closed(link: string, replies: boolean): string {
    return replies
      ? `${link} was closed without merging, so the customer isn’t told it’s fixed.`
      : `${link} was closed without merging.`;
  },
  deviceAgent(link: string, told: 'told' | NotTold): string {
    const head = `${link} changes what reaches customers with a release of its own`;
    return told === 'told'
      ? `${head}, so the customer was told it’s fixed and comes with a coming update.`
      : `${head}. ${notToldText(told)}`;
  },
  stopped(connection: string, number: number): string {
    return `Stopped waiting for the fix of ${connection} #${number} to go live after 90 days: tell the customer on the run page once it is.`;
  },
  /** A fix that went live with another fix of the same report: the customer heard about both in that one's notice. */
  toldWith(
    where: { host: string; version: string | null; product: string },
    other: string,
    ready: boolean,
  ): string {
    const what = ready ? 'ready for customers’ computers' : 'live';
    return `The fix is ${what} on ${where.host}${versionOf(where.version, where.product)}. The customer was told once, with ${other}’s fix.`;
  },
  /** A fix told at its merge that it comes with a release of its own, now in such a release. */
  separateArrived(host: string, version: string | null, product: string): string {
    return `The fix is ready for customers’ computers on ${host}${versionOf(version, product)}. The customer heard at its merge that it comes with an update, so the report was only marked as released.`;
  },
  releasing(host: string, version: string | null, product: string, allReporters = false): string {
    const who = allReporters ? 'Bug fixes for this tracker' : 'This reporter’s fixes';
    return `The fix is live on ${host}${versionOf(version, product)}. ${who} go straight to production, so T3 Code is releasing it now. The customer hears once it’s live there.`;
  },
  /** Starting a straight-to-production release directly from a merged commit before development runs it. */
  releasingFromMerge(host: string, allReporters: boolean, link?: string): string {
    const head = link ? `${link} was merged.` : `${host} doesn’t run the fix yet.`;
    const who = allReporters ? 'Bug fixes for this tracker' : 'This reporter’s fixes';
    return `${head} ${who} go straight to production, so T3 Code is running the release procedure now. The customer hears once it’s live there.`;
  },
  /** A chosen reporter's fix live on development while another release of the repository is under way. */
  releaseWaits(host: string, version: string | null, product: string): string {
    return `The fix is live on ${host}${versionOf(version, product)}. Another production release is under way, so T3 Code releases this one once that’s done. The customer hears once it’s live there.`;
  },
  releaseWaitsFromMerge(host: string, link?: string): string {
    const head = link ? `${link} was merged.` : `${host} doesn’t run the fix yet.`;
    return `${head} Another production release is under way, so T3 Code releases this one once that’s done. The customer hears once it’s live there.`;
  },
  /** A chosen reporter's fix live on development while other reports going straight to production are being fixed. */
  releaseHeld(host: string, version: string | null, product: string, numbers: number[]): string {
    const which =
      numbers.length === 1
        ? `Report #${numbers[0]} also goes straight to production and is`
        : `Reports ${numbers
            .slice(0, -1)
            .map((n) => `#${n}`)
            .join(', ')} and #${numbers.at(-1)} also go straight to production and are`;
    return `The fix is live on ${host}${versionOf(version, product)}. ${which} still being fixed, so T3 Code releases them together, or this one alone after two hours. The customer hears once it’s live there.`;
  },
  releaseHeldFromMerge(host: string, numbers: number[], link?: string): string {
    const head = link ? `${link} was merged.` : `${host} doesn’t run the fix yet.`;
    const which =
      numbers.length === 1
        ? `Report #${numbers[0]} also goes straight to production and is`
        : `Reports ${numbers
            .slice(0, -1)
            .map((n) => `#${n}`)
            .join(', ')} and #${numbers.at(-1)} also go straight to production and are`;
    return `${head} ${which} still being fixed, so T3 Code releases them together, or this one alone after two hours. The customer hears once it’s live there.`;
  },
  /** A held fix the release for another such report takes along. */
  releaseJoins(number: number): string {
    return `T3 Code is releasing report #${number}’s fix to production now, and this one goes along.`;
  },
  /** A held fix whose release starts: nothing else is being fixed, or the others took too long. */
  releasingAfterHold(late: boolean): string {
    return late
      ? 'The other reports are taking longer than two hours, so T3 Code is releasing this fix to production now. Theirs follow in a later release.'
      : 'No other report that goes straight to production is being fixed now, so T3 Code is releasing this fix.';
  },
  /** The release it waited for is done and production still lacks this fix. */
  releasingAfterWait(): string {
    return 'The other production release is done and production doesn’t have this fix yet, so T3 Code is releasing it now.';
  },
  /** A stopped release goes again for what development runs now. */
  releasingAgain(host: string, version: string | null, product: string): string {
    return `${host} now runs a newer version with the fix${versionOf(version, product)}, so T3 Code is trying the production release again.`;
  },
  releasingAgainFromMerge(): string {
    return 'T3 Code is trying the production release again.';
  },
  /** A stopped release's thread went on after the stop. */
  releaseGoesOn(): string {
    return 'The production release went on in T3 Code after it stopped, so Whombat follows it again.';
  },
  /** The release stopped, and what the customer heard instead. */
  releaseStopped(why: string, told: 'told' | NotTold): string {
    const head = `The production release stopped before production ran the fix: ${why}.`;
    return told === 'told'
      ? `${head} The customer was told it’s fixed and comes with the next update.`
      : `${head} ${notToldText(told)}`;
  },
  releaseStoppedFromMerge(why: string): string {
    return `The production release stopped before production ran the fix: ${why}.`;
  },
};
