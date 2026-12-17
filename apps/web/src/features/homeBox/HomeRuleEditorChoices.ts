/**
 * What the web's automation editor (`HomeRuleEditor.tsx`) picks from beyond the home's devices: from Home API 2.21 its
 * helpers and events, for an owner or admin here on the home network or the box's own Link, and the notes beside an
 * event that may not reach this automation. The scene editor keeps the home's own choices. Words and checks are
 * `@whombat/client/home-box`'s.
 */
import {
  type HomeEditorChoices,
  type HomeRuleEditorWords,
  type HomeRuleWorkshopValues,
  homeRuleChoicesIn,
  homeRuleEventNote,
  homeRuleEventNoteText,
  homeRuleWorkshopReach,
} from '@whombat/client/home-box';
import { useHomeRuleWorkshopValues } from '@whombat/client/home-box-app/react';
import { createContext, useMemo, useRef } from 'react';
import { useHomeBoxHere } from '../homeBoxApp/context';
import { useHomeRulesHere } from './homeRulesContext';

/** The automation editor's choices: the home's (`base`), with its helpers and events where it may read them. */
export function useRuleEditorChoices(base: HomeEditorChoices | null, w: HomeRuleEditorWords) {
  const r = useHomeRulesHere();
  const here = useHomeBoxHere();
  const open = here?.state.phase === 'open' ? here.state : null;
  // Who reads them, kept while the session is away for a moment so the pickers don't change under the person.
  const scope = useRef<string | null>(null);
  if (here && open) scope.current = `${here.box}:${open.you.person}:${open.you.role}`;
  const reach = homeRuleWorkshopReach({
    role: open ? open.you.role : (r?.role ?? null),
    minor: r?.minor ?? null,
    route: open ? open.route : null,
  });
  const values = useHomeRuleWorkshopValues(r?.app ?? null, {
    reach,
    scope: scope.current,
    minor: r?.minor ?? null,
  });
  const choices = useMemo(() => (base ? homeRuleChoicesIn(base, values, w) : null), [base, values, w]);
  return { choices, values };
}

/** Why an event a start or a condition reads may not reach this automation, beside it; null when it would. */
export const RuleEventNote = createContext<(value: string | null) => string | null>(() => null);

/** The notes beside this automation's events (`rule` null for a new one), from the sources the editor read. */
export function useRuleEventNotes(
  values: HomeRuleWorkshopValues | null,
  rule: string | null,
  w: HomeRuleEditorWords,
) {
  return useMemo(
    () => (value: string | null) => homeRuleEventNoteText(homeRuleEventNote(value, values, rule), w),
    [values, rule, w],
  );
}
