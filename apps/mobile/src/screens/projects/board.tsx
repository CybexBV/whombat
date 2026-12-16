/**
 * A project's board on the phone (docs/decisions/projects.md), from a Whombat that keeps one: the roadmap in lanes —
 * Now (the work at hand, then ideas there), Next with its queue, Later and Put aside — each idea a row of its own
 * (`idea.tsx`); what the assistant noticed, tentatively, each to talk about in the project chat; what shipped, by day,
 * with View changes, Try it and Report a problem; and what the assistant keeps in mind, edited here. Every change names
 * the board's revision: one made elsewhere meanwhile is refused, the page reads again, and nothing the person typed or
 * picked is lost.
 */
import { problemText, projectQueueChanged } from '@whombat/client';
import { useManageProject } from '@whombat/client/react';
import type {
  CodeProjectIdea,
  CodeProjectMemory,
  CodeProjectResponse,
  ProjectBoard,
  ProjectQueue,
  ProjectShipment,
  ProjectSignal,
} from '@whombat/core';
import { type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useBurrowBase, useNow } from '../../data/BurrowProvider';
import {
  firstShipments,
  MEMORY_FIELDS,
  type MemoryField,
  mergeMemory,
  queueExpiresAt,
  queueSettings,
  queueWords,
  type RoadmapRow,
  roadmap,
  shipmentDays,
  signalView,
} from '../../data/projectBoard';
import { useI18n, useMobileT } from '../../i18n';
import { useOpenUrl } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { Check } from '../../ui/icons';
import { QuietText } from '../../ui/primitives';
import { Segmented } from '../../ui/Segmented';
import { showFailure } from '../feedback';
import { type BoardPress, IdeaRow } from './idea';
import {
  Card,
  changedMeanwhile,
  HourStepper,
  LineButton,
  SectionHead,
  SmallButton,
  SwitchRow,
  WorkMark,
} from './parts';

/** Reads the project's page again and hands back what it says now. */
export type ReloadProject = () => Promise<CodeProjectResponse | undefined>;

/**
 * Sends one change to the board and reads the page again before the next can go, so no press names a revision the box
 * has moved past. `busy` names the press under way; every board button waits for it.
 */
function useBoardPress(codeProjectId: string, reload: ReloadProject) {
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const manage = useManageProject(slug, codeProjectId);
  const [busy, setBusy] = useState<string | null>(null);
  const press: BoardPress = async (key, body, failed) => {
    if (busy) return false;
    setBusy(key);
    try {
      await manage.mutateAsync(body);
      await reload();
      return true;
    } catch (error) {
      if (changedMeanwhile(error)) {
        await reload();
        showFailure(t('codeProjects.idea.changedMeanwhile'), rawLocale);
      } else showFailure(problemText(error, failed, rawLocale), rawLocale);
      return false;
    } finally {
      setBusy(null);
    }
  };
  return { busy, press };
}

/**
 * The roadmap in lanes: Now with the work at hand (`nowCards`, drawn by the page) and any idea placed there; Next with
 * the queue under it; Later; and the ideas put aside, folded.
 */
export function Roadmap({
  page,
  board,
  assistant,
  reload,
  nowCards,
  nowCount,
  onTalk,
}: {
  page: CodeProjectResponse;
  board: ProjectBoard;
  assistant: string;
  reload: ReloadProject;
  nowCards: ReactNode;
  nowCount: number;
  onTalk: (idea: CodeProjectIdea) => void;
}) {
  const { t } = useMobileT();
  const lanes = useMemo(() => roadmap(board, page.ideas), [board, page.ideas]);
  const { busy, press } = useBoardPress(page.project.id, reload);
  const [asideOpen, setAsideOpen] = useState(false);
  const row = (r: RoadmapRow) => (
    <IdeaRow
      key={r.idea.projectId}
      idea={r.idea}
      assistant={assistant}
      onTalk={() => onTalk(r.idea)}
      plan={{ row: r, board, busy, press }}
    />
  );
  const now = nowCount + lanes.now.length;
  return (
    <>
      {now > 0 ? (
        <>
          <SectionHead title={t('codeProjects.lane.now')} count={now} />
          {nowCards}
          {lanes.now.map(row)}
        </>
      ) : null}
      <SectionHead
        title={t('codeProjects.lane.next')}
        {...(lanes.next.length ? { count: lanes.next.length } : {})}
      />
      {lanes.next.length ? (
        lanes.next.map(row)
      ) : (
        <QuietText style={{ paddingBottom: 8 }}>{t('codeProjects.lane.emptyNext')}</QuietText>
      )}
      <QueueCard
        board={board}
        codeProjectId={page.project.id}
        timeZone={page.today.timeZone}
        assistant={assistant}
        reload={reload}
      />
      {lanes.later.length ? (
        <>
          <SectionHead title={t('codeProjects.lane.later')} count={lanes.later.length} />
          {lanes.later.map(row)}
        </>
      ) : null}
      {lanes.aside.length ? (
        <>
          <SectionHead title={t('codeProjects.lane.aside')} count={lanes.aside.length} />
          <View style={{ paddingBottom: 8 }}>
            <LineButton
              label={
                asideOpen
                  ? t('codeProjects.lane.asideHide')
                  : t('codeProjects.lane.asideShow', { count: lanes.aside.length })
              }
              expanded={asideOpen}
              onPress={() => setAsideOpen((o) => !o)}
            />
          </View>
          {asideOpen ? lanes.aside.map(row) : null}
        </>
      ) : null}
    </>
  );
}

/**
 * The queue under Next: whether the assistant starts approved ideas by itself, how many projects at once, between which
 * whole hours on the box's clock (the same hour twice: all day; an earlier end: overnight), whether it waits while a
 * decision is open, and when a one-off set up in a chat turns off. Change opens the controls; Save makes a schedule
 * that repeats every day.
 */
function QueueCard({
  board,
  codeProjectId,
  timeZone,
  assistant,
  reload,
}: {
  board: ProjectBoard;
  codeProjectId: string;
  timeZone: string;
  assistant: string;
  reload: ReloadProject;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const now = useNow();
  const manage = useManageProject(slug, codeProjectId);
  const [original, setOriginal] = useState(board.queue);
  const [draft, setDraft] = useState<ProjectQueue | null>(null);
  const changed = !!draft && projectQueueChanged(original, board.queue);
  const [saving, setSaving] = useState(false);
  const [conflict, setConflict] = useState(false);
  const words = queueWords(board.queue, assistant, now, timeZone, rawLocale);
  const oneOff = queueExpiresAt(board.queue) !== null;
  const change = (patch: Partial<ProjectQueue>) => setDraft((d) => (d ? { ...d, ...patch } : d));
  const save = async () => {
    if (!draft || saving || changed) return;
    setSaving(true);
    try {
      await manage.mutateAsync({ revision: board.revision, action: 'queue', queue: queueSettings(draft) });
      await reload();
      setDraft(null);
      setConflict(false);
    } catch (error) {
      if (changedMeanwhile(error)) {
        // The person's choices stay; the next Save names the board as it is now.
        await reload();
        setConflict(true);
      } else showFailure(problemText(error, t('codeProjects.queue.failed'), rawLocale), rawLocale);
    } finally {
      setSaving(false);
    }
  };
  return (
    <Card testID="code-queue">
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={10.5} weight={500} mono uppercase tracking={0.05} color={theme.colors.mut}>
            {t('codeProjects.queue.title')}
          </Text>
          <Text size={14} lh={1.4} color={theme.colors.ink2}>
            {words.head}
          </Text>
          {words.how ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {words.how}
            </Text>
          ) : null}
          {words.stops ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {words.stops}
            </Text>
          ) : null}
          {words.expires ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText}>
              {words.expires}
            </Text>
          ) : null}
        </View>
        {draft ? null : (
          <SmallButton
            label={t('codeProjects.queue.edit')}
            accessibilityLabel={`${t('codeProjects.queue.edit')}: ${t('codeProjects.queue.title')}`}
            onPress={() => {
              setConflict(false);
              setOriginal(board.queue);
              setDraft(queueSettings(board.queue));
            }}
          />
        )}
      </View>
      {draft ? (
        <View style={{ gap: 10, paddingTop: 4 }}>
          <SwitchRow
            label={t('codeProjects.queue.enabled')}
            value={draft.enabled}
            onChange={(enabled) => change({ enabled })}
          />
          <View style={{ gap: 6 }}>
            <Text size={13} color={theme.colors.mut}>
              {t('codeProjects.queue.limit')}
            </Text>
            <Segmented
              label={t('codeProjects.queue.limit')}
              options={[
                { value: '1', label: t('codeProjects.queue.limitOne') },
                { value: '2', label: t('codeProjects.queue.limitTwo') },
              ]}
              value={String(draft.limit) as '1' | '2'}
              onChange={(v) => change({ limit: v === '2' ? 2 : 1 })}
            />
          </View>
          <View>
            <HourStepper
              label={t('codeProjects.queue.from')}
              hour={draft.startHour}
              onChange={(startHour) => change({ startHour })}
            />
            <HourStepper
              label={t('codeProjects.queue.until')}
              hour={draft.endHour}
              onChange={(endHour) => change({ endHour })}
            />
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t('codeProjects.queue.hoursNote', { zone: timeZone })}
            </Text>
          </View>
          <SwitchRow
            label={t('codeProjects.queue.stopOnDecision')}
            hint={t('codeProjects.queue.stopHint')}
            value={draft.stopOnDecision}
            onChange={(stopOnDecision) => change({ stopOnDecision })}
          />
          {oneOff && draft.enabled ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t('codeProjects.queue.replacesOneOff')}
            </Text>
          ) : null}
          {conflict || changed ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
              {t(changed ? 'codeProjects.queue.changed' : 'codeProjects.queue.conflict')}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
            <SmallButton
              label={t('codeProjects.queue.cancel')}
              disabled={saving}
              onPress={() => {
                setDraft(null);
                setConflict(false);
              }}
            />
            <SmallButton
              label={t('codeProjects.queue.save')}
              disabled={changed}
              primary
              busy={saving}
              onPress={() => void save()}
            />
          </View>
        </View>
      ) : null}
    </Card>
  );
}

/** What the assistant noticed in the work, said as maybe, each with what it suggests and a way to talk about it. */
export function Signals({
  signals,
  assistant,
  onTalk,
}: {
  signals: readonly ProjectSignal[];
  assistant: string;
  onTalk: (fill: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const views = useMemo(
    () => signals.map((s) => signalView(s, assistant, rawLocale)),
    [signals, assistant, rawLocale],
  );
  if (!views.length) return null;
  return (
    <>
      <SectionHead title={t('codeProjects.signals.title')} count={views.length} />
      <Text size={12.5} lh={1.4} color={theme.colors.mut} style={{ paddingBottom: 8 }}>
        {t('codeProjects.signals.note', { assistant })}
      </Text>
      {views.map((v) => (
        <Card key={v.key} testID={`code-signal-${v.key}`}>
          <View style={{ flexDirection: 'row', gap: 10 }}>
            <View style={{ paddingTop: 3 }}>
              <WorkMark tone="calm" />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={14.5} lh={1.4} color={theme.colors.ink}>
                {v.text}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {v.advice}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
            <SmallButton
              label={t('codeProjects.signals.discuss')}
              accessibilityLabel={`${t('codeProjects.signals.discuss')}: ${v.text}`}
              onPress={() => onTalk(v.fill)}
            />
          </View>
        </Card>
      ))}
    </>
  );
}

/** At most this many shipped things show before Show more. */
const SHIPPED_FIRST = 6;

/** What shipped, by day on the box's clock: View changes and Try it where there's a place, Report a problem always. */
export function Shipped({
  history,
  timeZone,
  onReport,
}: {
  history: readonly ProjectShipment[];
  timeZone: string;
  onReport: (fill: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const openUrl = useOpenUrl();
  const now = useNow();
  const [all, setAll] = useState(false);
  const days = useMemo(
    () => shipmentDays(history, now, timeZone, rawLocale),
    [history, now, timeZone, rawLocale],
  );
  if (!days.length) return null;
  const shown = all ? days : firstShipments(days, SHIPPED_FIRST);
  return (
    <>
      <SectionHead title={t('codeProjects.history.title')} />
      {shown.map((day) => (
        <View key={day.key} style={{ paddingBottom: 6 }}>
          <Text size={12.5} weight={500} color={theme.colors.mut} style={{ paddingBottom: 2 }}>
            {day.day}
          </Text>
          {day.rows.map((row) => (
            <View
              key={row.key}
              testID={`code-shipped-${row.key}`}
              accessibilityLabel={row.spoken}
              style={{
                flexDirection: 'row',
                gap: 10,
                paddingVertical: 8,
                borderBottomWidth: 1,
                borderBottomColor: theme.colors.line,
              }}
            >
              <View style={{ paddingTop: 2 }}>
                <Check size={15} color={theme.colors.okText} strokeWidth={2.2} />
              </View>
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={14} color={theme.colors.ink2}>
                  {row.title}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {row.when}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, paddingTop: 2 }}>
                  {row.url ? (
                    <LineButton
                      label={t('codeProjects.history.view')}
                      accessibilityLabel={`${t('codeProjects.history.view')}: ${row.title}`}
                      onPress={() => row.url && openUrl(row.url)}
                    />
                  ) : null}
                  {row.tryUrl ? (
                    <LineButton
                      label={t('codeProjects.history.try')}
                      accessibilityLabel={`${t('codeProjects.history.try')}: ${row.title}`}
                      onPress={() => row.tryUrl && openUrl(row.tryUrl)}
                    />
                  ) : null}
                  <LineButton
                    label={t('codeProjects.history.report')}
                    accessibilityLabel={`${t('codeProjects.history.report')}: ${row.title}`}
                    onPress={() => onReport(row.report)}
                  />
                </View>
              </View>
            </View>
          ))}
        </View>
      ))}
      {history.length > SHIPPED_FIRST ? (
        <LineButton
          label={all ? t('codeProjects.history.less') : t('codeProjects.history.more')}
          expanded={all}
          onPress={() => setAll((a) => !a)}
        />
      ) : null}
    </>
  );
}

interface MemoryEdit {
  /** The memory the edit started from, or the box's once the person has seen a change made meanwhile. */
  base: CodeProjectMemory;
  draft: CodeProjectMemory;
  /** Fields changed both here and elsewhere: what elsewhere says, until the person picks. */
  theirs: Partial<Record<MemoryField, string>>;
}

/**
 * What the assistant keeps in mind about the project: what it's for, who it's for, what matters most, what was decided
 * and what was ruled out, each shown once written. Edit opens all five; a field the person hasn't touched follows the box while they type. On
 * Save the edit is merged with what the box has now: changes made elsewhere to other fields are kept, and a field both
 * changed keeps the person's words with the other version shown beside it, to look at before saving again.
 */
export function Memory({
  board,
  codeProjectId,
  assistant,
  reload,
}: {
  board: ProjectBoard;
  codeProjectId: string;
  assistant: string;
  reload: ReloadProject;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const manage = useManageProject(slug, codeProjectId);
  const [edit, setEdit] = useState<MemoryEdit | null>(null);
  const [saving, setSaving] = useState(false);
  const [merged, setMerged] = useState(false);
  const field = textMetrics({ size: 15 });
  const live = board.memory;
  const shown = (e: MemoryEdit, f: MemoryField) => (e.draft[f] === e.base[f] ? live[f] : e.draft[f]);
  const label = (f: MemoryField) => t(`codeProjects.memory.${f}`);

  const save = async () => {
    if (!edit || saving) return;
    setSaving(true);
    let current: ProjectBoard = board;
    try {
      for (let attempt = 0; ; attempt++) {
        const result = mergeMemory(edit.base, edit.draft, current.memory);
        if (result.conflicts.length) {
          setEdit({
            base: current.memory,
            draft: result.memory,
            theirs: Object.fromEntries(result.conflicts.map((f) => [f, current.memory[f]])),
          });
          setMerged(true);
          return;
        }
        try {
          await manage.mutateAsync({ revision: current.revision, action: 'memory', memory: result.memory });
          setEdit(null);
          setMerged(false);
          await reload();
          return;
        } catch (error) {
          // Changed elsewhere since the page read it: read it again and merge once more, keeping the person's words.
          if (!changedMeanwhile(error) || attempt > 0) throw error;
          const fresh = (await reload())?.board;
          if (!fresh) throw error;
          current = fresh;
        }
      }
    } catch (error) {
      showFailure(problemText(error, t('codeProjects.memory.failed'), rawLocale), rawLocale);
    } finally {
      setSaving(false);
    }
  };

  const empty = MEMORY_FIELDS.every((f) => !live[f].trim());
  return (
    <>
      <SectionHead
        title={t('codeProjects.memory.title', { assistant })}
        end={
          edit ? undefined : (
            <SmallButton
              label={t('codeProjects.memory.edit')}
              accessibilityLabel={`${t('codeProjects.memory.edit')}: ${t('codeProjects.memory.title', { assistant })}`}
              onPress={() => {
                setMerged(false);
                setEdit({ base: live, draft: live, theirs: {} });
              }}
            />
          )
        }
      />
      <Card testID="code-memory">
        {edit ? (
          <View style={{ gap: 12 }}>
            {merged ? (
              <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
                {t('codeProjects.memory.merged')}
              </Text>
            ) : null}
            {MEMORY_FIELDS.map((f) => {
              const theirs = edit.theirs[f];
              return (
                <View key={f} style={{ gap: 6 }}>
                  <Text size={13} weight={500} color={theme.colors.mut}>
                    {label(f)}
                  </Text>
                  <TextInput
                    value={shown(edit, f)}
                    onChangeText={(text) =>
                      setEdit((e) => (e ? { ...e, draft: { ...e.draft, [f]: text } } : e))
                    }
                    accessibilityLabel={label(f)}
                    placeholder={t('codeProjects.memory.empty')}
                    placeholderTextColor={theme.colors.placeholder}
                    selectionColor={theme.colors.brand}
                    maxLength={2000}
                    multiline
                    style={{
                      minHeight: 44,
                      paddingVertical: 10,
                      paddingHorizontal: 12,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: theirs !== undefined ? theme.colors.warn : theme.colors.line2,
                      backgroundColor: theme.colors.bg,
                      color: theme.colors.ink,
                      fontFamily: field.fontFamily,
                      fontSize: field.fontSize,
                    }}
                  />
                  {theirs !== undefined ? (
                    <View style={{ gap: 2 }}>
                      <Text size={12.5} lh={1.4} color={theme.colors.ink2}>
                        {theirs.trim()
                          ? t('codeProjects.memory.theirs', { text: theirs })
                          : t('codeProjects.memory.theirsEmpty')}
                      </Text>
                      <LineButton
                        label={t('codeProjects.memory.useTheirs')}
                        accessibilityLabel={`${t('codeProjects.memory.useTheirs')}: ${label(f)}`}
                        onPress={() =>
                          setEdit((e) => {
                            if (!e) return e;
                            const rest = { ...e.theirs };
                            delete rest[f];
                            return { ...e, draft: { ...e.draft, [f]: theirs }, theirs: rest };
                          })
                        }
                      />
                    </View>
                  ) : null}
                </View>
              );
            })}
            <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
              <SmallButton
                label={t('codeProjects.memory.cancel')}
                disabled={saving}
                onPress={() => {
                  setEdit(null);
                  setMerged(false);
                }}
              />
              <SmallButton
                label={t('codeProjects.memory.save')}
                primary
                busy={saving}
                onPress={() => void save()}
              />
            </View>
          </View>
        ) : empty ? (
          <Text size={14} lh={1.45} color={theme.colors.ink2}>
            {t('codeProjects.memory.allEmpty', { assistant })}
          </Text>
        ) : (
          <View style={{ gap: 10 }}>
            {/* Only what is written: Edit shows the empty ones to fill in. */}
            {MEMORY_FIELDS.filter((f) => live[f].trim()).map((f) => (
              <View key={f} style={{ gap: 2 }}>
                <Text size={12.5} weight={500} color={theme.colors.mut}>
                  {label(f)}
                </Text>
                <Text size={14} lh={1.45} color={theme.colors.ink2}>
                  {live[f].trim()}
                </Text>
              </View>
            ))}
          </View>
        )}
      </Card>
    </>
  );
}
