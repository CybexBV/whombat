/**
 * Making and changing a Home box's automations and scenes on the web, without the assistant (Home API 2.1;
 * docs/decisions/home.md HOM-185, HOM-186). An automation is edited on its own page: a name, When, Only if, Do and an
 * optional Undo later, each part in plain words with pickers by room, while the Home box reads the form as it changes
 * (`rules.draft`) and answers its sentence and what it would set, or why it can't. Save confirms that draft. A scene is
 * edited in a dialog from a room's Scenes card. Only owners and admins of a Home box at 2.1 see either. From 2.21 an
 * automation also picks the home's helpers and events, here on the home network or the box's own Link; a scene never.
 * From 2.29 a new automation may start with a group's command as ordinary steps (the groups card's Make automation
 * steps), each a step the person can change or remove, with a line saying which group they came from. From 2.32 a time
 * window may last the whole day and hold only in some months, and a light's step may fade and keep a lowest level, where
 * the Home box and that light take them (`rules.lighting`'s options); a rule that has them keeps them exactly. From 2.54
 * an automation may start on any button and switch a room off (`HomeRuleEditorButtons.tsx`).
 */

import { Link, useNavigate } from '@tanstack/react-router';
import {
  HOME_RULE_LIMITS,
  type HomeEditorChoices,
  type HomeFormProblem,
  type HomeIfForm,
  type HomeIfOneForm,
  type HomeRuleForm,
  type HomeSceneForm,
  type HomeSceneSetForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankIfOne,
  homeBlankWhen,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeDraftSetNames,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormWithButton,
  homeIncidentAlertsSpoken,
  homeMediaWords,
  homeNewRuleForm,
  homeNoDoor,
  homeRuleEditable,
  homeRuleEditorWords,
  homeRuleFormOf,
  homeRuleInput,
  homeSceneFormOf,
  homeSceneInput,
  homeSceneMediaAccess,
  homeSceneSetsNow,
  type HomeSceneRow as SceneRow,
} from '@whombat/client/home-box';
import {
  fillWords,
  homeAppError,
  homeGroupStepsForm,
  homeGroupStepsNote,
  homeOperationLookAgain,
} from '@whombat/client/home-box-app';
import {
  useHomeButtonStartTaken,
  useHomeDraft,
  useHomeGroupStepsTaken,
  useHomeLightOptions,
  useHomeOperationReview,
  useHomeRule,
  useHomeRuleSave,
  useHomeSceneDelete,
  useHomeSceneSave,
  useRoutineRequest,
  useRulePrice,
  useRulePriceChoices,
} from '@whombat/client/home-box-app/react';
import { ChevronLeft, Plus, TriangleAlert, X } from 'lucide-react';
import { type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal, ModalTitle } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import { useLocaleWords } from '../../i18n/localeWords';
import { useHomeBoxHere } from '../homeBoxApp/context';
import c from './HomeControls.module.css';
import { WholePicker } from './HomeFlowFields';
import {
  DraftOperationsCard,
  homeOperationReviewsHere,
  saveRefusalText,
  useDraftOperationReview,
  useOperationNames,
} from './HomeOperationReview';
import e from './HomeRuleEditor.module.css';
import { RuleSelf } from './HomeRuleEditorButtons';
import { RuleEventNote, useRuleEditorChoices, useRuleEventNotes } from './HomeRuleEditorChoices';
import {
  type EW,
  IconAct,
  IfOneFields,
  PartCard,
  PartRow,
  Preview,
  Problems,
  RuleAlerts,
  RuleLighting,
  replace,
  SetValue,
  StepList,
  useEditorChoices,
  useRuleKinds,
  ValuePicker,
  WhenFields,
} from './HomeRuleEditorFields';
import { EditorChoiceWrapper } from './HomeRuleEditorInputs';
import { PriceNotSaved, RulePriceHere } from './HomeRuleEditorPrice';
import x from './HomeRules.module.css';
import { SceneMediaNotes, SceneMediaStepsEditor } from './HomeSceneMediaEditor';
import styles from './HomeSection.module.css';
import { homeRulePath, Problem, type Words } from './homeParts';
import { useHomeRulesHere } from './homeRulesContext';

/* The automation editor ------------------------------------------------------------------------------------------ */

/** New automation (`rule` null) or a change to one, on its own page. */
export function RuleEditorPage({
  rule,
  w: hw,
  banner,
}: {
  rule: string | null;
  w: Words;
  banner: ReactNode;
}) {
  const r = useHomeRulesHere();
  const w = useLocaleWords(homeRuleEditorWords);
  const detail = useHomeRule(r?.app ?? null, rule, !!r && rule !== null);
  const { choices: own, values } = useRuleEditorChoices(useEditorChoices(), w);
  const notes = useRuleEventNotes(values, rule, w);
  // Steps a group handed over for a new automation, taken once for this Home box and this owner.
  const here = useHomeBoxHere();
  // The electricity price as a condition, with the owner's limit (2.60).
  const { choices, setup: prices } = useRulePriceChoices(here, own, r?.o.locale ?? null);
  const you = here?.state.phase === 'open' ? (here.state.you as { person?: string } | null) : null;
  const fromGroup = useHomeGroupStepsTaken({ box: here?.box, person: you?.person }, rule === null);
  // The button a button's page starts a new automation with.
  const fromButton = useHomeButtonStartTaken(here?.box, rule === null);
  if (!r) return null;
  const back = rule ? homeRulePath(r.base, rule) : `${r.base}/automations`;
  const head = (title: string) => (
    <>
      <Link to={back as never} className={styles.back}>
        <Icon icon={ChevronLeft} size={16} />
        {rule && detail.data ? detail.data.name : w.rule.back}
      </Link>
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{title}</h1>
      </div>
    </>
  );
  if (!r.may)
    return (
      <>
        {head(w.rule.newTitle)}
        <div className={styles.body}>
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{w.refused.notAllowed}</span>
            </div>
          </section>
        </div>
      </>
    );
  if (rule && detail.isError)
    return (
      <>
        {head(w.rule.newTitle)}
        <div className={styles.body}>
          <Problem w={hw} text={w.refused.rule} onRetry={() => void detail.refetch()} />
        </div>
      </>
    );
  const d = rule ? detail.data : null;
  if ((rule && !d) || !choices) return head(rule ? ' ' : w.rule.newTitle);
  // From 2.14 a rule with steps the app can't show in full can't be changed here, only switched or removed.
  if (d && !homeRuleEditable(d))
    return (
      <>
        {head(d.name)}
        <div className={styles.body}>
          <section className={styles.card}>
            <div className={styles.notice} data-home-rule-not-editable="">
              <span>{w.refused.notEditable}</span>
            </div>
          </section>
        </div>
      </>
    );
  const form = d
    ? homeRuleFormOf(d)
    : fromGroup
      ? homeGroupStepsForm(fromGroup)
      : fromButton
        ? homeFormWithButton(homeNewRuleForm(), fromButton)
        : homeNewRuleForm();
  return (
    <>
      {head(d ? fillWords(w.rule.editTitle, { name: d.name }) : w.rule.newTitle)}
      <div className={styles.body}>
        {banner}
        {!d && fromGroup ? (
          <section className={styles.card} data-home-rule-from-group={fromGroup.group}>
            <div className={styles.notice}>
              <span>{homeGroupStepsNote(fromGroup, r.o)}</span>
            </div>
          </section>
        ) : null}
        {form ? (
          <RuleEventNote.Provider value={notes}>
            <RuleEditor
              key={d?.changed.at ?? 'new'}
              initial={form}
              rule={rule}
              choices={choices}
              prices={prices}
              back={back}
              w={w}
            />
          </RuleEventNote.Provider>
        ) : (
          <section className={styles.card}>
            <div className={styles.notice}>
              <span>{w.rule.program}</span>
            </div>
          </section>
        )}
      </div>
    </>
  );
}

function RuleEditor({
  initial,
  rule,
  choices,
  prices,
  back,
  w,
}: {
  initial: HomeRuleForm;
  rule: string | null;
  choices: HomeEditorChoices;
  prices: ReturnType<typeof useRulePriceChoices>['setup'];
  back: string;
  w: EW;
}) {
  const r = useHomeRulesHere();
  const kinds = useRuleKinds();
  const navigate = useNavigate();
  const toast = useToast();
  const locale = r?.o.locale ?? null;
  const [form, setForm] = useState(initial);
  const [named, setNamed] = useState(initial.name.trim().length > 0);
  const minor = r?.minor ?? 0;
  // What each light takes (2.32): asked only where the person may change automations and the Home box speaks it.
  const lights = useHomeLightOptions(r?.app ?? null, minor, !!r?.may);
  const lighting = useMemo(() => ({ minor, lights }), [minor, lights]);
  const result = homeRuleInput(form, { rule, choices, minor, lights });
  const draft = useHomeDraft(r?.app ?? null, 'rules.draft', result.ok ? result.input : null);
  const save = useHomeRuleSave(r?.app ?? null);
  const price = useRulePrice(useHomeBoxHere(), prices, rule, form, locale);
  const openRule = (saved: string) => void navigate({ to: homeRulePath(r?.base ?? '', saved) } as never);
  const ask = useRoutineRequest(
    !rule && r?.may ? r.app : null,
    r?.minor ?? 0,
    form,
    choices,
    w.request,
    (next) => {
      setNamed(!!next.name);
      setForm(next);
    },
  );
  const nameId = useId();
  const readyDraft = draft.state === 'ready' ? draft.draft.draft : null;
  // From 2.28 Save waits until what the draft would send has been read whole and nothing stops it.
  const ops = useDraftOperationReview(r, readyDraft);
  const names = useOperationNames(r);
  const alerts = useMemo(() => ({ offered: homeIncidentAlertsSpoken(minor), form }), [minor, form]);
  if (!r) return null;
  const problems = result.ok ? [] : result.problems;
  // The name asks only once the person has typed one or everything else is filled in.
  const shownProblems = named ? problems : problems.filter((p) => p.at !== 'name' || problems.length === 1);
  const set = (patch: Partial<HomeRuleForm>) => setForm((f) => ({ ...f, ...patch }));
  const ready = draft.state === 'ready' ? draft.draft : null;
  const page = (
    <div className={e.layout} data-home-rule-editor={rule ?? 'new'}>
      <div className={e.main}>
        {ask.visible && (
          <section className={styles.card} data-home-routine="">
            <div className={e.nameField}>
              {!ask.editing && (
                <>
                  <label htmlFor={nameId + '-request'}>{w.request.label}</label>
                  <textarea
                    className={cx(e.input, e.request)}
                    id={nameId + '-request'}
                    maxLength={300}
                    value={ask.text}
                    placeholder={w.request.example}
                    onChange={(ev) => ask.change(ev.target.value)}
                  />
                  <p className={e.hint}>{w.request.hint}</p>
                </>
              )}
              <div aria-live="polite">
                {ask.error && <p className={e.problem}>{ask.error}</p>}
                {ask.lines.map((line) => (
                  <p className={e.hint} key={line}>
                    {line}
                  </p>
                ))}
              </div>
              {!ask.editing && (
                <button
                  className={styles.btn}
                  type="button"
                  disabled={!ask.run}
                  onClick={ask.run ?? undefined}
                >
                  {ask.action}
                </button>
              )}
              {ask.reset && (
                <button className={styles.btn} type="button" disabled={save.isPending} onClick={ask.reset}>
                  {w.request.reset}
                </button>
              )}
            </div>
          </section>
        )}
        <section className={styles.card}>
          <label className={e.nameField} htmlFor={nameId}>
            {w.rule.name}
            <input
              id={nameId}
              className={e.input}
              value={form.name}
              maxLength={80}
              placeholder={w.rule.namePlaceholder}
              aria-invalid={(named && !form.name.trim()) || undefined}
              onChange={(ev) => {
                setNamed(true);
                set({ name: ev.target.value });
              }}
              data-home-rule-name=""
            />
          </label>
          {named && homeFormProblemsAt(shownProblems, 'name').length ? (
            <div className={e.none}>
              <Problems problems={homeFormProblemsAt(shownProblems, 'name')} w={w} />
            </div>
          ) : null}
        </section>
        <PartCard
          part="when"
          title={w.rule.when}
          sub={w.rule.whenSub}
          add={
            form.when.length < HOME_RULE_LIMITS.when
              ? () => set({ when: [...form.when, homeBlankWhen('time')] })
              : null
          }
          addLabel={w.rule.addWhen}
        >
          {form.when.map((when, i) => (
            <PartRow
              // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own.
              key={i}
              kinds={kinds.when}
              kind={when.on}
              kindWords={w.when}
              onKind={(k) => set({ when: replace(form.when, i, homeBlankWhen(k, form)) })}
              problems={homeFormProblemsAt(shownProblems, `when.${i}`)}
              onRemove={
                form.when.length > 1 ? () => set({ when: form.when.filter((_, n) => n !== i) }) : undefined
              }
              w={w}
            >
              <WhenFields
                when={when}
                onChange={(next) => set({ when: replace(form.when, i, next) })}
                choices={choices}
                w={w}
                locale={locale}
              />
            </PartRow>
          ))}
        </PartCard>
        <PartCard
          part="onlyIf"
          title={w.rule.onlyIf}
          sub={w.rule.onlyIfSub}
          add={
            form.onlyIf.length < HOME_RULE_LIMITS.onlyIf
              ? () => set({ onlyIf: [...form.onlyIf, homeBlankIf('value')] })
              : null
          }
          addLabel={w.rule.addIf}
        >
          {form.onlyIf.length === 0 ? <p className={e.none}>{w.rule.onlyIfNone}</p> : null}
          {form.onlyIf.map((cond, i) => (
            <IfRow
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
              key={i}
              cond={cond}
              onChange={(next) => set({ onlyIf: replace(form.onlyIf, i, next) })}
              onRemove={() => set({ onlyIf: form.onlyIf.filter((_, n) => n !== i) })}
              problems={homeFormProblemsAt(shownProblems, `onlyIf.${i}`)}
              choices={choices}
              w={w}
              locale={locale}
            />
          ))}
        </PartCard>
        <PartCard
          part="do"
          title={w.rule.do}
          sub={w.rule.doSub}
          add={
            form.do.length < HOME_RULE_LIMITS.do ? () => set({ do: [...form.do, homeBlankDo('set')] }) : null
          }
          addLabel={w.rule.addDo}
        >
          <StepList
            steps={form.do}
            onChange={(steps) => set({ do: steps })}
            at="do"
            noDoor={homeNoDoor(form)}
            problems={shownProblems}
            choices={choices}
            w={w}
            locale={locale}
          />
        </PartCard>
        <PartCard
          part="until"
          title={w.rule.until}
          sub={w.rule.untilSub}
          add={
            form.until
              ? form.until.do.length < HOME_RULE_LIMITS.do
                ? () =>
                    set({
                      until: form.until && { ...form.until, do: [...form.until.do, homeBlankDo('set')] },
                    })
                : null
              : () => set({ until: { when: homeBlankWhen('value'), do: [homeBlankDo('set')] } })
          }
          addLabel={form.until ? w.rule.addDo : w.rule.addUntil}
        >
          {form.until ? (
            <>
              <PartRow
                kinds={kinds.when}
                kind={form.until.when.on}
                kindWords={w.when}
                onKind={(k) => set({ until: form.until && { ...form.until, when: homeBlankWhen(k, form) } })}
                problems={homeFormProblemsAt(shownProblems, 'until.when')}
                onRemove={() => set({ until: null })}
                w={w}
              >
                <WhenFields
                  when={form.until.when}
                  onChange={(next) => set({ until: form.until && { ...form.until, when: next } })}
                  choices={choices}
                  w={w}
                  locale={locale}
                />
              </PartRow>
              <StepList
                steps={form.until.do}
                onChange={(steps) => set({ until: form.until && { ...form.until, do: steps } })}
                at="until.do"
                noDoor={homeNoDoor(form, true)}
                problems={shownProblems}
                choices={choices}
                w={w}
                locale={locale}
              />
            </>
          ) : (
            <p className={e.none}>{w.rule.untilNone}</p>
          )}
        </PartCard>
      </div>
      <div className={e.side}>
        <Preview
          draft={draft}
          waiting={!result.ok}
          sets={(dr) => homeDraftSetNames(dr.sets, choices)}
          extra={(dr) =>
            dr.takesOver.length ? (
              <>
                <p className={e.listTitle}>{w.preview.takesOver}</p>
                <ul className={e.list}>
                  {dr.takesOver.map((t) => (
                    <li key={t.entity}>{t.name}</li>
                  ))}
                </ul>
              </>
            ) : null
          }
          note={rule ? w.preview.changeNote : w.preview.newNote}
          choices={choices}
          w={w}
        />
        {ops.spoken ? <DraftOperationsCard r={r} state={ops.review} again={ops.again} /> : null}
        <PriceNotSaved price={price} open={openRule} />
        <div className={e.saveBar}>
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            disabled={
              !ready ||
              save.isPending ||
              ask.blocked ||
              ops.blocked ||
              price.blocked ||
              price.busy ||
              !!price.waiting
            }
            aria-busy={save.isPending || undefined}
            onClick={() => {
              if (!ready) return;
              void ask.save(() =>
                save.mutate(ops.spoken ? { draft: ready.draft, reviewed: ops.reviewed } : ready.draft, {
                  onSuccess: async (saved) => {
                    // Its price limit goes right after it. Without that the page stays, to try only the limit again.
                    if (!(await price.save(saved.rule))) return;
                    toast.show(rule ? w.save.savedChange : w.save.savedNew);
                    openRule(saved.rule);
                  },
                  onError: (err) => {
                    ask.failed();
                    if (homeOperationLookAgain(homeAppError(err))) ops.again();
                    toast.show(
                      saveRefusalText(r, names, err) ??
                        (homeAppError(err) ? homeDraftRefusal(homeAppError(err), choices, w) : w.save.failed),
                    );
                  },
                }),
              );
            }}
            data-home-rule-save=""
          >
            {save.isPending ? w.save.saving : w.save.save}
          </button>
          <Link to={back as never} className={styles.btn}>
            {w.save.cancel}
          </Link>
        </div>
      </div>
    </div>
  );
  // The alerts of a message and the starts on their answers read the whole automation.
  return (
    <RulePriceHere.Provider value={price}>
      <RuleAlerts.Provider value={alerts}>
        <RuleLighting.Provider value={lighting}>
          <RuleSelf.Provider value={rule}>{page}</RuleSelf.Provider>
        </RuleLighting.Provider>
      </RuleAlerts.Provider>
    </RulePriceHere.Provider>
  );
}

/** A condition's row: one condition, or “Any of these” with its own list. */
function IfRow({
  cond,
  onChange,
  onRemove,
  problems,
  choices,
  w,
  locale,
}: {
  cond: HomeIfForm;
  onChange: (cond: HomeIfForm) => void;
  onRemove: () => void;
  problems: readonly HomeFormProblem[];
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const kinds = useRuleKinds();
  return (
    <PartRow
      kinds={kinds.if}
      kind={cond.if}
      kindWords={w.if}
      onKind={(k) => onChange(homeBlankIf(k))}
      problems={cond.if === 'any' ? problems.filter((p) => !p.at.includes('.of.')) : problems}
      onRemove={onRemove}
      w={w}
    >
      {cond.if === 'any' ? (
        <span className={e.hint}>{w.if.anySub}</span>
      ) : (
        <IfOneFields cond={cond} onChange={onChange} choices={choices} w={w} locale={locale} />
      )}
      {cond.if === 'any' ? (
        <div className={cx(e.nested, e.wide)}>
          {cond.of.map((one, n) => {
            const own = problems.filter((p) => p.at.endsWith(`.of.${n}`));
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
              <div key={n}>
                <div className={e.nestedRow}>
                  <select
                    className={e.select}
                    aria-label={w.rule.kind}
                    value={one.if}
                    onChange={(ev) =>
                      onChange({
                        if: 'any',
                        of: replace(cond.of, n, homeBlankIfOne(ev.target.value as HomeIfOneForm['if'])),
                      })
                    }
                  >
                    {kinds.ifOne.map((k) => (
                      <option key={k} value={k}>
                        {w.if[k]}
                      </option>
                    ))}
                  </select>
                  <IfOneFields
                    cond={one}
                    onChange={(next) => onChange({ if: 'any', of: replace(cond.of, n, next) })}
                    choices={choices}
                    w={w}
                    locale={locale}
                  />
                  <span className={e.acts}>
                    <IconAct
                      icon={X}
                      label={w.rule.remove}
                      disabled={cond.of.length <= 2}
                      onClick={() => onChange({ if: 'any', of: cond.of.filter((_, i) => i !== n) })}
                    />
                  </span>
                </div>
                <Problems problems={own} w={w} />
              </div>
            );
          })}
          {cond.of.length < HOME_RULE_LIMITS.anyOf ? (
            <span>
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() => onChange({ if: 'any', of: [...cond.of, homeBlankIfOne('value')] })}
              >
                <Icon icon={Plus} size={16} />
                {w.rule.addAny}
              </button>
            </span>
          ) : null}
        </div>
      ) : null}
    </PartRow>
  );
}

/* The scene editor ----------------------------------------------------------------------------------------------- */

/**
 * New scene or a change to one, in a dialog over the room (or Rooms, for the whole home): what it sets, each value
 * within its range, or how the room is now; the Home box's sentence as it changes; Save, and Delete for one that is.
 */
export function SceneEditorDialog({
  open,
  onClose,
  scene,
  room,
  roomName,
}: {
  open: boolean;
  onClose: () => void;
  /** The scene to change; null for a new one. */
  scene: SceneRow | null;
  room: string | null;
  roomName: string | null;
}) {
  const w = useLocaleWords(homeRuleEditorWords);
  const choices = useEditorChoices();
  return (
    <Modal open={open} onOpenChange={(o) => !o && onClose()} width="lg">
      {choices ? (
        <SceneEditor
          key={scene?.scene ?? 'new'}
          scene={scene}
          room={room}
          roomName={roomName}
          choices={choices}
          onClose={onClose}
          w={w}
        />
      ) : (
        <ModalTitle>{w.scene.newTitle}</ModalTitle>
      )}
    </Modal>
  );
}

function SceneEditor({
  scene,
  room,
  roomName,
  choices,
  onClose,
  w,
}: {
  scene: SceneRow | null;
  room: string | null;
  roomName: string | null;
  choices: HomeEditorChoices;
  onClose: () => void;
  w: EW;
}) {
  const r = useHomeRulesHere();
  const toast = useToast();
  const locale = r?.o.locale ?? null;
  const [form, setForm] = useState<HomeSceneForm>(() => homeSceneFormOf(scene, room));
  const [asking, setAsking] = useState(false);
  // A scene saved with player steps stays open on what they need next: approval, and who applies them.
  const [saved, setSaved] = useState<SceneRow | null>(null);
  // Save goes away with the form: focus moves to Close, so a keyboard stays inside the dialog.
  const done = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (saved?.media) done.current?.focus();
  }, [saved]);
  const mediaAccess = homeSceneMediaAccess(r?.minor ?? null, r?.role ?? null);
  const result = homeSceneInput(form, {
    scene: scene?.scene ?? null,
    choices,
    minor: r?.minor ?? null,
    media: choices.media ?? null,
  });
  const draft = useHomeDraft(r?.app ?? null, 'scenes.draft', result.ok ? result.input : null);
  const save = useHomeSceneSave(r?.app ?? null);
  const remove = useHomeSceneDelete(r?.app ?? null);
  const nameId = useId();
  const readyDraft = draft.state === 'ready' ? draft.draft.draft : null;
  // From 2.28 Save waits until what the scene would send has been read whole and nothing stops it.
  const ops = useDraftOperationReview(r, readyDraft);
  const names = useOperationNames(r);
  const savedOf = useMemo(() => (scene ? { of: 'scene' as const, scene: scene.scene } : null), [scene]);
  const held = useHomeOperationReview(r?.app ?? null, homeOperationReviewsHere(r) ? savedOf : null, {
    firstPageOnly: true,
    limit: 1,
  });
  const sets = useMemo(() => {
    const all = homeEditorRooms(choices, 'set');
    return room === null ? all : all.filter((g) => g.id === room);
  }, [choices, room]);
  const problems = result.ok ? [] : result.problems;
  const ready = draft.state === 'ready' ? draft.draft : null;
  const setAt = (i: number, next: HomeSceneSetForm) =>
    setForm((f) => ({ ...f, sets: replace(f.sets, i, next) }));
  const o = r?.o ?? {};
  if (saved?.media)
    return (
      <div className={e.dialog} data-home-scene-editor={saved.scene} data-home-scene-saved="">
        <div className={e.dialogHead} data-home-scene-editor-head="">
          <small>{room ? fillWords(w.scene.room, { room: roomName ?? '' }) : w.scene.home}</small>
          <ModalTitle asChild>
            <h2>{fillWords(w.scene.editTitle, { name: saved.name })}</h2>
          </ModalTitle>
        </div>
        <div className={e.dialogBody} data-home-scene-editor-body="">
          <p className={e.dialogSays}>{w.save.savedScene}</p>
          <SceneMediaNotes row={saved} minor={r?.minor ?? null} role={r?.role ?? null} o={o} />
        </div>
        <div className={e.dialogActs} data-home-scene-editor-acts="">
          <button
            ref={done}
            type="button"
            className={cx(styles.btn, x.pri)}
            onClick={onClose}
            data-home-scene-done=""
          >
            {homeMediaWords(locale).control.close}
          </button>
        </div>
      </div>
    );
  return (
    <div className={e.dialog} data-home-scene-editor={scene?.scene ?? 'new'}>
      <div className={e.dialogHead} data-home-scene-editor-head="">
        <small>{room ? fillWords(w.scene.room, { room: roomName ?? '' }) : w.scene.home}</small>
        <ModalTitle asChild>
          <h2>{scene ? fillWords(w.scene.editTitle, { name: scene.name }) : w.scene.newTitle}</h2>
        </ModalTitle>
      </div>
      <div className={cx(e.dialogBody, e.dialogForm)} data-home-scene-editor-body="">
        <label className={e.dialogField} htmlFor={nameId}>
          {w.scene.name}
          <input
            id={nameId}
            className={e.input}
            value={form.name}
            maxLength={80}
            placeholder={w.scene.namePlaceholder}
            onChange={(ev) => setForm((f) => ({ ...f, name: ev.target.value }))}
            data-home-scene-name=""
          />
        </label>
        <section className={styles.card} data-home-scene-sets="">
          <div className={styles.ch}>
            <div className={styles.chText}>
              <h3>{w.scene.sets}</h3>
              <small>{w.scene.setsSub}</small>
            </div>
          </div>
          {form.sets.length === 0 ? <p className={e.none}>{w.scene.none}</p> : null}
          <EditorChoiceWrapper.Provider value={WholePicker}>
            {form.sets.map((s, i) => {
              const id = s.device && s.control ? `${s.device}.${s.control}` : null;
              const v = id ? choices.value(id) : null;
              return (
                // biome-ignore lint/suspicious/noArrayIndexKey: a value set has no id until it is chosen.
                <div key={i} className={e.part}>
                  <div className={e.partHead}>
                    <span className={e.fields}>
                      <ValuePicker
                        value={id}
                        onChange={(nv) =>
                          setAt(i, { device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
                        }
                        rooms={sets}
                        choices={choices}
                        placeholder={w.part.pickDevice}
                        label={w.part.device}
                        w={w}
                      />
                      <SetValue
                        value={v}
                        set={s.value}
                        onChange={(value) => setAt(i, { ...s, value })}
                        w={w}
                        locale={locale}
                      />
                    </span>
                    <span className={e.acts}>
                      <IconAct
                        icon={X}
                        label={w.rule.remove}
                        onClick={() => setForm((f) => ({ ...f, sets: f.sets.filter((_, n) => n !== i) }))}
                      />
                    </span>
                  </div>
                  <Problems problems={homeFormProblemsAt(problems, `sets.${i}`)} w={w} />
                </div>
              );
            })}
          </EditorChoiceWrapper.Provider>
          <div className={e.foot}>
            {form.sets.length < HOME_RULE_LIMITS.sets ? (
              <button
                type="button"
                className={cx(styles.btn, styles.small, styles.ghost)}
                onClick={() =>
                  setForm((f) => ({ ...f, sets: [...f.sets, { device: null, control: null, value: null }] }))
                }
              >
                <Icon icon={Plus} size={16} />
                {w.scene.add}
              </button>
            ) : null}
            <button
              type="button"
              className={cx(styles.btn, styles.small, styles.ghost)}
              onClick={() => setForm((f) => ({ ...f, sets: homeSceneSetsNow(choices, room) }))}
              data-home-scene-now=""
            >
              {room ? w.scene.useNow : w.scene.useNowHome}
            </button>
          </div>
        </section>
        <EditorChoiceWrapper.Provider value={WholePicker}>
          <SceneMediaStepsEditor
            form={form}
            setForm={setForm}
            problems={problems}
            choices={choices}
            access={mediaAccess}
            minor={r?.minor ?? null}
            roomName={roomName}
            o={o}
          />
        </EditorChoiceWrapper.Provider>
        {scene?.media ? (
          <SceneMediaNotes row={scene} minor={r?.minor ?? null} role={r?.role ?? null} o={o} />
        ) : null}
        <div aria-live="polite">
          {!result.ok ? null : draft.state === 'refused' ? (
            <p className={e.refused} role="alert">
              <Icon icon={TriangleAlert} size={16} />
              <span>{homeDraftRefusal(draft.error, choices, w)}</span>
            </p>
          ) : ready ? (
            <p className={e.dialogSays} data-home-scene-says="">
              {ready.says} <span className={e.hint}>{w.preview.sceneNote}</span>
            </p>
          ) : (
            <span className={e.checking}>
              <i className={c.spin} aria-hidden="true" />
              {w.preview.checking}
            </span>
          )}
        </div>
        {ops.spoken && r ? (
          <DraftOperationsCard r={r} state={ops.review} again={ops.again} scene held={held.review} />
        ) : null}
      </div>
      {asking && scene ? (
        <div
          className={e.dialogActs}
          role="alertdialog"
          aria-label={w.scene.delete}
          data-home-scene-editor-acts=""
        >
          <span>
            {scene.usedBy.length
              ? w.scene.deleteAskUsed(scene.usedBy.length, { name: scene.name })
              : fillWords(w.scene.deleteAsk, { name: scene.name })}
          </span>
          <span className={e.end}>
            <button
              type="button"
              className={cx(styles.btn, x.dangerConfirm)}
              disabled={remove.isPending}
              onClick={() =>
                remove.mutate(scene.scene, {
                  onSuccess: onClose,
                  onError: () => toast.show(w.scene.deleteFailed),
                })
              }
              data-home-scene-delete-yes=""
            >
              {w.scene.deleteYes}
            </button>{' '}
            <button type="button" className={styles.btn} onClick={() => setAsking(false)}>
              {w.save.cancel}
            </button>
          </span>
        </div>
      ) : (
        <div className={e.dialogActs} data-home-scene-editor-acts="">
          <button
            type="button"
            className={cx(styles.btn, x.pri)}
            disabled={!ready || save.isPending || ops.blocked}
            aria-busy={save.isPending || undefined}
            onClick={() => {
              if (!ready || !r) return;
              save.mutate(ops.spoken ? { draft: ready.draft, reviewed: ops.reviewed } : ready.draft, {
                onSuccess: (out) => {
                  toast.show(w.save.savedScene);
                  if (out.media) setSaved(out);
                  else onClose();
                },
                onError: (err) => {
                  if (homeOperationLookAgain(homeAppError(err))) ops.again();
                  toast.show(
                    saveRefusalText(r, names, err) ??
                      (homeAppError(err) ? homeDraftRefusal(homeAppError(err), choices, w) : w.save.failed),
                  );
                },
              });
            }}
            data-home-scene-save=""
          >
            {save.isPending ? w.save.saving : w.save.save}
          </button>
          <button type="button" className={styles.btn} onClick={onClose}>
            {w.save.cancel}
          </button>
          {scene ? (
            <button
              type="button"
              className={cx(styles.btn, x.danger, e.end)}
              onClick={() => setAsking(true)}
              data-home-scene-delete=""
            >
              {w.scene.delete}
            </button>
          ) : null}
        </div>
      )}
    </div>
  );
}
