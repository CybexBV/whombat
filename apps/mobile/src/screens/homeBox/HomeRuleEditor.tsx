/**
 * Making and changing a Home box's automations and scenes on the phone, without the assistant (Home API 2.1;
 * docs/decisions/home.md HOM-185, HOM-186). An automation is edited on its own page: a name, When, Only if, Do and an
 * optional Undo later, each part as rows of choices (the app's menu, values grouped by room) and number fields, while
 * the Home box reads the form as it changes (`rules.draft`) and answers its sentence and what it would set, or why it
 * can't. Save confirms that draft. A scene is edited on a page of its own from a room's Scenes card. The form, its
 * checks and the words are `@whombat/client/home-box`'s, shared with the web; only owners and admins of a Home box at
 * 2.1 reach either page. From 2.21 an automation also picks the home's helpers and events, here on the home network or
 * the box's own Link; a scene never. From 2.32 a time window may last the whole day and hold only in some months, and a
 * light's step may fade and keep a lowest level, where the Home box and that light take them (`rules.lighting`'s
 * options); a rule that has them keeps them exactly. From 2.40 a scene may also hold up to eight player and screen steps,
 * kept exactly as the scene has them; once saved, the page says whether they wait for approval and offers owners and
 * admins their review and grant (`HomeSceneMediaEditor.tsx`). From 2.54 an automation may start on any button and switch a
 * room off (`HomeRuleEditorButtons.tsx`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  HOME_RULE_LIMITS,
  type HomeEditorChoices,
  type HomeRuleForm,
  type HomeSceneForm,
  type HomeSceneRow,
  type HomeSceneSetForm,
  homeBlankDo,
  homeBlankIf,
  homeBlankWhen,
  homeDefaultSetValue,
  homeDraftRefusal,
  homeDraftSetNames,
  homeEditorRooms,
  homeFormProblemsAt,
  homeFormWithButton,
  homeIncidentAlertsSpoken,
  homeMediaSceneWords,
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
} from '@whombat/client/home-box';
import {
  homeAppError,
  homeGroupStepsForm,
  homeGroupStepsNote,
  homeOperationLookAgain,
  type KnxButtonStart,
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
  useHomeScenes,
  useRoutineRequest,
  useRulePrice,
  useRulePriceChoices,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo, useState } from 'react';
import { Alert, View } from 'react-native';
import { homeFill } from '../../data/homeSection';
import { useI18n } from '../../i18n';
import { useHomeHere, useHomeLive } from '../../managed/useHomeBox';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { Plus, X } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { OpenConnectors, RuleSelf } from './HomeRuleEditorButtons';
import { RuleEventNote, useRuleEditorChoices, useRuleEventNotes } from './HomeRuleEditorChoices';
import {
  EditorPage,
  type EW,
  Hint,
  IconAct,
  IfPart,
  Notice,
  Part,
  PartCard,
  Preview,
  Problems,
  RuleAlerts,
  RuleLighting,
  replace,
  SaveBar,
  SetValueRows,
  Steps,
  useRuleKinds,
  ValueChoice,
  WhenRows,
} from './HomeRuleEditorParts';
import { PriceNotSaved, RulePriceHere } from './HomeRuleEditorPrice';
import { SceneMediaCard, SceneMediaSaved } from './HomeSceneMediaEditor';
import {
  HomeDraftOperationsCard,
  saveRefusalText,
  useDraftOperationReview,
  useOperationNames,
} from './operationReview';
import { HomeCard, HomeCardHead, HomeReading } from './parts';
import { HomeEditorButton } from './rules';
import { homeOperationReviewsHere, useHomeEditorChoices, useHomeRulesHere } from './rulesHere';

/* The automation page ------------------------------------------------------------------------------------------ */

type RuleProps = NativeStackScreenProps<RootStackParamList, 'HomeRuleEdit'>;

export function HomeRuleEditScreen({ navigation, route }: RuleProps) {
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const rule = route.params?.rule ?? null;
  const detail = useHomeRule(rules?.app ?? null, rule, !!rules && rule !== null);
  const { choices: own, values } = useRuleEditorChoices(rules, useHomeEditorChoices(rules), rawLocale);
  // The electricity price as a condition, with the owner's limit (2.60).
  const { choices, setup: prices } = useRulePriceChoices(rules?.scope ?? null, own, rawLocale);
  const notes = useRuleEventNotes(values, rule, rawLocale);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  // Steps a group handed over for a new automation, taken once for this Home box and this owner.
  const scope = rules?.scope ?? null;
  const you = scope?.state.phase === 'open' ? (scope.state.you as { person?: string } | null) : null;
  const fromGroup = useHomeGroupStepsTaken({ box: scope?.box, person: you?.person }, rule === null);
  // The button a button's page starts a new automation with.
  const fromButton = useHomeButtonStartTaken(scope?.box, rule === null);
  const d = rule ? (detail.data ?? null) : null;
  const box = scope?.box;
  const openConnectors = box
    ? (addKnxButton: KnxButtonStart) =>
        navigation.push('HomeBoxSettings', {
          box,
          section: 'connectors',
          back: w.rule.newTitle,
          addKnxButton,
        })
    : null;
  const back = route.params?.back ?? (d ? d.name : w.rule.back);
  const title = d ? homeFill(w.rule.editTitle, { name: d.name }) : w.rule.newTitle;
  const page = (children: ReactNode) => (
    <EditorPage back={back} onBack={goBack} title={title}>
      {children}
    </EditorPage>
  );
  if (rules && !rules.may) return page(<Notice text={w.refused.notAllowed} />);
  if (rule && detail.isError) return page(<Notice text={w.refused.rule} />);
  // From 2.14 a rule with steps the app can't show in full can't be changed here, only switched or removed.
  if (d && !homeRuleEditable(d)) return page(<Notice text={w.refused.notEditable} />);
  if (!rules || !choices || (rule && !d))
    return page(<HomeReading failed={false} onRetry={() => void detail.refetch()} />);
  const form = d
    ? homeRuleFormOf(d)
    : fromGroup
      ? homeGroupStepsForm(fromGroup)
      : fromButton
        ? homeFormWithButton(homeNewRuleForm(), fromButton)
        : homeNewRuleForm();
  if (!form) return page(<Notice text={w.rule.program} />);
  return page(
    <RuleEventNote.Provider value={notes}>
      {!d && fromGroup ? <Notice text={homeGroupStepsNote(fromGroup, { locale: rawLocale })} /> : null}
      <RuleSelf.Provider value={rule}>
        <OpenConnectors.Provider value={openConnectors}>
          <RuleForm
            key={d?.changed.at ?? 'new'}
            initial={form}
            rule={rule}
            choices={choices}
            prices={prices}
            locale={rawLocale}
            w={w}
            onCancel={goBack}
            onSaved={(saved) =>
              rule
                ? goBack()
                : navigation.replace('HomeRule', {
                    rule: saved,
                    ...(route.params?.back !== undefined && { back: route.params.back }),
                    ...(route.params?.homeBox !== undefined && { homeBox: route.params.homeBox }),
                  })
            }
          />
        </OpenConnectors.Provider>
      </RuleSelf.Provider>
    </RuleEventNote.Provider>,
  );
}

function RuleForm({
  initial,
  rule,
  choices,
  prices,
  locale,
  w,
  onCancel,
  onSaved,
}: {
  initial: HomeRuleForm;
  rule: string | null;
  choices: HomeEditorChoices;
  prices: ReturnType<typeof useRulePriceChoices>['setup'];
  locale: string | null;
  w: EW;
  onCancel: () => void;
  onSaved: (rule: string) => void;
}) {
  const r = useHomeRulesHere();
  const kinds = useRuleKinds();
  const [form, setForm] = useState(initial);
  const [named, setNamed] = useState(initial.name.trim().length > 0);
  const [failed, setFailed] = useState<string | null>(null);
  const minor = r?.minor ?? 0;
  // What each light takes (2.32): asked only where the person may change automations and the Home box speaks it.
  const lights = useHomeLightOptions(r?.app ?? null, minor, !!r?.may);
  const lighting = useMemo(() => ({ minor, lights }), [minor, lights]);
  const result = homeRuleInput(form, { rule, choices, minor, lights });
  const draft = useHomeDraft(r?.app ?? null, 'rules.draft', result.ok ? result.input : null);
  const save = useHomeRuleSave(r?.app ?? null);
  const price = useRulePrice(r?.scope ?? null, prices, rule, form, locale);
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
  const alerts = useMemo(() => ({ offered: homeIncidentAlertsSpoken(minor), form }), [minor, form]);
  const problems = result.ok ? [] : result.problems;
  // The name asks only once the person has typed one or everything else is filled in.
  const shown = named ? problems : problems.filter((p) => p.at !== 'name' || problems.length === 1);
  const set = (patch: Partial<HomeRuleForm>) => setForm((f) => ({ ...f, ...patch }));
  const ready = draft.state === 'ready' ? draft.draft : null;
  // From 2.28 Save waits until what the draft would send has been read whole and nothing stops it.
  const ops = useDraftOperationReview(r, ready?.draft ?? null);
  const names = useOperationNames(r);
  const until = form.until;
  return (
    <RulePriceHere.Provider value={price}>
      <RuleAlerts.Provider value={alerts}>
        <RuleLighting.Provider value={lighting}>
          {ask.visible && (
            <HomeCard>
              <View style={{ padding: 16, gap: 10 }}>
                {!ask.editing && (
                  <>
                    <FormField
                      multiline
                      label={w.request.label}
                      placeholder={w.request.example}
                      maxLength={300}
                      value={ask.text}
                      onChangeText={ask.change}
                      testID="home-routine-request"
                    />
                    <Hint text={w.request.hint} />
                  </>
                )}
                {ask.error && <Notice text={ask.error} />}
                {ask.lines.map((line) => (
                  <Hint text={line} key={line} />
                ))}
                {ask.busy && <Hint text={w.request.checking} />}
                {ask.run && <HomeEditorButton primary label={ask.action} onPress={ask.run} />}
                {ask.reset && !save.isPending && (
                  <HomeEditorButton label={w.request.reset} onPress={ask.reset} />
                )}
              </View>
            </HomeCard>
          )}
          <FormField
            label={w.rule.name}
            value={form.name}
            onChangeText={(name) => {
              setNamed(true);
              set({ name });
            }}
            placeholder={w.rule.namePlaceholder}
            maxLength={80}
            error={named && homeFormProblemsAt(shown, 'name')[0] ? w.problem.name : null}
            testID="home-rule-name"
          />
          <PartCard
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
              <Part
                // biome-ignore lint/suspicious/noArrayIndexKey: a start has no id of its own.
                key={i}
                first={i === 0}
                kinds={kinds.when}
                kind={when.on}
                kindWords={w.when}
                onKind={(k) => set({ when: replace(form.when, i, homeBlankWhen(k, form)) })}
                problems={homeFormProblemsAt(shown, `when.${i}`)}
                onRemove={
                  form.when.length > 1 ? () => set({ when: form.when.filter((_, n) => n !== i) }) : undefined
                }
                w={w}
              >
                <WhenRows
                  when={when}
                  onChange={(next) => set({ when: replace(form.when, i, next) })}
                  choices={choices}
                  w={w}
                  locale={locale}
                />
              </Part>
            ))}
          </PartCard>
          <PartCard
            title={w.rule.onlyIf}
            sub={w.rule.onlyIfSub}
            add={
              form.onlyIf.length < HOME_RULE_LIMITS.onlyIf
                ? () => set({ onlyIf: [...form.onlyIf, homeBlankIf('value')] })
                : null
            }
            addLabel={w.rule.addIf}
          >
            {form.onlyIf.length === 0 ? <Hint text={w.rule.onlyIfNone} /> : null}
            {form.onlyIf.map((cond, i) => (
              <IfPart
                // biome-ignore lint/suspicious/noArrayIndexKey: a condition has no id of its own.
                key={i}
                first={i === 0}
                cond={cond}
                onChange={(next) => set({ onlyIf: replace(form.onlyIf, i, next) })}
                onRemove={() => set({ onlyIf: form.onlyIf.filter((_, n) => n !== i) })}
                problems={homeFormProblemsAt(shown, `onlyIf.${i}`)}
                choices={choices}
                w={w}
                locale={locale}
              />
            ))}
          </PartCard>
          <PartCard
            title={w.rule.do}
            sub={w.rule.doSub}
            add={
              form.do.length < HOME_RULE_LIMITS.do
                ? () => set({ do: [...form.do, homeBlankDo('set')] })
                : null
            }
            addLabel={w.rule.addDo}
          >
            <Steps
              steps={form.do}
              onChange={(steps) => set({ do: steps })}
              at="do"
              noDoor={homeNoDoor(form)}
              problems={shown}
              choices={choices}
              w={w}
              locale={locale}
            />
          </PartCard>
          <PartCard
            title={w.rule.until}
            sub={w.rule.untilSub}
            add={
              until
                ? until.do.length < HOME_RULE_LIMITS.do
                  ? () => set({ until: { ...until, do: [...until.do, homeBlankDo('set')] } })
                  : null
                : () => set({ until: { when: homeBlankWhen('value'), do: [homeBlankDo('set')] } })
            }
            addLabel={until ? w.rule.addDo : w.rule.addUntil}
          >
            {until ? (
              <>
                <Part
                  first
                  kinds={kinds.when}
                  kind={until.when.on}
                  kindWords={w.when}
                  onKind={(k) => set({ until: { ...until, when: homeBlankWhen(k, form) } })}
                  problems={homeFormProblemsAt(shown, 'until.when')}
                  onRemove={() => set({ until: null })}
                  w={w}
                >
                  <WhenRows
                    when={until.when}
                    onChange={(next) => set({ until: { ...until, when: next } })}
                    choices={choices}
                    w={w}
                    locale={locale}
                  />
                </Part>
                <Steps
                  steps={until.do}
                  onChange={(steps) => set({ until: { ...until, do: steps } })}
                  at="until.do"
                  noDoor={homeNoDoor(form, true)}
                  problems={shown}
                  choices={choices}
                  w={w}
                  locale={locale}
                  firstHasLine
                />
              </>
            ) : (
              <Hint text={w.rule.untilNone} />
            )}
          </PartCard>
          <Preview
            draft={draft}
            waiting={!result.ok}
            sets={(dr) => homeDraftSetNames(dr.sets, choices)}
            extra={(dr) => dr.takesOver.map((t) => t.name)}
            note={rule ? w.preview.changeNote : w.preview.newNote}
            choices={choices}
            w={w}
          />
          {ops.spoken && r ? (
            <HomeDraftOperationsCard rules={r} state={ops.review} again={ops.again} locale={locale} />
          ) : null}
          <PriceNotSaved price={price} open={onSaved} />
          <SaveBar
            ready={!!ready && !ask.blocked && !ops.blocked && !price.blocked && !price.waiting}
            saving={save.isPending || price.busy}
            failed={failed}
            onCancel={onCancel}
            onSave={() => {
              if (!ready || ops.blocked) return;
              setFailed(null);
              void ask.save(() =>
                save.mutate(ops.spoken ? { draft: ready.draft, reviewed: ops.reviewed } : ready.draft, {
                  onSuccess: async (saved) => {
                    // Its price limit goes right after it. Without that the page stays, to try only the limit again.
                    if (await price.save(saved.rule)) onSaved(saved.rule);
                  },
                  onError: (err) => {
                    ask.failed();
                    const e = homeAppError(err);
                    if (homeOperationLookAgain(e)) ops.again();
                    setFailed(
                      saveRefusalText(names, locale, err) ??
                        (e ? homeDraftRefusal(e, choices, w) : w.save.failed),
                    );
                  },
                }),
              );
            }}
            w={w}
          />
        </RuleLighting.Provider>
      </RuleAlerts.Provider>
    </RulePriceHere.Provider>
  );
}

/* The scene page ----------------------------------------------------------------------------------------------- */

type SceneProps = NativeStackScreenProps<RootStackParamList, 'HomeSceneEdit'>;

export function HomeSceneEditScreen({ navigation, route }: SceneProps) {
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  const here = useHomeHere();
  useHomeLive(here);
  const rules = useHomeRulesHere();
  const { room, roomName } = route.params;
  const sceneId = route.params.scene ?? null;
  const scenes = useHomeScenes(rules?.app ?? null, room, !!rules && sceneId !== null);
  const choices = useHomeEditorChoices(rules);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  // A scene saved with player steps stays on its page, with its notes and review, as the saved row until it is read.
  const [saved, setSaved] = useState<HomeSceneRow | null>(null);
  const scene = sceneId
    ? (scenes.data?.find((s) => s.scene === sceneId) ?? (saved?.scene === sceneId ? saved : null))
    : null;
  // The form stays the one the person filled in when a new scene's page turns into the saved scene's.
  const [formKey] = useState(() => sceneId ?? 'new');
  const access = homeSceneMediaAccess(rules?.minor, rules?.role);
  const onSaved = (row: HomeSceneRow) => {
    if (!row.media || access.view !== 'shown') return goBack();
    setSaved(row);
    if (row.scene !== sceneId) navigation.setParams({ scene: row.scene });
  };
  const title = scene ? homeFill(w.scene.editTitle, { name: scene.name }) : w.scene.newTitle;
  const kicker = room ? homeFill(w.scene.room, { room: roomName ?? '' }) : w.scene.home;
  const page = (children: ReactNode) => (
    <EditorPage back={route.params.back ?? kicker} onBack={goBack} title={title} kicker={kicker}>
      {children}
    </EditorPage>
  );
  if (rules && !rules.may) return page(<Notice text={w.refused.notAllowed} />);
  if (sceneId && scenes.data && !scene) return page(<Notice text={w.refused.scene} />);
  if (!rules || !choices || (sceneId && !scene))
    return page(<HomeReading failed={scenes.isError} onRetry={() => void scenes.refetch()} />);
  return page(
    <SceneForm
      key={formKey}
      scene={scene}
      room={room}
      roomName={roomName ?? null}
      choices={choices}
      locale={rawLocale}
      w={w}
      onDone={goBack}
      onSaved={onSaved}
    />,
  );
}

function SceneForm({
  scene,
  room,
  roomName,
  choices,
  locale,
  w,
  onDone,
  onSaved,
}: {
  scene: HomeSceneRow | null;
  room: string | null;
  roomName: string | null;
  choices: HomeEditorChoices;
  locale: string | null;
  w: EW;
  onDone: () => void;
  /** Saved: a scene with player steps stays for its notes and review; any other goes back. */
  onSaved: (row: HomeSceneRow) => void;
}) {
  const theme = useTheme();
  const r = useHomeRulesHere();
  const [form, setForm] = useState<HomeSceneForm>(() => homeSceneFormOf(scene, room));
  const [failed, setFailed] = useState<string | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  // Who sees and changes player steps (2.40): below it the form never holds or sends one.
  const access = homeSceneMediaAccess(r?.minor, r?.role);
  const result = homeSceneInput(form, {
    scene: scene?.scene ?? null,
    choices,
    minor: r?.minor ?? null,
    media: choices.media ?? null,
  });
  const draft = useHomeDraft(r?.app ?? null, 'scenes.draft', result.ok ? result.input : null);
  const save = useHomeSceneSave(r?.app ?? null);
  const remove = useHomeSceneDelete(r?.app ?? null);
  const sets = useMemo(() => {
    const all = homeEditorRooms(choices, 'set');
    return room === null ? all : all.filter((g) => g.id === room);
  }, [choices, room]);
  const problems = result.ok ? [] : result.problems;
  const ready = draft.state === 'ready' ? draft.draft : null;
  // From 2.28 Save waits until what the scene would send has been read whole and nothing stops it.
  const ops = useDraftOperationReview(r, ready?.draft ?? null);
  const names = useOperationNames(r);
  const savedOf = useMemo(() => (scene ? { of: 'scene' as const, scene: scene.scene } : null), [scene]);
  const held = useHomeOperationReview(r?.app ?? null, homeOperationReviewsHere(r) ? savedOf : null, {
    firstPageOnly: true,
    limit: 1,
  });
  const setAt = (i: number, next: HomeSceneSetForm) =>
    setForm((f) => ({ ...f, sets: replace(f.sets, i, next) }));
  const askDelete = () => {
    if (!scene) return;
    const ask = scene.usedBy.length
      ? w.scene.deleteAskUsed(scene.usedBy.length, { name: scene.name })
      : homeFill(w.scene.deleteAsk, { name: scene.name });
    Alert.alert(ask, undefined, [
      { text: w.save.cancel, style: 'cancel' },
      {
        text: w.scene.deleteYes,
        style: 'destructive',
        onPress: () => {
          setFailed(null);
          remove.mutate(scene.scene, { onSuccess: onDone, onError: () => setFailed(w.scene.deleteFailed) });
        },
      },
    ]);
  };
  return (
    <>
      <FormField
        label={w.scene.name}
        value={form.name}
        onChangeText={(name) => setForm((f) => ({ ...f, name }))}
        placeholder={w.scene.namePlaceholder}
        maxLength={80}
        testID="home-scene-name"
      />
      <HomeCard>
        <HomeCardHead title={w.scene.sets} sub={w.scene.setsSub} />
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          {form.sets.length === 0 ? <Hint text={w.scene.none} /> : null}
          {form.sets.map((s, i) => {
            const id = s.device && s.control ? `${s.device}.${s.control}` : null;
            return (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a value set has no id until it is chosen.
                key={i}
                style={{
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                  paddingVertical: 4,
                }}
              >
                <View style={{ flexDirection: 'row', alignItems: 'center' }}>
                  <View style={{ flex: 1, minWidth: 0 }}>
                    <ValueChoice
                      label={w.part.device}
                      placeholder={w.part.pickDevice}
                      value={id}
                      rooms={sets}
                      choices={choices}
                      onPick={(nv) =>
                        setAt(i, { device: nv.device, control: nv.word, value: homeDefaultSetValue(nv) })
                      }
                      w={w}
                    />
                  </View>
                  <IconAct
                    icon={X}
                    label={w.rule.remove}
                    onPress={() => setForm((f) => ({ ...f, sets: f.sets.filter((_, n) => n !== i) }))}
                  />
                  <View style={{ width: 6 }} />
                </View>
                <SetValueRows
                  value={id ? choices.value(id) : null}
                  set={s.value}
                  onChange={(value) => setAt(i, { ...s, value })}
                  w={w}
                  locale={locale}
                />
                <Problems problems={homeFormProblemsAt(problems, `sets.${i}`)} w={w} />
              </View>
            );
          })}
        </View>
        <View
          style={{
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            paddingHorizontal: 6,
            paddingVertical: 4,
            flexDirection: 'row',
            flexWrap: 'wrap',
            columnGap: 4,
          }}
        >
          {form.sets.length < HOME_RULE_LIMITS.sets ? (
            <HomeEditorButton
              label={w.scene.add}
              icon={Plus}
              onPress={() =>
                setForm((f) => ({ ...f, sets: [...f.sets, { device: null, control: null, value: null }] }))
              }
            />
          ) : null}
          <HomeEditorButton
            label={room ? w.scene.useNow : w.scene.useNowHome}
            onPress={() => setForm((f) => ({ ...f, sets: homeSceneSetsNow(choices, room) }))}
          />
        </View>
      </HomeCard>
      {access.view === 'shown' ? (
        <SceneMediaCard
          steps={form.media ?? []}
          onChange={(media) => {
            setSaid(null);
            setForm((f) => ({ ...f, media }));
          }}
          sceneRoom={room}
          roomName={roomName}
          choices={choices}
          access={access}
          problems={problems}
          locale={locale}
        />
      ) : choices.media?.players.length ? (
        <Hint text={homeMediaSceneWords(locale).editor.older} />
      ) : null}
      {result.ok ? (
        <Preview
          draft={draft}
          waiting={false}
          sets={() => []}
          note={w.preview.sceneNote}
          choices={choices}
          w={w}
        />
      ) : null}
      {ops.spoken && r ? (
        <HomeDraftOperationsCard
          rules={r}
          state={ops.review}
          again={ops.again}
          scene
          held={held.review}
          locale={locale}
        />
      ) : null}
      <SaveBar
        ready={!!ready && !ops.blocked}
        saving={save.isPending}
        failed={failed}
        onCancel={onDone}
        onSave={() => {
          if (!ready || ops.blocked) return;
          setFailed(null);
          setSaid(null);
          save.mutate(ops.spoken ? { draft: ready.draft, reviewed: ops.reviewed } : ready.draft, {
            onSuccess: (row) => {
              if (row.media) setSaid(w.save.savedScene);
              onSaved(row);
            },
            onError: (err) => {
              const e = homeAppError(err);
              if (homeOperationLookAgain(e)) ops.again();
              setFailed(
                saveRefusalText(names, locale, err) ?? (e ? homeDraftRefusal(e, choices, w) : w.save.failed),
              );
            },
          });
        }}
        w={w}
      />
      {said ? (
        <Text
          size={14}
          weight={600}
          color={theme.colors.okText}
          accessibilityLiveRegion="polite"
          testID="home-scene-saved"
        >
          {said}
        </Text>
      ) : null}
      {scene?.media && r ? <SceneMediaSaved rules={r} row={scene} locale={locale} /> : null}
      {scene ? (
        <View style={{ alignItems: 'flex-start' }}>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.scene.delete}
            disabled={remove.isPending}
            feedback="wash"
            ringRadius={10}
            onPress={askDelete}
            style={{ minHeight: 44, paddingHorizontal: 4, borderRadius: 10, justifyContent: 'center' }}
          >
            <Text size={14} weight={600} color={theme.colors.bad}>
              {w.scene.delete}
            </Text>
          </Touchable>
        </View>
      ) : null}
    </>
  );
}
