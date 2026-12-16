/**
 * A project's goal on the phone (docs/decisions/projects-place.md), from a Whombat that keeps one: what the project
 * should achieve, what counts as done and an optional day, on the box's calendar. Edit writes all three; Mark achieved
 * and Reopen keep the words; Clear goal asks first. Without a goal it says what one is for and offers Set a goal. Every
 * change names the board's revision: one made elsewhere meanwhile is refused, the page reads again, and the person's
 * words stay to save again.
 */
import { problemText } from '@whombat/client';
import { useManageProject } from '@whombat/client/react';
import type { ProjectBoard, ProjectGoal } from '@whombat/core';
import { useState } from 'react';
import { Alert, Platform, View } from 'react-native';
import { useBurrowBase, useNowLabel } from '../../data/BurrowProvider';
import {
  addDays,
  type GoalDraft,
  goalDraft,
  goalFromDraft,
  goalView,
  todayIn,
} from '../../data/projectManagement';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { DateField } from '../../ui/DateField';
import { CalendarDays, CircleCheck } from '../../ui/icons';
import { showFailure } from '../feedback';
import type { ReloadProject } from './board';
import { Card, changedMeanwhile, LineButton, SectionHead, SmallButton } from './parts';

/** A new date starts two weeks from today: near enough to mean something, easy to move. */
const FIRST_DATE_DAYS = 14;

const sameGoal = (a: ProjectGoal | null | undefined, b: ProjectGoal | null | undefined) =>
  JSON.stringify(a ?? null) === JSON.stringify(b ?? null);

export function GoalSection({
  board,
  codeProjectId,
  assistant,
  timeZone,
  reload,
}: {
  board: ProjectBoard;
  codeProjectId: string;
  assistant: string;
  timeZone: string;
  reload: ReloadProject;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  // The box's calendar day: the card redraws when it turns, not with every tick of the clock.
  const today = useNowLabel((now) => todayIn(now, timeZone));
  const manage = useManageProject(slug, codeProjectId);
  const goal = board.goal ?? null;
  // The goal the edit started from, and the person's words, until saved.
  const [edit, setEdit] = useState<{ base: ProjectGoal | null; draft: GoalDraft } | null>(null);
  const [invalidDate, setInvalidDate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const [pressing, setPressing] = useState<'achieve' | 'clear' | null>(null);
  const field = textMetrics({ size: 15 });

  /** Sends a goal at the revision the page last read; true once the box took it and the page read it again. */
  const send = async (next: ProjectGoal | null, revision: number) => {
    await manage.mutateAsync({ revision, action: 'goal', goal: next });
    await reload();
  };

  const save = async () => {
    if (!edit || saving || invalidDate) return;
    // A background refresh can advance the revision while the editor is open.
    if (!sameGoal(goal, edit.base)) {
      setEdit({ ...edit, base: goal });
      setConflict(true);
      return;
    }
    const next = goalFromDraft(edit.draft, goal?.achieved ?? false);
    if (!next) return;
    setSaving(true);
    try {
      let revision = board.revision;
      for (let attempt = 0; ; attempt++) {
        try {
          await send(next, revision);
          setEdit(null);
          setConflict(false);
          return;
        } catch (error) {
          if (!changedMeanwhile(error) || attempt > 0) throw error;
          // Something else on the board changed: save again at once. The goal itself changed: let the person look.
          const fresh = (await reload())?.board;
          if (!fresh) throw error;
          if (!sameGoal(fresh.goal, edit.base)) {
            setEdit({ base: fresh.goal ?? null, draft: edit.draft });
            setConflict(true);
            return;
          }
          revision = fresh.revision;
        }
      }
    } catch (error) {
      showFailure(problemText(error, t('codeProjects.goal.failed'), rawLocale), rawLocale);
    } finally {
      setSaving(false);
    }
  };

  /** Mark achieved, Reopen and Clear: one press at the page's revision. */
  const quick = async (what: 'achieve' | 'clear', next: ProjectGoal | null) => {
    if (pressing) return;
    setPressing(what);
    try {
      await send(next, board.revision);
      if (what === 'clear') setEdit(null);
    } catch (error) {
      if (changedMeanwhile(error)) {
        await reload();
        showFailure(t('codeProjects.idea.changedMeanwhile'), rawLocale);
      } else showFailure(problemText(error, t('codeProjects.goal.failed'), rawLocale), rawLocale);
    } finally {
      setPressing(null);
    }
  };

  const clear = () =>
    Alert.alert(t('codeProjects.goal.clearAsk'), t('codeProjects.goal.clearHint', { assistant }), [
      { text: t('codeProjects.goal.cancel'), style: 'cancel' },
      { text: t('codeProjects.goal.clear'), style: 'destructive', onPress: () => void quick('clear', null) },
    ]);

  const open = () => {
    setInvalidDate(false);
    setConflict(false);
    setEdit({ base: goal, draft: goalDraft(goal) });
  };
  const change = (patch: Partial<GoalDraft>) =>
    setEdit((e) => (e ? { ...e, draft: { ...e.draft, ...patch } } : e));
  const input = {
    placeholderTextColor: theme.colors.placeholder,
    selectionColor: theme.colors.brand,
    multiline: true,
    style: {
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
    },
  } as const;
  const label = (text: string) => (
    <Text size={13} weight={500} color={theme.colors.mut}>
      {text}
    </Text>
  );

  const view = goal ? goalView(goal, today, rawLocale) : null;
  return (
    <>
      <SectionHead
        title={t('codeProjects.goal.title')}
        end={
          goal && !edit ? (
            <SmallButton
              label={t('codeProjects.goal.edit')}
              accessibilityLabel={t('codeProjects.goal.editSpoken')}
              onPress={open}
            />
          ) : undefined
        }
      />
      <Card testID="code-goal">
        {edit ? (
          <View style={{ gap: 12 }}>
            {conflict ? (
              <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
                {t('codeProjects.goal.conflict')}
              </Text>
            ) : null}
            <View style={{ gap: 6 }}>
              {label(t('codeProjects.goal.outcome'))}
              <TextInput
                {...input}
                value={edit.draft.outcome}
                onChangeText={(outcome) => change({ outcome })}
                accessibilityLabel={t('codeProjects.goal.outcome')}
                placeholder={t('codeProjects.goal.outcomePlaceholder')}
                maxLength={240}
              />
            </View>
            <View style={{ gap: 6 }}>
              {label(t('codeProjects.goal.success'))}
              <TextInput
                {...input}
                value={edit.draft.success}
                onChangeText={(success) => change({ success })}
                accessibilityLabel={t('codeProjects.goal.success')}
                placeholder={t('codeProjects.goal.successPlaceholder')}
                maxLength={600}
              />
            </View>
            <View style={{ gap: 6 }}>
              {label(t('codeProjects.goal.date'))}
              {edit.draft.due ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 14, flexWrap: 'wrap' }}>
                  <DateField
                    spoken={t('codeProjects.goal.dateSpoken')}
                    hint={t('codeProjects.goal.dateHint')}
                    value={edit.draft.due}
                    onChange={(due) => change({ due })}
                    onValidityChange={(valid) => setInvalidDate(!valid)}
                  />
                  <LineButton
                    label={t('codeProjects.goal.noDate')}
                    onPress={() => {
                      setInvalidDate(false);
                      change({ due: null });
                    }}
                  />
                </View>
              ) : (
                <View style={{ flexDirection: 'row' }}>
                  <SmallButton
                    label={t('codeProjects.goal.addDate')}
                    icon={CalendarDays}
                    onPress={() => change({ due: addDays(today, FIRST_DATE_DAYS) })}
                  />
                </View>
              )}
              {invalidDate ? (
                <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
                  {t('codeProjects.goal.invalidDate')}
                </Text>
              ) : edit.draft.due && Platform.OS !== 'ios' ? (
                <Text size={12} lh={1.35} color={theme.colors.mut}>
                  {t('codeProjects.goal.dateHint')}
                </Text>
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 2 }}>
              {goal ? (
                <SmallButton
                  label={t('codeProjects.goal.clear')}
                  disabled={saving || !sameGoal(edit.base, goal)}
                  busy={pressing === 'clear'}
                  onPress={clear}
                />
              ) : null}
              <View style={{ flex: 1 }} />
              <SmallButton
                label={t('codeProjects.goal.cancel')}
                disabled={saving}
                onPress={() => {
                  setEdit(null);
                  setConflict(false);
                }}
              />
              <SmallButton
                label={t('codeProjects.goal.save')}
                primary
                disabled={invalidDate || !edit.draft.outcome.trim()}
                busy={saving}
                onPress={() => void save()}
              />
            </View>
          </View>
        ) : view && goal ? (
          <View style={{ gap: 8 }}>
            <View accessible accessibilityLabel={view.spoken} style={{ gap: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
                <Text size={16} lh={1.35} weight={700} style={{ flex: 1 }}>
                  {view.outcome}
                </Text>
                {view.achieved ? (
                  <View
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 4,
                      paddingVertical: 2,
                      paddingHorizontal: 7,
                      borderRadius: 999,
                      borderWidth: 1,
                      borderColor: theme.colors.ok,
                    }}
                  >
                    <CircleCheck size={13} color={theme.colors.okText} strokeWidth={2.2} />
                    <Text size={12} weight={600} color={theme.colors.okText}>
                      {t('codeProjects.goal.reached')}
                    </Text>
                  </View>
                ) : null}
              </View>
              {view.success ? (
                <View style={{ gap: 1 }}>
                  <Text size={12.5} weight={500} color={theme.colors.mut}>
                    {t('codeProjects.goal.doneWhen')}
                  </Text>
                  <Text size={14} lh={1.45} color={theme.colors.ink2}>
                    {view.success}
                  </Text>
                </View>
              ) : null}
              {view.due ? (
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                  <CalendarDays size={14} color={view.late ? theme.colors.bad : theme.colors.mut} />
                  <Text size={13.5} color={view.late ? theme.colors.bad : theme.colors.ink2}>
                    {view.due}
                    {view.dueNote ? (
                      <Text
                        size={13.5}
                        weight={view.late ? 600 : 400}
                        color={view.late ? theme.colors.bad : theme.colors.mut}
                      >
                        {` · ${view.dueNote}`}
                      </Text>
                    ) : null}
                  </Text>
                </View>
              ) : null}
            </View>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <SmallButton
                label={t(view.achieved ? 'codeProjects.goal.reopen' : 'codeProjects.goal.achieve')}
                busy={pressing === 'achieve'}
                onPress={() => void quick('achieve', { ...goal, achieved: !goal.achieved })}
              />
            </View>
          </View>
        ) : (
          <View style={{ gap: 10 }}>
            <Text size={14} lh={1.45} color={theme.colors.ink2}>
              {t('codeProjects.goal.none', { assistant })}
            </Text>
            <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
              <SmallButton label={t('codeProjects.goal.set')} onPress={open} />
            </View>
          </View>
        )}
      </Card>
    </>
  );
}
