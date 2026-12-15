import { useEffect, useRef, useState } from 'react';
import {
  type HomeEditorChoices,
  type HomeRuleEditorWords,
  type HomeRuleForm,
  homeNewRuleForm,
} from '../homeBox/ruleEditor';
import type { HomeAppApi } from './api';
import { householdSpoken } from './household';
import { type RoutineProblem, type RoutineReview, reviewRoutine } from './routineRequest';

/** Only the two new-rule pages use this. No prompt, binding or presence data goes in storage or the query cache. */
export function useRoutineRequest(
  api: HomeAppApi | null,
  minor: number,
  form: HomeRuleForm,
  choices: HomeEditorChoices,
  w: HomeRuleEditorWords['request'],
  apply: (form: HomeRuleForm) => void,
) {
  const [text, setText] = useState('');
  const [review, setReview] = useState<RoutineReview | null>(null);
  const [problem, setProblem] = useState<RoutineProblem | null>(null);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const live = useRef({ form, api, choices });
  live.current = { form, api, choices };
  const turn = useRef(0);
  const saving = useRef(false);
  useEffect(
    () => () => {
      turn.current++;
    },
    [],
  );
  const blank = JSON.stringify(form) === JSON.stringify(homeNewRuleForm());
  const visible = editing || (blank && !!api?.reviewSession && householdSpoken(minor));
  function change(next: string) {
    turn.current++;
    setBusy(false);
    setProblem(null);
    setReview(null);
    setText(next);
  }
  async function preview() {
    if (!api || busy || !blank) return;
    const id = ++turn.current;
    setBusy(true);
    const result = await reviewRoutine(api, minor, choices, text, w);
    if (turn.current !== id) return;
    setBusy(false);
    if (live.current.form !== form || live.current.api !== api) return;
    if (typeof result === 'string') return setProblem(result);
    setProblem(null);
    setReview(result);
  }

  async function usePreview() {
    if (!review || busy || !blank) return;
    const id = ++turn.current;
    setBusy(true);
    const ok = await review.current(choices);
    if (id !== turn.current) return;
    setBusy(false);
    if (!ok || live.current.form !== form || live.current.api !== api) {
      setReview(null);
      setProblem('changed');
      return;
    }
    setEditing(true);
    apply(review.form);
  }

  // Re-read all bindings on the save click. An interrupted or uncertain save must never retry itself.
  async function save(send: () => void) {
    if (!review || !editing) return send();
    if (saving.current || problem) return;
    saving.current = true;
    const id = ++turn.current;
    setBusy(true);
    const ok = await review.current(live.current.choices);
    if (id !== turn.current) return;
    setBusy(false);
    if (!ok || live.current.form !== form || live.current.api !== api) {
      saving.current = false;
      setProblem('changed');
      return;
    }
    send();
  }
  return {
    visible,
    busy,
    text,
    change,
    save,
    editing,
    error: problem ? w[problem] : null,
    lines: review && !problem && (!editing || form === review.form) ? review.lines : [],
    action: busy ? w.checking : review ? w.use : w.preview,
    run: busy || editing || !text.trim() ? null : review ? usePreview : preview,
    reset:
      review && !busy
        ? () => {
            saving.current = false;
            change(text);
            if (editing) {
              setEditing(false);
              apply(homeNewRuleForm());
            }
          }
        : null,
    blocked: busy || (editing && !!problem),
    failed: () => {
      if (editing) setProblem('changed');
    },
  };
}
