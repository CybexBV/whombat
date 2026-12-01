/**
 * The `/code` launcher sheet on the phone: choose a Prompt (saved repository prompt or custom text), then a T3 Code
 * Project, then T3 Code's own Model & effort (`delegations.models`, never Whombat's chat models), plus optional
 * Reshape / Merge switches.
 */
import {
  codePrompts,
  type DelegationAiDraft,
  delegationAiChoice,
  delegationAiDraft,
  delegationAiMenu,
  delegationAiWords,
  problemText,
  promptsFor,
  promptWords,
  withAiModel,
} from '@whombat/client';
import { PROMPT_TEXT_MAX, type Prompt, type UsePromptResponse } from '@whombat/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, Switch, TextInput, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { delegationAiModelRows } from '../data/delegation';
import { promptAiShown, promptPickerView, promptRow } from '../data/prompts';
import { usePromptModels, usePromptProjects, useRunCodePrompt, useUsePrompt } from '../data/usePrompts';
import { useI18n } from '../i18n';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { haptic } from '../ui/haptics';
import { Button } from '../ui/primitives';
import { Sheet } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { Touchable } from '../ui/Touchable';
import { EffortPill, FastRow, ModelRows } from './ChatRuntimeSheet';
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
}

export function CodeJobSheet(props: CodeJobSheetProps) {
  const { rawLocale } = useI18n();
  const w = promptWords(rawLocale);
  return (
    <Sheet
      visible={props.visible}
      onClose={props.onClose}
      label={w.code.title}
      closeLabel={w.cancel}
      surface="sf"
      maxHeight="92%"
    >
      {props.visible ? <CodeJobBody key={props.opening} {...props} /> : null}
    </Sheet>
  );
}

function CodeJobBody({ visible, prompts, conversationId, threadRootId, onClose, onUsed }: CodeJobSheetProps) {
  const { rawLocale } = useI18n();
  const w = promptWords(rawLocale);
  const aiW = delegationAiWords(rawLocale);
  const theme = useTheme();
  const { slug, clock } = useBurrowBase();
  const field = textMetrics({ size: 15.5 });

  const repoPrompts = useMemo(() => codePrompts(prompts), [prompts]);
  const [mode, setMode] = useState<'saved' | 'custom'>(() => (repoPrompts.length > 0 ? 'saved' : 'custom'));
  const [promptSearch, setPromptSearch] = useState('');
  const [selectedPromptId, setSelectedPromptId] = useState<string | null>(null);
  const [customText, setCustomText] = useState('');
  const [projectSearch, setProjectSearch] = useState('');
  const [selectedProjectId, setSelectedProjectId] = useState<string | null>(null);
  const [aiDraft, setAiDraft] = useState<DelegationAiDraft>(() => delegationAiDraft(null));
  const [ownIt, setOwnIt] = useState(false);
  const [merge, setMerge] = useState(false);

  const projectsQuery = usePromptProjects(visible);
  const modelsQuery = usePromptModels(visible);
  const useSaved = useUsePrompt();
  const runCustom = useRunCodePrompt();
  const busy = useSaved.isPending || runCustom.isPending;

  const selectedPrompt = useMemo(
    () =>
      mode === 'saved' && selectedPromptId
        ? (repoPrompts.find((p) => p.id === selectedPromptId) ?? null)
        : null,
    [mode, repoPrompts, selectedPromptId],
  );
  const visiblePrompts = useMemo(
    () => promptsFor(repoPrompts, promptSearch).map(promptRow),
    [repoPrompts, promptSearch],
  );

  const projectView = promptPickerView(
    selectedPrompt,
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

  const options = modelsQuery.data?.options ?? null;
  const savedAi = selectedPrompt ? promptAiShown(selectedPrompt.ai, options) : null;
  const menu = options ? delegationAiMenu(options, aiDraft, savedAi) : null;
  const modelQuiet = !modelsQuery.data
    ? modelsQuery.error
      ? problemText(modelsQuery.error, aiW.t3.unreachable, rawLocale)
      : aiW.loading
    : options
      ? null
      : aiW.t3[modelsQuery.data.t3 === 'ready' ? 'unreachable' : modelsQuery.data.t3];

  const pickPrompt = (id: string) => {
    const found = repoPrompts.find((p) => p.id === id);
    if (!found) return;
    setSelectedPromptId(found.id);
    setOwnIt(found.ownIt);
    setMerge(found.merge);
    setAiDraft(
      found.ai
        ? {
            provider: found.ai.provider,
            model: found.ai.model,
            effort: found.ai.effort,
            fast: found.ai.fast,
          }
        : delegationAiDraft(null),
    );
  };

  const switchMode = (next: 'saved' | 'custom') => {
    setMode(next);
    if (next === 'custom') {
      setOwnIt(false);
      setMerge(false);
    } else if (selectedPromptId) {
      pickPrompt(selectedPromptId);
    }
  };

  const hasPrompt = mode === 'saved' ? selectedPrompt !== null : customText.trim().length > 0;
  const canStart = hasPrompt && selectedProject !== null && !busy;

  const start = () => {
    if (!canStart || !selectedProject) return;
    const ai = delegationAiChoice(aiDraft, options ?? []);
    if (mode === 'saved' && selectedPrompt) {
      useSaved.mutate(
        {
          params: { burrow: slug, promptId: selectedPrompt.id },
          body: {
            conversationId,
            ...(threadRootId ? { rootId: threadRootId } : {}),
            project: { id: selectedProject.id, title: selectedProject.title },
            ai,
            ownIt,
            merge,
          },
        },
        {
          onSuccess: (r) => {
            if (r.status !== 'ok') return showFailure(w.useFailed, rawLocale);
            haptic('send');
            onUsed(r.data);
          },
          onError: (error) => showFailure(problemText(error, w.useFailed, rawLocale), rawLocale),
        },
      );
      return;
    }
    runCustom.mutate(
      {
        params: { burrow: slug },
        body: {
          conversationId,
          ...(threadRootId ? { rootId: threadRootId } : {}),
          project: { id: selectedProject.id, title: selectedProject.title },
          text: customText.trim(),
          ai,
          ownIt,
          merge,
        },
      },
      {
        onSuccess: (r) => {
          if (r.status !== 'ok') return showFailure(w.useFailed, rawLocale);
          haptic('send');
          onUsed(r.data);
        },
        onError: (error) => showFailure(problemText(error, w.useFailed, rawLocale), rawLocale),
      },
    );
  };

  const searchStyle = {
    minHeight: 44,
    paddingVertical: 10,
    paddingHorizontal: 12,
    borderRadius: 12,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.bg,
    color: theme.colors.ink,
    fontFamily: field.fontFamily,
    fontSize: field.fontSize,
  } as const;

  return (
    <ScrollView contentContainerStyle={{ paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
      <View style={{ paddingHorizontal: 18, paddingTop: 4, paddingBottom: 12 }}>
        <Text size={18} weight={700} accessibilityRole="header">
          {w.code.title}
        </Text>
      </View>

      {/* 1. Prompt */}
      <View
        style={{
          paddingHorizontal: 18,
          paddingBottom: 8,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 10,
        }}
      >
        <SectionLabel text={w.code.promptLabel} inline />
        <View
          accessibilityRole="tablist"
          style={{
            flexDirection: 'row',
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.bg,
            padding: 2,
            gap: 2,
          }}
        >
          {(['saved', 'custom'] as const).map((tab) => {
            const on = mode === tab;
            return (
              <Touchable
                key={tab}
                onPress={() => switchMode(tab)}
                accessibilityRole="tab"
                accessibilityState={{ selected: on }}
                style={{
                  minHeight: 36,
                  paddingHorizontal: 12,
                  justifyContent: 'center',
                  borderRadius: 8,
                  backgroundColor: on ? theme.colors.sf : 'transparent',
                }}
              >
                <Text size={13} weight={on ? 600 : 500} color={on ? theme.colors.ink : theme.colors.mut}>
                  {tab === 'saved' ? w.code.savedTab : w.code.customTab}
                </Text>
              </Touchable>
            );
          })}
        </View>
      </View>

      {mode === 'saved' ? (
        <View style={{ paddingBottom: 14 }}>
          {repoPrompts.length > 4 ? (
            <View style={{ paddingHorizontal: 18, paddingBottom: 8 }}>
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
                style={searchStyle}
              />
            </View>
          ) : null}
          {repoPrompts.length === 0 ? (
            <Quiet text={w.code.promptEmpty} />
          ) : visiblePrompts.length === 0 ? (
            <Quiet text={w.code.promptNone} />
          ) : (
            <View>
              {visiblePrompts.map((row, i) => {
                const on = row.id === selectedPromptId;
                return (
                  <Touchable
                    key={row.id}
                    onPress={() => pickPrompt(row.id)}
                    feedback="wash"
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={row.label}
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
                        {row.title}
                      </Text>
                      <Text size={13} lh={1.35} color={theme.colors.mut} numberOfLines={1}>
                        {row.preview}
                      </Text>
                    </View>
                  </Touchable>
                );
              })}
            </View>
          )}
        </View>
      ) : (
        <View style={{ paddingHorizontal: 18, paddingBottom: 14 }}>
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
            style={[searchStyle, { minHeight: 96 }]}
          />
        </View>
      )}

      {/* 2. Project */}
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
              style={searchStyle}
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

      {/* 3. Model & effort (T3 Code's own models and efforts) */}
      <SectionLabel text={w.code.modelLabel} />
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
      {menu && options ? (
        <View style={{ paddingBottom: 12 }}>
          <ModelRows
            label={aiW.model}
            rows={delegationAiModelRows(menu, aiW.t3Default)}
            more={0}
            onPick={(id) => setAiDraft(withAiModel(options, aiDraft, id ?? ''))}
            onMore={() => {}}
          />
          {menu.selected && menu.efforts.length ? (
            <View style={{ paddingHorizontal: 18, paddingTop: 12, paddingBottom: 6 }}>
              <SectionLabel text={aiW.effort} inline />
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
          {menu.fast !== null ? (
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

      {/* 4. Options */}
      <SectionLabel text={w.code.optionsLabel} />
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
        <OptionSwitch title={w.ownIt} hint={w.ownItHint} on={ownIt} onChange={setOwnIt} />
        <OptionSwitch title={w.merge} hint={w.mergeHint} on={merge} onChange={setMerge} />
      </View>

      <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 18, paddingTop: 14 }}>
        <Button label={w.cancel} variant="secondary" disabled={busy} onPress={onClose} style={{ flex: 1 }} />
        <Button label={w.code.start} busy={busy} disabled={!canStart} onPress={start} style={{ flex: 1 }} />
      </View>
    </ScrollView>
  );
}

function SectionLabel({ text, inline = false }: { text: string; inline?: boolean }) {
  const theme = useTheme();
  return (
    <Text
      size={10.5}
      weight={500}
      mono
      uppercase
      tracking={0.06}
      color={theme.colors.mut}
      accessibilityRole="header"
      style={inline ? undefined : { paddingHorizontal: 18, paddingBottom: 8 }}
    >
      {text}
    </Text>
  );
}

function Quiet({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 18, paddingBottom: 8 }}>
      {text}
    </Text>
  );
}

function OptionSwitch({
  title,
  hint,
  on,
  onChange,
}: {
  title: string;
  hint: string;
  on: boolean;
  onChange: (on: boolean) => void;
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
      <Switch value={on} onValueChange={onChange} accessibilityLabel={title} {...switchColors(theme, on)} />
    </View>
  );
}
