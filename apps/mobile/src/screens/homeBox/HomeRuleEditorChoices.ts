/**
 * What the phone's automation editor (`HomeRuleEditor.tsx`) picks from beyond the home's devices: from Home API 2.21 its
 * helpers and events, for an owner or admin here on the home network or the box's own Link, and the notes under an
 * event that may not reach this automation. The scene editor keeps the home's own choices. Words and checks are
 * `@whombat/client/home-box`'s.
 */
import {
  type HomeEditorChoices,
  type HomeRuleWorkshopValues,
  homeRuleChoicesIn,
  homeRuleEditorWords,
  homeRuleEventNote,
  homeRuleEventNoteText,
  homeRuleWorkshopReach,
} from '@whombat/client/home-box';
import { useHomeRuleWorkshopValues } from '@whombat/client/home-box-app/react';
import { createContext, useMemo, useRef } from 'react';
import type { HomeRulesHere } from './rulesHere';

/** The automation editor's choices: the home's (`base`), with its helpers and events where it may read them. */
export function useRuleEditorChoices(
  rules: HomeRulesHere | null,
  base: HomeEditorChoices | null,
  locale: string | null,
) {
  const scope = rules?.scope ?? null;
  const open = scope?.state.phase === 'open' ? scope.state : null;
  // Who reads them, kept while the session is away for a moment so the rows don't change under the person.
  const who = useRef<string | null>(null);
  if (scope && open) who.current = `${scope.box}:${open.you.person}:${open.you.role}`;
  const reach = homeRuleWorkshopReach({
    role: open ? open.you.role : (rules?.role ?? null),
    minor: rules?.minor ?? null,
    route: open ? open.route : null,
  });
  const values = useHomeRuleWorkshopValues(rules?.app ?? null, {
    reach,
    scope: who.current,
    minor: rules?.minor ?? null,
  });
  const choices = useMemo(
    () => (base ? homeRuleChoicesIn(base, values, homeRuleEditorWords(locale)) : null),
    [base, values, locale],
  );
  return { choices, values };
}

/** Why an event a start or a condition reads may not reach this automation, under it; null when it would. */
export const RuleEventNote = createContext<(value: string | null) => string | null>(() => null);

/** The notes under this automation's events (`rule` null for a new one), from the sources the editor read. */
export function useRuleEventNotes(
  values: HomeRuleWorkshopValues | null,
  rule: string | null,
  locale: string | null,
) {
  return useMemo(() => {
    const w = homeRuleEditorWords(locale);
    return (value: string | null) => homeRuleEventNoteText(homeRuleEventNote(value, values, rule), w);
  }, [values, rule, locale]);
}
