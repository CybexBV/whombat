import {
  BURROW_PURPOSE_LIST,
  type BurrowAccent,
  type BurrowPurpose,
  type BurrowPurposePreset,
  splitSuggestionFor,
} from '@whombat/core/domain';
import { interpolate } from '@whombat/core/i18n/engine';
import { unifiedWords } from './words';

export { unifiedWords };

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
