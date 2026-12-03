/**
 * Settings → the assistant → Council (Whombat docs/decisions/council.md), shared by web and the phone: the words and how
 * a seat of T3 Code's council reads (its provider, model and effort, or why it can't run now). T3 Code's council skill
 * decides who sits and how the council runs, so the page only shows it.
 */
import { type CouncilProviderOption, type CouncilSeatSetup, EFFORT_LABELS } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { clientTree } from './i18n/catalog';
import { CARDS_AREA_WORDS } from './i18n/messages/chatWork/cards';

/** Settings → the assistant → Council's words, in a locale (English when none). */
export function councilSetupWords(locale?: string | null) {
  const w = clientTree(locale, CARDS_AREA_WORDS).councilSetup;
  return {
    title: w.title,
    intro: (assistant: string) => interpolate(w.intro, { assistant }),
    /** Above the seats: who sits is T3 Code's council. */
    sits: w.sits,
    /** Under the seats: T3 Code's council skill decides who sits and how it runs. */
    sitsHint: w.sitsHint,
    /** No council has sat yet and T3 Code can't be asked. */
    sitsUnknown: w.sitsUnknown,
    notAvailable: w.notAvailable,
    /** The model is there, but no longer thinks at the chosen level. */
    effortNotAvailable: w.effortNotAvailable,
    /** Why the choices are missing. */
    t3: { not_connected: w.t3.not_connected, unreachable: w.t3.unreachable },
    /** The council couldn't be read. */
    loadFailed: w.loadFailed,
    /** “Claude Opus 5.5 · Extra high”. */
    seatLine: (model: string, effort: string | null) => (effort ? `${model} · ${effort}` : model),
  };
}

/** Settings → the assistant → Council's words, in English. */
export const COUNCIL_SETUP_WORDS = councilSetupWords();
const COUNCIL_SETUP_TEXT = COUNCIL_SETUP_WORDS;

/** Efforts T3 Code's models take beyond the agent's own (`EFFORT_LABELS`). */
const MORE_EFFORTS: Record<string, string> = {
  minimal: 'Minimal',
  ultracode: 'Ultracode',
  ultrathink: 'Ultrathink',
};

/** An effort in words (“Extra high”); a value nobody named yet as it is, its first letter up. */
export function effortWord(value: string | null): string | null {
  if (!value) return null;
  return (
    (EFFORT_LABELS as Record<string, string>)[value] ??
    MORE_EFFORTS[value] ??
    `${value[0]?.toUpperCase() ?? ''}${value.slice(1)}`
  );
}

/** How a seat reads in the list. */
export interface CouncilSeatView {
  provider: string;
  model: string;
  effort: string | null;
  line: string;
  /** T3 Code can run it now, at its effort (true when it can't be asked: nothing is known to be wrong). */
  available: boolean;
  /** Why not, in words; null when it can. */
  note: string | null;
}

export function councilSeatView(
  seat: CouncilSeatSetup,
  options: readonly CouncilProviderOption[] | null,
  locale?: string | null,
): CouncilSeatView {
  const COUNCIL_SETUP_WORDS = locale ? councilSetupWords(locale) : COUNCIL_SETUP_TEXT;
  const provider = options?.find((p) => p.id === seat.provider);
  const model = provider?.models.find((m) => m.id === seat.model);
  const effort = effortWord(seat.effort);
  // Its usual effort always works; a chosen one only while the model still takes it.
  const effortOk = !model || seat.effort === null || model.efforts.includes(seat.effort);
  // The names T3 Code gives now, else the ones kept when it was saved, else its ids.
  const modelName = model?.label ?? seat.modelLabel ?? seat.model;
  return {
    provider: provider?.name ?? seat.providerName ?? seat.provider,
    model: modelName,
    effort,
    line: COUNCIL_SETUP_WORDS.seatLine(modelName, effort),
    available: options === null || (!!model && effortOk),
    note:
      options === null
        ? null
        : !model
          ? COUNCIL_SETUP_WORDS.notAvailable
          : effortOk
            ? null
            : COUNCIL_SETUP_WORDS.effortNotAvailable,
  };
}
