/**
 * The `/code` launcher sheet on the phone (Whombat docs/decisions/prompts.md), in views of one sheet: the list (a
 * search, group chips and the prompts by section: Recent, then each group, with Saved or Custom words), a prompt's own
 * view (what it does, the skills its words name, where it ran, its question and its full words; Use on a project), the
 * chosen prompt with a T3 Code Project, the project's main Parts the work is about (from T3 Code's look at it; the whole
 * project unless some are ticked), and the run (T3 Code's own Model and effort from `delegations.models`, never
 * Whombat's chat models, and the Options). Custom words go from their field straight to the project. A prompt that asks
 * a question goes on only with an answer, which `prompts.use` takes with it; a big swing has no merge switch.
 */
import {
  codePrompts,
  type DelegationAiDraft,
  delegationAiChoice,
  delegationAiDraft,
  delegationAiMenu,
  delegationAiWords,
  problemText,
  promptAiProviders,
  promptAnswerReady,
  promptFocus,
  promptPartsShown,
  promptPreview,
  promptSummary,
  promptWords,
  withAiModel,
  withAiProvider,
} from '@whombat/client';
import { usePromptParts } from '@whombat/client/react';
import {
  PROMPT_ANSWER_MAX,
  PROMPT_TEXT_MAX,
  type Prompt,
  type PromptBadge,
  promptMayMerge,
  type UsePromptResponse,
} from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, ScrollView, Switch, useWindowDimensions, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import {
  type CodePromptFilter,
  type CodePromptLine,
  codePromptDetail,
  codePromptList,
  promptAiShown,
  promptPickerView,
} from '../data/prompts';
import {
  usePromptModels,
  usePromptProjects,
  usePrompts,
  useRunCodePrompt,
  useUsePrompt,
} from '../data/usePrompts';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { haptic } from '../ui/haptics';
import { ChevronDown, ChevronLeft, ChevronRight } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { Touchable } from '../ui/Touchable';
import { EffortPill, FastRow, ModelRows } from './ChatRuntimeSheet';
import { CodeJobParts } from './CodeJobParts';
import { showFailure } from './feedback';

export interface CodeJobSheetProps {
  visible: boolean;
  /** Changes each time the sheet opens so state starts fresh. */
  opening: number;
  prompts: readonly Prompt[];
  conversationId: string;
  threadRootId: string | null;
  onClose: () => void;
  onUsed: (used: UsePromptResponse) => void;
  /**
   * Start something on a project's page: T3 Code's id of the project the run goes to, chosen from the start, so the
   * project step is passed by (Back still reaches it).
   */
  t3ProjectId?: string | null;
  /** The sheet's own title and line instead of `/code`'s (“Start something”, “in Whombat · Neo runs it from here”). */
  heading?: { title: string; subtitle: string | null } | null;
  /** Over the prompts: the assistant's own starts (a project's Start something). */
  starts?: ReactNode;
  /** The project has a repository to merge into; without one there is no Merge switch and nothing merges. */
  hasRepo?: boolean;
  /** “Let it improve nearby code” starts off whatever the prompt saved (a project's Start something). */
  nearbyOff?: boolean;
}

export function CodeJobSheet(props: CodeJobSheetProps) {
  const { rawLocale } = useI18n();
  const w = promptWords(rawLocale);
  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      label={props.heading?.title ?? w.code.title}
      closeLabel={w.cancel}
      surface="sf"
      maxHeight="92%"
    >
      {props.visible ? <CodeJobBody key={props.opening} {...props} /> : null}
    </Sheet>
  );
}

/** The prompt (its list, then its own view or Custom words), then the project, its parts, then the AI and the options. */
type Step = 'list' | 'detail' | 'project' | 'parts' | 'ai';

/** The sheet's height, as a share of the window (`maxHeight` above). */
const SHEET_SHARE = 0.92;

function CodeJobBody({
  visible,
  prompts,
  conversationId,
  threadRootId,
  onClose,
  onUsed,
  t3ProjectId = null,
  heading = null,
  starts = null,
  hasRepo = true,
  nearbyOff = false,
}: CodeJobSheetProps) {
  const { rawLocale } = useI18n();
  const w = promptWords(rawLocale);
  const aiW = delegationAiWords(rawLocale);
  const theme = useTheme();
  const { slug, clock } = useBurrowBase();
  // One height for all three views, the sheet's tallest: it doesn't jump between the list and a short prompt.
  const height = useWindowDimensions().height * SHEET_SHARE;

  const repoPrompts = useMemo(() => codePrompts(prompts), [prompts]);
  const [view, setView] = useState<Step>('list');
  const [mode, setMode] = useState<'saved' | 'custom'>(() => (repoPrompts.length > 0 ? 'saved' : 'custom'));
  const [promptSearch, setPromptSearch] = useState('');
  const [filter, setFilter] = useState<CodePromptFilter>('all');
  const [openId, setOpenId] = useState<string | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [need, setNeed] = useState(false);
  const [wordsOpen, setWordsOpen] = useState(false);
  const [customText, setCustomText] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(t3ProjectId);
  const [aiDraft, setAiDraft] = useState<DelegationAiDraft>(() => delegationAiDraft(null));
  const [ownIt, setOwnIt] = useState(false);
  const [merge, setMerge] = useState(false);
  /** “Go on with its recommendations”: off on each opening, chosen for one run at a time. */
  const [goesOn, setGoesOn] = useState(false);
  /** The parts ticked per project, by name; none: the whole project. */
  const [ticked, setTicked] = useState<Record<string, string[]>>({});
  const answerField = useRef<TextInput>(null);
  const chipRow = useRef<ScrollView>(null);

  // Projects and models are asked for once the run is near, not while the person reads the list.
  const projectsQuery = usePromptProjects(visible && view !== 'list');
  const modelsQuery = usePromptModels(visible && view !== 'list');
  // Only a Whombat whose list says so takes the switch: one from before refuses the field.
  const goOnOffered = usePrompts(visible).goOn;
  const useSaved = useUsePrompt();
  const runCustom = useRunCodePrompt();
  const busy = useSaved.isPending || runCustom.isPending;

  const opened = useMemo(
    () => (mode === 'saved' && openId ? (repoPrompts.find((p) => p.id === openId) ?? null) : null),
    [mode, repoPrompts, openId],
  );
  const answer = opened ? (answers[opened.id] ?? '') : '';
  const list = useMemo(
    () => codePromptList(repoPrompts, promptSearch, filter, rawLocale),
    [repoPrompts, promptSearch, filter, rawLocale],
  );

  const projectView = promptPickerView(
    opened,
    projectsQuery.data,
    !!projectsQuery.error,
    projectSearch,
    clock(),
    rawLocale,
  );
  const allProjects = projectsQuery.data?.t3 === 'ready' ? (projectsQuery.data.projects ?? []) : [];
  const onlyProjectId = allProjects.length === 1 ? (allProjects[0]?.id ?? null) : null;
  useEffect(() => {
    if (onlyProjectId && !selectedProjectId) setSelectedProjectId(onlyProjectId);
  }, [onlyProjectId, selectedProjectId]);
  const selectedProject = useMemo(
    () => allProjects.find((p) => p.id === selectedProjectId) ?? null,
    [allProjects, selectedProjectId],
  );

  // The parts follow the chosen project; choosing one asks T3 Code to look at it when the Whombat has no fresh list.
  const parts = usePromptParts(slug, visible && view !== 'list');
  const selectParts = parts.select;
  useEffect(() => {
    selectParts(selectedProjectId);
  }, [selectParts, selectedProjectId]);
  // A Whombat from before the parts has no such step.
  const partsOn = parts.supported !== false;
  useEffect(() => {
    if (view === 'parts' && !partsOn) setView('ai');
  }, [view, partsOn]);
  const shownParts = promptPartsShown(parts.projectId === selectedProjectId ? parts.data : null);
  const partList = shownParts.kind === 'list' ? shownParts.parts : null;
  const tickedNames = selectedProjectId ? (ticked[selectedProjectId] ?? []) : [];
  const setTickedNames = (names: string[]) => {
    if (selectedProjectId) setTicked((was) => ({ ...was, [selectedProjectId]: names }));
  };

  const options = modelsQuery.data?.options ?? null;
  const savedAi = opened ? promptAiShown(opened.ai, options) : null;
  const menu = options ? delegationAiMenu(options, aiDraft, savedAi) : null;
  const modelQuiet = !modelsQuery.data
    ? modelsQuery.error
      ? problemText(modelsQuery.error, aiW.t3.unreachable, rawLocale)
      : aiW.loading
    : options
      ? null
      : aiW.t3[modelsQuery.data.t3 === 'ready' ? 'unreachable' : modelsQuery.data.t3];

  const openPrompt = (id: string) => {
    setOpenId(id);
    setNeed(false);
    setWordsOpen(false);
    setView('detail');
  };

  // A project chosen from the start (Start something on its page) passes the project step by.
  const afterPrompt: Step =
    t3ProjectId && selectedProjectId === t3ProjectId ? (partsOn ? 'parts' : 'ai') : 'project';

  /** Use on a project: a prompt that asks needs its answer first, then the run starts from the prompt's own settings. */
  const goOn = () => {
    if (!opened) return;
    if (!promptAnswerReady(opened, answer)) {
      setNeed(true);
      answerField.current?.focus();
      return;
    }
    setNeed(false);
    setOwnIt(!nearbyOff && opened.ownIt);
    setMerge(hasRepo && promptMayMerge(opened) && opened.merge);
    setAiDraft(
      opened.ai
        ? {
            provider: opened.ai.provider,
            model: opened.ai.model,
            effort: opened.ai.effort,
            fast: opened.ai.fast,
          }
        : delegationAiDraft(null),
    );
    setView(afterPrompt);
  };

  const goOnCustom = () => {
    if (!customText.trim()) return;
    setOwnIt(false);
    setMerge(false);
    setAiDraft(delegationAiDraft(null));
    setView(afterPrompt);
  };

  const saved = mode === 'saved' && opened !== null;
  // A big swing never merges by itself; nothing merges without a repository.
  const bigSwing = saved && !promptMayMerge(opened);
  const mayMerge = hasRepo && !bigSwing;
  const hasPrompt = saved ? promptAnswerReady(opened, answer) : customText.trim().length > 0;
  const canStart = hasPrompt && selectedProject !== null && !busy;

  const start = () => {
    if (!canStart || !selectedProject) return;
    const ai = delegationAiChoice(aiDraft, options ?? []);
    // Only a Whombat that answered with the parts gets them: one from before refuses the field.
    const focus = partsOn ? promptFocus(partList, tickedNames) : [];
    const where = {
      conversationId,
      ...(threadRootId ? { rootId: threadRootId } : {}),
      project: { id: selectedProject.id, title: selectedProject.title },
      ai,
      ownIt,
      merge: mayMerge && merge,
      ...(focus.length ? { focus } : {}),
      ...(goOnOffered && goesOn ? { goOn: true } : {}),
    };
    const after = {
      onSuccess: (r: { status: string; data?: UsePromptResponse }) => {
        if (r.status !== 'ok' || !r.data) return showFailure(w.useFailed, rawLocale);
        haptic('send');
        onUsed(r.data);
      },
      onError: (error: unknown) => showFailure(problemText(error, w.useFailed, rawLocale), rawLocale),
    };
    if (saved && opened) {
      useSaved.mutate(
        {
          params: { burrow: slug, promptId: opened.id },
          body: { ...where, ...(opened.ask ? { answer: answer.trim() } : {}) },
        },
        after,
      );
      return;
    }
    runCustom.mutate({ params: { burrow: slug }, body: { ...where, text: customText.trim() } }, after);
  };

  const field = textMetrics({ size: 15 });
  const fieldStyle = {
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.bg,
    color: theme.colors.ink,
    fontFamily: field.fontFamily,
    fontSize: field.fontSize,
  } as const;

  /* The list (also when the opened prompt is gone) ------------------------------------------------------------------ */
  if (view === 'list' || (view === 'detail' && !opened))
    return (
      <Frame key="list" height={height}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            paddingLeft: 16,
            paddingRight: 6,
          }}
        >
          <View style={{ flexShrink: 1 }}>
            <Text size={19} weight={700} accessibilityRole="header" numberOfLines={1}>
              {heading?.title ?? w.code.title}
            </Text>
            {heading?.subtitle ? (
              <Text size={13} color={theme.colors.mut} numberOfLines={1}>
                {heading.subtitle}
              </Text>
            ) : null}
          </View>
          <CloseButton label={w.code.close} onPress={onClose} />
        </View>
        {starts}
        <View style={{ paddingHorizontal: 16, paddingTop: 4, paddingBottom: 10 }}>
          <ModeTabs
            mode={mode}
            saved={w.code.savedTab}
            custom={w.code.customTab}
            onChange={(next) => {
              setMode(next);
              setOpenId(null);
            }}
          />
        </View>
        {mode === 'saved' ? (
          <>
            {repoPrompts.length > 0 ? (
              <>
                <View style={{ paddingHorizontal: 16 }}>
                  <TextInput
                    value={promptSearch}
                    onChangeText={setPromptSearch}
                    placeholder={w.code.promptSearch}
                    accessibilityLabel={w.code.promptSearch}
                    placeholderTextColor={theme.colors.placeholder}
                    selectionColor={theme.colors.brand}
                    cursorColor={theme.colors.ink}
                    autoCorrect={false}
                    autoCapitalize="none"
                    returnKeyType="search"
                    style={fieldStyle}
                  />
                </View>
                <ScrollView
                  ref={chipRow}
                  horizontal
                  showsHorizontalScrollIndicator={false}
                  keyboardShouldPersistTaps="handled"
                  style={{ flexGrow: 0, flexShrink: 0 }}
                  contentContainerStyle={{ gap: 6, paddingHorizontal: 16, paddingVertical: 10 }}
                >
                  {list.chips.map((c) => (
                    <Pill
                      key={c.id}
                      testID={`code-chip-${c.id}`}
                      label={c.label}
                      on={c.on}
                      onPress={() => setFilter(c.id)}
                      // Back from a prompt, the chip that is on shows where it is, not off past the edge.
                      onPlaced={
                        c.on
                          ? (x) => chipRow.current?.scrollTo({ x: Math.max(0, x - 16), animated: false })
                          : undefined
                      }
                    />
                  ))}
                </ScrollView>
              </>
            ) : null}
            <SheetScrollView
              keyboardDismissMode="on-drag"
              contentContainerStyle={{ paddingHorizontal: 8, paddingBottom: 12 }}
            >
              {repoPrompts.length === 0 ? (
                <Quiet text={w.code.promptEmpty} />
              ) : list.groups.length === 0 ? (
                <Quiet text={w.code.promptNone} />
              ) : (
                list.groups.map((g) => (
                  <View key={g.id}>
                    <View
                      accessible
                      accessibilityRole="header"
                      accessibilityLabel={`${g.label}, ${g.lines.length}`}
                      style={{
                        flexDirection: 'row',
                        justifyContent: 'space-between',
                        paddingHorizontal: 8,
                        paddingTop: 10,
                        paddingBottom: 5,
                      }}
                    >
                      <Label text={g.label} />
                      <Label text={String(g.lines.length)} />
                    </View>
                    {g.lines.map((line) => (
                      <PromptLineRow
                        key={line.key}
                        line={line}
                        asksWord={w.code.asksMark}
                        onPress={() => openPrompt(line.id)}
                      />
                    ))}
                  </View>
                ))
              )}
            </SheetScrollView>
          </>
        ) : (
          <SheetScrollView
            keyboardDismissMode="on-drag"
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 12 }}
          >
            <TextInput
              value={customText}
              onChangeText={setCustomText}
              placeholder={w.code.customPlaceholder}
              accessibilityLabel={w.code.customPlaceholder}
              placeholderTextColor={theme.colors.placeholder}
              selectionColor={theme.colors.brand}
              cursorColor={theme.colors.ink}
              maxLength={PROMPT_TEXT_MAX}
              multiline
              textAlignVertical="top"
              style={[fieldStyle, { minHeight: 120 }]}
            />
            {/* Right under the field, in the scrolling part: the sheet keeps both above the keyboard. */}
            <View style={{ paddingTop: 12 }}>
              <Button
                label={w.code.useOnProject}
                size="lg"
                disabled={!customText.trim()}
                onPress={goOnCustom}
              />
            </View>
          </SheetScrollView>
        )}
      </Frame>
    );

  /* A prompt's own view ---------------------------------------------------------------------------------------------- */
  if (view === 'detail' && opened) {
    const d = codePromptDetail(opened, clock(), rawLocale);
    const missing = need && !answer.trim();
    const showWords = interpolate(w.code.showWordsCount, {
      count: opened.text.length.toLocaleString(rawLocale ?? 'en'),
    });
    return (
      <Frame key="detail" height={height}>
        <BackRow
          label={w.title}
          hint={w.code.back}
          close={w.code.close}
          onClose={onClose}
          onPress={() => {
            setView('list');
            setNeed(false);
          }}
        />
        <SheetScrollView
          keyboardDismissMode="on-drag"
          contentContainerStyle={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 16, gap: 12 }}
        >
          <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
            <Label text={d.group} />
            {d.big ? (
              <View
                testID="code-prompt-big-tag"
                style={{
                  borderRadius: 999,
                  paddingHorizontal: 8,
                  paddingVertical: 1,
                  backgroundColor: theme.colors.mark,
                }}
              >
                <Text size={10.5} weight={500} mono uppercase tracking={0.04} color={theme.colors.ink2}>
                  {w.code.bigTag}
                </Text>
              </View>
            ) : null}
          </View>
          <Text size={21} weight={700} lh={1.15} tracking={-0.015} accessibilityRole="header">
            {d.title}
          </Text>
          {d.description ? (
            <Text size={15} lh={1.45} color={theme.colors.ink2}>
              {d.description}
            </Text>
          ) : (
            <Text size={15} lh={1.45} color={theme.colors.ink2}>
              <Text size={15} color={theme.colors.mut}>
                {`${w.code.noDescription} `}
              </Text>
              {d.firstLine}
            </Text>
          )}
          <View style={{ gap: 6 }}>
            {d.badges.length ? (
              <Fact term={w.code.builtFor}>
                <View style={{ gap: 4 }}>
                  {d.badges.map((b) => (
                    <View key={b.id} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
                      <BadgeTag id={b.id} word={b.word} />
                      <Text size={13} lh={1.4} color={theme.colors.mut} style={{ flexShrink: 1 }}>
                        {b.hint}
                      </Text>
                    </View>
                  ))}
                </View>
              </Fact>
            ) : null}
            <Fact term={w.code.uses}>
              {d.skills.length ? (
                d.skills.map((s) => <SkillChip key={s} name={s} />)
              ) : (
                <Text size={13} color={theme.colors.mut}>
                  {w.code.noSkills}
                </Text>
              )}
            </Fact>
            <Fact term={w.code.ran}>
              <Text size={13} lh={1.45} color={d.ran.length ? theme.colors.ink : theme.colors.mut}>
                {d.ran.length ? d.ran.join(', ') : w.code.notYet}
              </Text>
            </Fact>
          </View>
          <View>
            <Touchable
              onPress={() => setWordsOpen((o) => !o)}
              feedback="wash"
              ringRadius={8}
              accessibilityRole="button"
              accessibilityLabel={showWords}
              accessibilityState={{ expanded: wordsOpen }}
              style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6 }}
            >
              {wordsOpen ? (
                <ChevronDown size={16} color={theme.colors.ink2} strokeWidth={2} />
              ) : (
                <ChevronRight size={16} color={theme.colors.ink2} strokeWidth={2} />
              )}
              <Text size={13} weight={600} color={theme.colors.ink2}>
                {showWords}
              </Text>
            </Touchable>
            {wordsOpen ? (
              <View
                style={{
                  paddingVertical: 10,
                  paddingHorizontal: 12,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  backgroundColor: theme.colors.bg,
                }}
              >
                <Text size={12} mono lh={1.55} color={theme.colors.ink2} selectable>
                  {opened.text}
                </Text>
              </View>
            ) : null}
          </View>
          {opened.ask ? (
            <View
              style={{
                gap: 6,
                padding: 12,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: theme.colors.line2,
                backgroundColor: theme.colors.sf,
              }}
            >
              <Text size={13.5} weight={600}>
                {opened.ask.question}
              </Text>
              <Text
                testID={missing ? 'code-prompt-ask-needed' : 'code-prompt-ask-goes'}
                size={12}
                lh={1.4}
                color={missing ? theme.colors.warnText : theme.colors.mut}
                accessibilityLiveRegion="polite"
              >
                {missing ? w.code.askNeeded : w.code.askGoes}
              </Text>
              <TextInput
                ref={answerField}
                testID="code-prompt-answer"
                value={answer}
                onChangeText={(t) => {
                  setAnswers((all) => ({ ...all, [opened.id]: t }));
                  if (t.trim()) setNeed(false);
                }}
                placeholder={opened.ask.hint ?? undefined}
                accessibilityLabel={opened.ask.question}
                placeholderTextColor={theme.colors.placeholder}
                selectionColor={theme.colors.brand}
                cursorColor={theme.colors.ink}
                maxLength={PROMPT_ANSWER_MAX}
                multiline
                textAlignVertical="top"
                style={{
                  minHeight: 64,
                  paddingVertical: 8,
                  paddingHorizontal: 10,
                  borderRadius: 8,
                  borderWidth: 1,
                  borderColor: missing ? theme.colors.warn : theme.colors.line2,
                  backgroundColor: theme.colors.bg,
                  color: theme.colors.ink,
                  fontFamily: textMetrics({ size: 13.5 }).fontFamily,
                  fontSize: 13.5,
                }}
              />
              {/* Right under the field: the sheet keeps the field and the 72pt below it above the keyboard. */}
              <View style={{ paddingTop: 2 }}>
                <Button label={w.code.useOnProject} size="lg" onPress={goOn} />
              </View>
            </View>
          ) : null}
        </SheetScrollView>
        {opened.ask ? null : (
          <Footer>
            <Button label={w.code.useOnProject} size="lg" onPress={goOn} />
          </Footer>
        )}
      </Frame>
    );
  }

  /* The project ---------------------------------------------------------------------------------------------------- */
  const chosenTitle = saved && opened ? opened.title : w.code.customTab;
  const chosenAnswer = saved && opened?.ask ? answer.trim() : '';
  const chosenLine = saved && opened ? promptSummary(opened) : promptPreview(customText);
  if (view === 'project')
    return (
      <Frame key="project" height={height}>
        <BackRow
          label={chosenTitle}
          hint={w.code.back}
          close={w.code.close}
          onClose={onClose}
          onPress={() => {
            // The prompt's view opens at its top again, its words folded.
            setWordsOpen(false);
            setView(saved ? 'detail' : 'list');
          }}
        />
        <SheetScrollView keyboardDismissMode="on-drag" contentContainerStyle={{ paddingBottom: 12 }}>
          <View
            style={{
              marginHorizontal: 18,
              marginBottom: 14,
              paddingVertical: 12,
              paddingHorizontal: 14,
              gap: 3,
              borderRadius: 16,
              borderWidth: 1,
              borderColor: theme.colors.line,
              backgroundColor: theme.colors.bg,
            }}
          >
            <Text size={15} weight={600}>
              {chosenTitle}
            </Text>
            {chosenAnswer ? (
              <Text size={13} lh={1.4} color={theme.colors.ink2} numberOfLines={3}>
                {`“${chosenAnswer}”`}
              </Text>
            ) : (
              <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={2}>
                {chosenLine}
              </Text>
            )}
          </View>

          {/* Project */}
          <SectionLabel text={w.code.projectLabel} />
          <View style={{ paddingBottom: 14 }}>
            {projectView.kind === 'rows' || (projectView.kind === 'empty' && projectSearch) ? (
              <View style={{ paddingHorizontal: 18, paddingBottom: 8 }}>
                <TextInput
                  value={projectSearch}
                  onChangeText={setProjectSearch}
                  placeholder={w.pickSearch}
                  accessibilityLabel={w.pickSearch}
                  placeholderTextColor={theme.colors.placeholder}
                  selectionColor={theme.colors.brand}
                  cursorColor={theme.colors.ink}
                  autoCorrect={false}
                  autoCapitalize="none"
                  returnKeyType="search"
                  style={fieldStyle}
                />
              </View>
            ) : null}
            {projectView.kind === 'rows' ? (
              <View>
                {projectView.rows.map((r, i) => {
                  const on = r.id === selectedProjectId;
                  return (
                    <Touchable
                      key={r.id}
                      testID={`code-project-${r.id}`}
                      onPress={() => setSelectedProjectId(r.id)}
                      feedback="wash"
                      accessibilityRole="radio"
                      accessibilityState={{ checked: on }}
                      accessibilityLabel={r.label}
                      style={{
                        minHeight: 52,
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 10,
                        paddingVertical: 10,
                        paddingHorizontal: 18,
                        borderTopWidth: i === 0 ? 0 : 1,
                        borderTopColor: theme.colors.line,
                        backgroundColor: on ? theme.colors.sel : 'transparent',
                      }}
                    >
                      <Text
                        size={14}
                        weight={600}
                        color={theme.colors.brand}
                        style={{ width: 16, textAlign: 'center' }}
                      >
                        {on ? '✓' : ''}
                      </Text>
                      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                        <Text size={15} weight={600} numberOfLines={1}>
                          {r.title}
                        </Text>
                        {r.folder ? (
                          <Text size={12} mono color={theme.colors.mut} numberOfLines={1}>
                            {r.folder}
                          </Text>
                        ) : null}
                      </View>
                      {r.ran ? (
                        <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
                          {r.ran}
                        </Text>
                      ) : null}
                    </Touchable>
                  );
                })}
              </View>
            ) : (
              <View
                accessibilityLiveRegion="polite"
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  paddingHorizontal: 18,
                  paddingBottom: 6,
                }}
              >
                {projectView.kind === 'loading' ? (
                  <ActivityIndicator size="small" color={theme.colors.mut} />
                ) : null}
                <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
                  {projectView.text}
                </Text>
              </View>
            )}
          </View>
        </SheetScrollView>
        <Footer>
          <Button
            label={w.code.next}
            size="lg"
            disabled={!selectedProject}
            onPress={() => selectedProject && setView(partsOn ? 'parts' : 'ai')}
          />
        </Footer>
      </Frame>
    );

  /* The project's parts ---------------------------------------------------------------------------------------------- */
  if (view === 'parts') {
    const projectTitle = selectedProject?.title || selectedProject?.id || w.code.stepProject;
    return (
      <Frame key="parts" height={height}>
        <BackRow
          label={projectTitle}
          hint={w.code.back}
          close={w.code.close}
          onClose={onClose}
          onPress={() => setView('project')}
        />
        <SheetScrollView contentContainerStyle={{ paddingBottom: 12 }}>
          <SectionLabel text={w.code.partsLabel} />
          <Text
            size={13}
            lh={1.4}
            color={theme.colors.mut}
            style={{ paddingHorizontal: 18, paddingBottom: 10 }}
          >
            {w.code.partsHint}
          </Text>
          <CodeJobParts
            shown={shownParts}
            ticked={tickedNames}
            onTicked={setTickedNames}
            projectTitle={projectTitle}
            onLookAgain={parts.lookAgain}
            now={clock()}
          />
        </SheetScrollView>
        <Footer>
          <Button label={w.code.next} size="lg" disabled={!selectedProject} onPress={() => setView('ai')} />
        </Footer>
      </Frame>
    );
  }

  /* The AI and the options ---------------------------------------------------------------------------------------- */
  const ais = options ? promptAiProviders(options, aiDraft) : null;
  return (
    <Frame key="ai" height={height}>
      <BackRow
        label={partsOn ? w.code.stepParts : (selectedProject?.title ?? w.code.stepProject)}
        hint={w.code.back}
        close={w.code.close}
        onClose={onClose}
        onPress={() => setView(partsOn ? 'parts' : 'project')}
      />
      <SheetScrollView keyboardDismissMode="on-drag" contentContainerStyle={{ paddingBottom: 12 }}>
        {/* T3 Code's own providers, models and efforts */}
        <SectionLabel text={w.code.providerLabel} />
        {modelQuiet ? (
          <View
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 18,
              paddingBottom: 12,
            }}
          >
            {!modelsQuery.data && !modelsQuery.error ? (
              <ActivityIndicator size="small" color={theme.colors.mut} />
            ) : null}
            <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
              {modelQuiet}
            </Text>
          </View>
        ) : null}
        {ais && options ? (
          <View style={{ paddingBottom: 12 }}>
            <View
              style={{
                flexDirection: 'row',
                flexWrap: 'wrap',
                columnGap: 6,
                // Room for each pill's touch area above and below it.
                rowGap: 10,
                paddingHorizontal: 18,
                paddingBottom: 14,
              }}
            >
              <Pill
                testID="code-provider-default"
                label={w.aiDefault}
                on={!ais.providers.some((p) => p.on)}
                onPress={() => setAiDraft(withAiProvider(options, aiDraft, null))}
              />
              {ais.providers.map((p) => (
                <Pill
                  key={p.id}
                  testID={`code-provider-${p.id}`}
                  label={p.name}
                  on={p.on}
                  onPress={() => setAiDraft(withAiProvider(options, aiDraft, p.id))}
                />
              ))}
            </View>
            {ais.models.length ? (
              <>
                <SectionLabel text={aiW.model} />
                <ModelRows
                  label={aiW.model}
                  rows={ais.models.map((m) => ({
                    id: m.key,
                    label: m.label,
                    description: null,
                    isDefault: false,
                    picked: m.on,
                  }))}
                  more={0}
                  onPick={(id) => id && setAiDraft(withAiModel(options, aiDraft, id))}
                  onMore={() => {}}
                />
              </>
            ) : null}
            {menu?.selected && menu.efforts.length ? (
              <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 6 }}>
                <Label text={aiW.effort} header />
                <View
                  accessibilityRole="radiogroup"
                  accessibilityLabel={aiW.effort}
                  style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5, marginTop: 6 }}
                >
                  {menu.efforts.map((e) => (
                    <EffortPill
                      key={e.value}
                      label={e.word}
                      picked={e.on}
                      onPress={() => setAiDraft({ ...aiDraft, effort: e.value })}
                    />
                  ))}
                </View>
              </View>
            ) : null}
            {menu && menu.fast !== null ? (
              <FastRow
                row={{
                  kind: 'offered',
                  title: aiW.fast,
                  text: aiW.fastHint,
                  on: menu.fast,
                  note: null,
                }}
                onChange={(on) => setAiDraft({ ...aiDraft, fast: on })}
              />
            ) : null}
          </View>
        ) : null}

        {/* Options */}
        <SectionLabel text={w.code.optionsLabel} />
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <OptionSwitch
            testID="code-own-it"
            title={w.ownIt}
            hint={w.ownItHint}
            on={ownIt}
            onChange={setOwnIt}
          />
          {goOnOffered ? (
            <OptionSwitch
              testID="code-go-on"
              title={w.code.goOn}
              hint={w.code.goOnHint}
              on={goesOn}
              onChange={setGoesOn}
            />
          ) : null}
          {mayMerge ? (
            <OptionSwitch
              testID="code-merge"
              title={w.merge}
              hint={w.mergeHint}
              on={merge}
              onChange={setMerge}
            />
          ) : bigSwing && hasRepo ? (
            <View
              testID="code-merge-note"
              style={{
                marginHorizontal: 18,
                marginVertical: 10,
                paddingVertical: 9,
                paddingHorizontal: 11,
                borderRadius: 8,
                backgroundColor: theme.colors.mark,
              }}
            >
              <Text size={12.5} lh={1.45} color={theme.colors.ink2}>
                {w.code.bigNoMerge}
              </Text>
            </View>
          ) : null}
        </View>
      </SheetScrollView>
      <Footer>
        <Button label={w.code.start} size="lg" busy={busy} disabled={!canStart} onPress={start} />
      </Footer>
    </Frame>
  );
}

/** Saved prompts or Custom words, beside the sheet's title. */
function ModeTabs({
  mode,
  saved,
  custom,
  onChange,
}: {
  mode: 'saved' | 'custom';
  saved: string;
  custom: string;
  onChange: (mode: 'saved' | 'custom') => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf2,
        padding: 2,
        gap: 2,
      }}
    >
      {(['saved', 'custom'] as const).map((tab) => {
        const on = mode === tab;
        return (
          <Touchable
            key={tab}
            testID={`code-mode-${tab}`}
            onPress={() => onChange(tab)}
            accessibilityRole="button"
            accessibilityState={{ selected: on }}
            // 36dp inside the 2dp frame: padded to 44.
            hitSlop={{ top: 4, bottom: 4 }}
            style={{
              flex: 1,
              minHeight: 36,
              paddingHorizontal: 12,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 8,
              backgroundColor: on ? theme.colors.sf : 'transparent',
              borderWidth: on ? 1 : 0,
              borderColor: theme.colors.line2,
            }}
          >
            <Text size={13} weight={on ? 600 : 500} color={on ? theme.colors.ink : theme.colors.ink2}>
              {tab === 'saved' ? saved : custom}
            </Text>
          </Touchable>
        );
      })}
    </View>
  );
}

/** A prompt in the list: the big swing's dot, its title (with a mark when it asks), what it does in two lines, ›. */
function PromptLineRow({
  line,
  asksWord,
  onPress,
}: {
  line: CodePromptLine;
  asksWord: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      testID={`code-prompt-${line.key}`}
      onPress={onPress}
      feedback="wash"
      ringRadius={12}
      accessibilityRole="button"
      accessibilityLabel={line.label}
      style={{
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingVertical: 11,
        paddingHorizontal: 10,
        borderRadius: 12,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <View
        testID={line.big ? `code-prompt-dot-${line.key}` : undefined}
        style={{
          width: 7,
          height: 7,
          borderRadius: 3.5,
          marginTop: 7,
          backgroundColor: line.big ? theme.chart.chart4 : 'transparent',
        }}
      />
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Text size={14} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
            {line.title}
          </Text>
          {line.badges.map((b) => (
            <BadgeTag key={b.id} id={b.id} word={b.word} testID={`code-prompt-badge-${line.key}-${b.id}`} />
          ))}
          {line.asks ? (
            <View
              testID={`code-prompt-asks-${line.key}`}
              style={{
                paddingHorizontal: 6,
                borderRadius: 999,
                borderWidth: 1,
                borderColor: theme.colors.line2,
              }}
            >
              <Text size={10} weight={500} mono color={theme.colors.brand}>
                {asksWord}
              </Text>
            </View>
          ) : null}
        </View>
        <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={2}>
          {line.summary}
        </Text>
      </View>
      <View style={{ paddingTop: 2 }}>
        <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.8} />
      </View>
    </Touchable>
  );
}

/** Back to the list or to the prompt (“‹ Prompts”, “‹ <title>”), and Close. */
function BackRow({
  label,
  hint,
  close,
  onPress,
  onClose,
}: {
  label: string;
  hint: string;
  close: string;
  onPress: () => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 10,
        paddingLeft: 8,
        paddingRight: 6,
        paddingBottom: 4,
      }}
    >
      <Touchable
        testID="code-back"
        onPress={onPress}
        feedback="wash"
        ringRadius={10}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={hint}
        style={{
          minHeight: 44,
          flexShrink: 1,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 2,
          paddingHorizontal: 8,
          borderRadius: 10,
        }}
      >
        <ChevronLeft size={20} color={theme.colors.brand} strokeWidth={2} />
        <Text size={15} weight={600} color={theme.colors.brand} numberOfLines={1} style={{ flexShrink: 1 }}>
          {label}
        </Text>
      </Touchable>
      <CloseButton label={close} onPress={onClose} />
    </View>
  );
}

/** Close, at the top right of each view. */
function CloseButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      testID="code-close"
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={{
        minHeight: 44,
        minWidth: 44,
        justifyContent: 'center',
        paddingHorizontal: 10,
        borderRadius: 10,
      }}
    >
      <Text size={15} weight={600} color={theme.colors.brand} numberOfLines={1}>
        {label}
      </Text>
    </Touchable>
  );
}

/** A group chip over the list, or a provider: a 34dp pill, filled when on, with a 44dp touch area. */
function Pill({
  testID,
  label,
  on,
  onPress,
  onPlaced,
}: {
  testID: string;
  label: string;
  on: boolean;
  onPress: () => void;
  /** Where it sits in the row, once laid out. */
  onPlaced?: ((x: number) => void) | undefined;
}) {
  const theme = useTheme();
  return (
    <View onLayout={onPlaced ? (e) => onPlaced(e.nativeEvent.layout.x) : undefined}>
      <Touchable
        testID={testID}
        onPress={onPress}
        feedback={on ? 'fade' : 'wash'}
        ringRadius={999}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ selected: on }}
        // Up and down only: sideways it would reach into the next pill.
        hitSlop={{ top: 5, bottom: 5 }}
        style={{
          minHeight: 34,
          justifyContent: 'center',
          paddingHorizontal: 12,
          borderRadius: 999,
          borderWidth: 1,
          borderColor: on ? theme.colors.btn : theme.colors.line2,
          backgroundColor: on ? theme.colors.btn : theme.colors.sf,
        }}
      >
        <Text size={13} weight={500} color={on ? theme.colors.btnfg : theme.colors.ink}>
          {label}
        </Text>
      </Touchable>
    </View>
  );
}

/**
 * A view of the sheet, as tall as the sheet gets so it doesn't jump between views. The sheet itself makes room for the
 * keyboard in its scrolling part and keeps the field being typed in, and the button right under it, above it; so a
 * view with a field puts its button there, not in the footer.
 */
function Frame({ height, children }: { height: number; children: ReactNode }) {
  return <View style={{ height, flexShrink: 1 }}>{children}</View>;
}

/** Under the scrolling part, always in view: the view's one button. */
function Footer({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingTop: 12,
        paddingHorizontal: 16,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {children}
    </View>
  );
}

/** A fact of the prompt's view: “Uses”, “Ran”, in mono, beside what it is. */
function Fact({ term, children }: { term: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
      <Text size={11.5} weight={500} mono color={theme.colors.mut} style={{ minWidth: 64, paddingTop: 2 }}>
        {term}
      </Text>
      <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>{children}</View>
    </View>
  );
}

/** How a prompt is built to work, as a small tag in its badge's chart colour. */
function BadgeTag({ id, word, testID }: { id: PromptBadge; word: string; testID?: string }) {
  const theme = useTheme();
  const tone =
    id === 'council' ? theme.chart.chart2 : id === 'subagents' ? theme.chart.chart3 : theme.chart.chart1;
  return (
    <View
      testID={testID}
      style={{ flex: 0, paddingHorizontal: 6, borderRadius: 999, backgroundColor: `${tone}1f` }}
    >
      <Text size={10} weight={500} mono color={tone}>
        {word}
      </Text>
    </View>
  );
}

/** A skill the prompt's words name, with T3 Code's ready dot. */
function SkillChip({ name }: { name: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 5,
        paddingVertical: 1,
        paddingLeft: 7,
        paddingRight: 9,
        borderRadius: 999,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: theme.colors.ok }} />
      <Text size={11.5} weight={500} mono>
        {name}
      </Text>
    </View>
  );
}

/** Mono, upper case, quiet: a section's name or count. */
function Label({ text, header = false }: { text: string; header?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      size={10.5}
      weight={500}
      mono
      uppercase
      tracking={0.08}
      color={theme.colors.mut}
      accessibilityRole={header ? 'header' : undefined}
    >
      {text}
    </Text>
  );
}

function SectionLabel({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text
      size={10.5}
      weight={500}
      mono
      uppercase
      tracking={0.08}
      color={theme.colors.mut}
      accessibilityRole="header"
      style={{ paddingHorizontal: 18, paddingBottom: 8 }}
    >
      {text}
    </Text>
  );
}

function Quiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text
      size={13.5}
      lh={1.45}
      color={theme.colors.mut}
      style={{ paddingHorizontal: 10, paddingVertical: 8 }}
    >
      {text}
    </Text>
  );
}

function OptionSwitch({
  title,
  hint,
  on,
  onChange,
  testID,
}: {
  title: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingVertical: 11,
        paddingHorizontal: 18,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600}>
          {title}
        </Text>
        <Text size={12.5} lh={1.35} color={theme.colors.mut}>
          {hint}
        </Text>
      </View>
      <Switch
        testID={testID}
        value={on}
        onValueChange={onChange}
        accessibilityLabel={title}
        accessibilityHint={hint}
        accessibilityRole="switch"
        {...switchColors(theme, on)}
        style={{ minHeight: 44 }}
      />
    </View>
  );
}
