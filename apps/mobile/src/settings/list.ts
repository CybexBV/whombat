/**
 * The Settings tab's lines: the AI sign-in's, a managed Whombat's from its Overview, the demo world's, and the tab's dot
 * when the AI sign-in or the Whombat needs the person. The list's rows are `pages.ts`'s. Pure: the screen and the bar
 * read the facts.
 */

import { settingsListWords } from '@whombat/client';
import { updateStateWords } from '@whombat/client/managed';
import { type AgentProvider, providerLabels } from '@whombat/core';
import { formatLocaleList } from '@whombat/core/i18n';
import type { AppMode } from '../data/config';
import { mobileTranslator } from '../i18n/translate';
import type { AiProviderCardView } from './ai';

/** Something in a part isn't fine: the row's line in this colour, and a dot beside it. */
export type SettingsTone = 'warn' | 'bad';

export function settingsText(locale?: string) {
  const { t } = mobileTranslator(locale);
  return {
    title: settingsListWords(locale).title,
    theme: t('list.settingsText.theme'),
    /** The tab's TalkBack words while its dot shows. */
    needsYou: t('list.settingsText.needsYou'),
    updateReady: t('list.settingsText.updateReady'),
    demo: t('list.settingsText.demo'),
  } as const;
}
export const SETTINGS_TEXT = settingsText();

/** What the tab's dot reads; a part's facts are undefined while they load and null where they can't be read. */
export interface SettingsFacts {
  /** The assistant's name and what it runs on, undefined until the bootstrap has it. */
  agent?: { name: string; provider: AgentProvider } | null;
  ai?: readonly Pick<AiProviderCardView, 'name' | 'tone' | 'status' | 'trouble'>[] | null;
}

/** A row's line: what needs the viewer first, else how it is. */
export interface ApplianceLine {
  value: string;
  tone: SettingsTone | null;
}

/**
 * A sign-in in trouble (expired, revoked, out of quota) by its name and state; none signed in at all says so; else who is
 * signed in (“Claude Code signed in”). A second provider nobody uses isn't a problem.
 */
export function aiLine(
  cards: NonNullable<SettingsFacts['ai']>,
  locale?: string | null,
): ApplianceLine | null {
  const { t } = mobileTranslator(locale);
  const trouble = cards.find((c) => c.trouble);
  if (trouble)
    return { value: `${trouble.name}: ${trouble.status}`, tone: trouble.tone === 'bad' ? 'bad' : 'warn' };
  const ready = cards.filter((c) => c.tone === 'ok').map((c) => c.name);
  if (cards.length > 0 && ready.length === 0) return { value: t('settings2.list.notSignedIn'), tone: 'warn' };
  if (ready.length === 0) return null;
  return { value: t('settings2.list.signedIn', { names: formatLocaleList(ready, locale) }), tone: null };
}

/**
 * The assistant's line: its AI sign-in in trouble first (its AI sign-in is on its page), else what it runs on
 * (“Claude Code”, “A model on your network”).
 */
export function assistantLine(
  f: Pick<SettingsFacts, 'agent' | 'ai'>,
  locale?: string | null,
): ApplianceLine | null {
  const ai = f.ai ? aiLine(f.ai, locale) : null;
  if (ai?.tone) return ai;
  return f.agent ? { value: providerLabels(locale)[f.agent.provider], tone: null } : null;
}

/**
 * The Settings tab's dot: `bad` or `warn` when the assistant's AI sign-in or This Whombat needs the viewer
 * (Connections and Watch have their own tabs for what they look after), else `ok` while a newer app is ready, else none.
 */
export function settingsTabDot(input: {
  agent: ApplianceLine | null;
  appliance: ApplianceLine | null;
  update: boolean;
}): 'ok' | SettingsTone | null {
  const tones = [input.agent?.tone, input.appliance?.tone];
  if (tones.includes('bad')) return 'bad';
  if (tones.includes('warn')) return 'warn';
  return input.update ? 'ok' : null;
}

type OverviewDot = 'ok' | 'warn' | 'bad' | 'mut';

/**
 * A managed Whombat's line from the shared Overview: the first thing that needs the viewer, else one that
 * isn't fine, else its update and backups (“Up to date · Backed up”). An update that waits for the owner's yes
 * (`ready`, the release `updateReady` names) says “Update ready”: only something broken comes before it. The tab's dot
 * reads it, and the list's How it's doing row without the update (Updates has its own row).
 */
export function managedApplianceLine(
  overview: {
    needsYou: readonly { dot: OverviewDot; title: string }[];
    glance: readonly { key: string; dot: OverviewDot; title: string; state?: string }[];
  },
  ready: string | null = null,
  locale?: string | null,
): ApplianceLine {
  // The About row's title names the page; its `state` says how the updates stand.
  const said = (g: { title: string; state?: string }) => g.state ?? g.title;
  const broken = [...overview.needsYou, ...overview.glance].some((item) => item.dot === 'bad');
  if (ready && !broken) return { value: updateStateWords(locale).ready, tone: 'warn' };
  const off = overview.needsYou[0] ?? overview.glance.find((g) => g.dot === 'bad' || g.dot === 'warn');
  if (off) return { value: said(off), tone: off.dot === 'bad' ? 'bad' : 'warn' };
  const parts = ['update', 'backups'].flatMap((key) => {
    const g = overview.glance.find((item) => item.key === key);
    return g ? said(g) : [];
  });
  return {
    value: parts.length ? parts.join(' · ') : mobileTranslator(locale).t('settings2.list.allFine'),
    tone: null,
  };
}

/** The demo world's line (it has no Whombat to ask). */
export function demoApplianceLine(mode: AppMode, locale?: string | null): ApplianceLine | null {
  return mode === 'fixtures' ? { value: settingsText(locale ?? undefined).demo, tone: null } : null;
}
