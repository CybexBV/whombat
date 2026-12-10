import {
  BURROW_PURPOSE_LIST,
  type BurrowAccent,
  type BurrowPurpose,
  type BurrowPurposePreset,
  splitSuggestionFor,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from '../i18n/catalog';
import { UNIFIED_WORDS } from '../i18n/messages/unified';

/** Localized words of several Whombats in one app: the name's menu, purposes, nudges, the handoff and sign-in. */
export function unifiedWords(locale?: string | null) {
  const w = clientTree(locale, UNIFIED_WORDS);
  return {
    ...w,
    switcher: {
      ...w.switcher,
      allLine: (count: number) =>
        count === 1 ? w.switcher.allLineOne : interpolate(w.switcher.allLineMany, { count }),
      waiting: (count: number) =>
        count === 1 ? w.switcher.waitingOne : interpolate(w.switcher.waitingMany, { count }),
      elsewhere: (count: number) =>
        count === 1 ? w.switcher.elsewhereOne : interpolate(w.switcher.elsewhereMany, { count }),
      label: (name: string) => interpolate(w.switcher.label, { name }),
      agentOn: (agent: string, whombat: string) => interpolate(w.switcher.agentOn, { agent, whombat }),
      unreachable: (names: readonly string[]) =>
        names.length === 0
          ? null
          : names.length === 1
            ? interpolate(w.switcher.unreachableOne, { names: names[0] as string })
            : interpolate(w.switcher.unreachableMany, { names: names.join(', ') }),
      onItMany: (names: string) => interpolate(w.switcher.onItMany, { names }),
      openIn: (name: string) => interpolate(w.switcher.openIn, { name }),
      settingsOn: (name: string) => interpolate(w.switcher.settingsOn, { name }),
      profileOn: (name: string) => interpolate(w.switcher.profileOn, { name }),
      allSearchAsk: (agent: string, whombat: string) =>
        interpolate(w.switcher.allSearchAsk, { agent, whombat }),
    },
    purpose: {
      ...w.purpose,
      promptTitle: (name: string) => interpolate(w.purpose.promptTitle, { name }),
    },
    handoff: {
      ...w.handoff,
      title: (name: string) => interpolate(w.handoff.title, { name }),
      directBanner: (name: string, host: string) => interpolate(w.handoff.directBanner, { name, host }),
      unfamiliarBody: (host: string, fingerprint: string) =>
        interpolate(w.handoff.unfamiliarBody, { host, fingerprint }),
    },
    signIn: {
      ...w.signIn,
      linkAllMeta: (names: readonly string[]) =>
        interpolate(w.signIn.linkAllMeta, { names: names.join(', ') }),
      unlockName: (name: string) => interpolate(w.signIn.unlockName, { name }),
      unlockSheetTitle: (name: string) => interpolate(w.signIn.unlockSheetTitle, { name }),
      subdomainMovedBody: (name: string) => interpolate(w.signIn.subdomainMovedBody, { name }),
      handoffConnecting: (name: string) => interpolate(w.signIn.handoffConnecting, { name }),
      handoffConfirmBtn: (name: string) => interpolate(w.signIn.handoffConfirmBtn, { name }),
      handoffSignIn: (name: string) => interpolate(w.signIn.handoffSignIn, { name }),
    },
    migration: {
      ...w.migration,
      boxesProgress: (done: number, total: number) => interpolate(w.migration.boxesProgress, { done, total }),
      boxRetireConfirm: (names: readonly string[]) =>
        interpolate(w.migration.boxRetireConfirm, { names: names.join(', ') }),
      tidySafeItemBox: (names: readonly string[]) =>
        interpolate(w.migration.tidySafeItemBox, { names: names.join(', ') }),
      tidySafeItemControl: (names: readonly string[]) =>
        interpolate(w.migration.tidySafeItemControl, { names: names.join(', ') }),
      tidyHoldOffline: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldOffline, { names: names.join(', ') }),
      tidyHoldLocked: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldLocked, { names: names.join(', ') }),
      tidyHoldBackups: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldBackups, { names: names.join(', ') }),
      tidyHoldRetire: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldRetire, { names: names.join(', ') }),
      tidyHoldUpdate: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldUpdate, { names: names.join(', ') }),
      tidyHoldRetiredKit: (names: readonly string[]) =>
        interpolate(w.migration.tidyHoldRetiredKit, { names: names.join(', ') }),
      tidyRemoveControlConfirm: (names: readonly string[]) =>
        interpolate(w.migration.tidyRemoveControlConfirm, { names: names.join(', ') }),
      guides: [
        {
          id: '1password' as const,
          name: w.migration.guide1Password,
          steps: [
            w.migration.guide1PasswordSteps.step1,
            w.migration.guide1PasswordSteps.step2,
            w.migration.guide1PasswordSteps.step3,
          ],
        },
        {
          id: 'apple' as const,
          name: w.migration.guideApple,
          steps: [
            w.migration.guideAppleSteps.step1,
            w.migration.guideAppleSteps.step2,
            w.migration.guideAppleSteps.step3,
          ],
        },
        {
          id: 'google' as const,
          name: w.migration.guideGoogle,
          steps: [
            w.migration.guideGoogleSteps.step1,
            w.migration.guideGoogleSteps.step2,
            w.migration.guideGoogleSteps.step3,
          ],
        },
      ],
    },
    passkeyBanner: {
      ...w.passkeyBanner,
      legacyTitle: (host: string) => interpolate(w.passkeyBanner.legacyTitle, { host }),
      moveTitle: (host: string) => interpolate(w.passkeyBanner.moveTitle, { host }),
    },
  } as const;
}

export interface PurposeCardView {
  preset: BurrowPurposePreset;
  purpose: BurrowPurpose;
  accent: BurrowAccent;
  label: string;
  summary: string;
  defaults: string;
}

/** The 6 purpose cards with their preset defaults and localized plain-English copy. */
export function purposeCards(locale?: string | null): PurposeCardView[] {
  const w = unifiedWords(locale);
  return BURROW_PURPOSE_LIST.map((preset) => {
    const copy = w.purposes[preset.id];
    return {
      preset,
      purpose: preset.id,
      accent: preset.defaultAccent,
      label: copy.label,
      summary: copy.summary,
      defaults: copy.defaults,
    };
  });
}

export interface WhyMultiplePoint {
  id: 'isolation' | 'team' | 'focus' | 'updates';
  title: string;
  body: string;
}

/** Four plain-English reasons to run separate purpose-built Whombats. */
export function whyMultipleWhombats(locale?: string | null): {
  title: string;
  intro: string;
  points: WhyMultiplePoint[];
} {
  const p = unifiedWords(locale).purpose;
  return {
    title: p.whyTitle,
    intro: p.whyIntro,
    points: [
      { id: 'isolation', title: p.whyIsolationTitle, body: p.whyIsolationBody },
      { id: 'team', title: p.whyTeamTitle, body: p.whyTeamBody },
      { id: 'focus', title: p.whyFocusTitle, body: p.whyFocusBody },
      { id: 'updates', title: p.whyUpdatesTitle, body: p.whyUpdatesBody },
    ],
  };
}

export interface SplitNudgeView {
  recommendedPurpose: BurrowPurpose;
  recommendedAccent: BurrowAccent;
  title: string;
  body: string;
  addLabel: string;
  keepLabel: string;
}

/**
 * Calm contextual suggestion to keep a separate Whombat when connecting a different domain
 * (e.g. Freshdesk, GitHub/T3 Code, Finance, or Homelab servers) onto a Whombat with another purpose.
 */
export type SplitNudgeTarget = Parameters<typeof splitSuggestionFor>[1];

export function splitNudgeFor(
  currentPurpose: BurrowPurpose | null | undefined,
  target: SplitNudgeTarget,
  currentName: string,
  locale?: string | null,
): SplitNudgeView | null {
  const recommended = splitSuggestionFor(currentPurpose, target);
  if (!recommended) return null;
  const w = unifiedWords(locale);
  const purposeLabel = w.purposes[recommended].label;
  const bodyTemplate =
    recommended === 'home'
      ? w.nudge.homeBody
      : recommended === 'helpdesk'
        ? w.nudge.helpdeskBody
        : recommended === 'software'
          ? w.nudge.softwareBody
          : recommended === 'finance'
            ? w.nudge.financeBody
            : w.nudge.homelabBody;
  const preset = BURROW_PURPOSE_LIST.find((p) => p.id === recommended);
  return {
    recommendedPurpose: recommended,
    recommendedAccent: preset?.defaultAccent ?? 'slate',
    title: interpolate(w.nudge.title, { purpose: purposeLabel }),
    body: interpolate(bodyTemplate, { name: currentName }),
    addLabel: interpolate(w.nudge.addDedicated, { purpose: purposeLabel }),
    keepLabel: interpolate(w.nudge.keepHere, { name: currentName }),
  };
}
