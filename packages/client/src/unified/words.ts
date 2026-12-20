/**
 * Localized words for unified multi-Whombat screens, kept separate from domain presets so boot code never imports
 * `@whombat/core/domain`.
 */
import { interpolate } from '@whombat/core/i18n/engine';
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
      searchHere: (name: string) => interpolate(w.switcher.searchHere, { name }),
      searchWhombat: (name: string) => interpolate(w.switcher.searchWhombat, { name }),
      searchHome: (name: string) => interpolate(w.switcher.searchHome, { name }),
      searchOne: (name: string) => interpolate(w.switcher.searchOne, { name }),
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
