/**
 * An idea on a project's roadmap, on the phone (docs/decisions/projects-place.md): where it stands, what it still waits
 * for and its next step on the row; tapped, what it waits for (changed from the box's choices, never itself or a loop),
 * Talk about it, its moves and Take out of queue. From a Whombat without the board it has Talk about it and Go.
 */
import { problemText } from '@whombat/client';
import { useDecideApproval, usePlanWrite, useRefreshCodeProjects } from '@whombat/client/react';
import { api, type CodeProjectIdea, type ManageProjectBody, type ProjectBoard } from '@whombat/core';
import { useState } from 'react';
import { View } from 'react-native';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  type BoardLane,
  enqueueBody,
  moveToLane,
  type RoadmapRow,
  readyToStart,
  roadmapStatus,
} from '../../data/projectBoard';
import {
  DEPENDENCIES_MAX,
  type Dependency,
  dependenciesBody,
  dependencyChoices,
  dependencyName,
  dependsOn,
  sameIds,
  waitsWords,
} from '../../data/projectManagement';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, ChevronDown, ChevronUp, TriangleAlert } from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';
import { CheckRow, SmallButton } from './parts';

/** Sends one change to the board; true once the box took it and the page read it again. */
export type BoardPress = (key: string, body: ManageProjectBody, failed: string) => Promise<boolean>;

/** What an idea's row needs to show its place on the roadmap and move it. */
export interface IdeaPlan {
  row: RoadmapRow;
  board: ProjectBoard;
  busy: string | null;
  press: BoardPress;
}

/**
 * An idea: its title, where it stands, what it still waits for, and its next step at hand — Go once the plan is drafted
 * and everything it waits for is done, Approve and queue (this plan as it is now, lined up in Next, also while it still
 * waits), Bring back for one put aside, else Talk about it. On the roadmap a tap opens the rest: what it waits for, Talk
 * about it, Move (up and down in its lane, to the other lane, put aside) and Take out of queue. From a Whombat without
 * the board it has Talk about it and Go, as before.
 */
export function IdeaRow({
  idea,
  assistant,
  onTalk,
  plan,
}: {
  idea: CodeProjectIdea;
  assistant: string;
  onTalk: () => void;
  plan?: IdeaPlan;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const refresh = useRefreshCodeProjects();
  const decide = useDecideApproval(slug);
  const start = usePlanWrite(api.plans.startStep);
  const [open, setOpen] = useState(false);
  const going = decide.isPending || start.isPending;
  const failed = (error?: unknown) =>
    showFailure(problemText(error, t('codeProjects.idea.goFailed'), rawLocale), rawLocale);
  const done = (r: { status: string }) => {
    if (r.status !== 'ok') failed();
    refresh();
  };
  // Go is the roadmap's own Go ahead: its approval when one waits, else the step that waits for it.
  const go = () => {
    if (idea.approvalNumber)
      return decide.mutate(
        { number: idea.approvalNumber, decision: 'approve' },
        { onSuccess: done, onError: failed },
      );
    if (idea.planId && idea.stepId)
      start.mutate(
        { params: { burrow: slug, planId: idea.planId, stepId: idea.stepId }, body: {} },
        { onSuccess: done, onError: failed },
      );
  };
  const lane = plan?.row.lane;
  const aside = lane === 'aside';
  // Nothing starts before what it waits for is done; lining it up in the queue may come first.
  const ready = plan ? readyToStart(plan.row) : true;
  const canGo =
    !aside && ready && idea.drafted && (!!idea.approvalNumber || (!!idea.planId && !!idea.stepId));
  const held = !!plan?.busy;
  const key = (what: string) => `${idea.projectId}:${what}`;
  const send = async (
    what: string,
    body: ManageProjectBody | null,
    failedKey: 'manageFailed' | 'approveFailed',
  ): Promise<boolean> =>
    plan && body ? plan.press(key(what), body, t(`codeProjects.idea.${failedKey}`)) : false;
  const enqueue =
    plan && !plan.row.queued && (lane === 'next' || lane === 'later') ? enqueueBody(plan.board, idea) : null;
  const status = plan
    ? roadmapStatus(plan.row, plan.board.queue.enabled, assistant, rawLocale)
    : idea.drafted
      ? t('codeProjects.idea.drafted')
      : t('codeProjects.idea.talking', { assistant });
  const waits = plan ? waitsWords(plan.row.dependencies, rawLocale) : null;
  const to = (target: BoardLane) => (plan ? moveToLane(plan.board, plan.row, target) : null);
  const moves: { what: string; label: string; spoken?: string; body: ManageProjectBody | null }[] = plan
    ? [
        ...(plan.row.up
          ? [
              {
                what: 'up',
                label: t('codeProjects.idea.up'),
                spoken: t('codeProjects.idea.upSpoken', { title: idea.title }),
                body: plan.row.up,
              },
            ]
          : []),
        ...(plan.row.down
          ? [
              {
                what: 'down',
                label: t('codeProjects.idea.down'),
                spoken: t('codeProjects.idea.downSpoken', { title: idea.title }),
                body: plan.row.down,
              },
            ]
          : []),
        ...(lane === 'next'
          ? [{ what: 'later', label: t('codeProjects.idea.toLater'), body: to('later') }]
          : []),
        ...(lane === 'later'
          ? [{ what: 'next', label: t('codeProjects.idea.toNext'), body: to('next') }]
          : []),
        ...(lane === 'next' || lane === 'later'
          ? [{ what: 'aside', label: t('codeProjects.idea.putAside'), body: to('aside') }]
          : []),
      ]
    : [];
  // Its one next step is on the row; Talk about it is that step while the idea is still a conversation.
  const talkOnRow = !plan || (!canGo && !enqueue && !aside);
  const dependencies =
    !!plan && !aside && (plan.row.dependencies !== undefined || plan.board.dependencyOptions !== undefined);
  const Chevron = open ? ChevronUp : ChevronDown;
  const head = (
    <View style={{ flexDirection: 'row', gap: 12 }}>
      {plan?.row.queued ? (
        <View style={{ marginTop: 2 }}>
          <Check size={14} color={theme.colors.okText} strokeWidth={2.4} />
        </View>
      ) : (
        <View
          style={{
            marginTop: 5,
            width: 9,
            height: 9,
            borderRadius: 5,
            borderWidth: 1.5,
            borderColor: theme.colors.mut,
          }}
        />
      )}
      <View style={{ flex: 1, gap: 1 }}>
        <Text size={14.5} weight={600}>
          {idea.title}
        </Text>
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {status}
        </Text>
        {waits ? (
          <Text size={12.5} lh={1.4} weight={500} color={theme.colors.warnText}>
            {waits}
          </Text>
        ) : null}
      </View>
      {plan ? (
        <View style={{ paddingTop: 1 }}>
          <Chevron size={18} color={theme.colors.mut} />
        </View>
      ) : null}
    </View>
  );
  const actions = [
    talkOnRow ? <SmallButton key="talk" label={t('codeProjects.idea.talk')} onPress={onTalk} /> : null,
    aside ? (
      <SmallButton
        key="back"
        label={t('codeProjects.idea.bringBack')}
        accessibilityLabel={`${t('codeProjects.idea.bringBack')}: ${idea.title}`}
        disabled={held}
        busy={plan?.busy === key('back')}
        onPress={() => void send('back', to('later'), 'manageFailed')}
      />
    ) : null,
    enqueue ? (
      <SmallButton
        key="enqueue"
        label={t('codeProjects.idea.approve')}
        primary={!canGo}
        disabled={held}
        busy={plan?.busy === key('enqueue')}
        onPress={() => void send('enqueue', enqueue, 'approveFailed')}
      />
    ) : null,
    canGo ? (
      <SmallButton
        key="go"
        label={t('codeProjects.idea.go')}
        primary
        disabled={held}
        busy={going}
        onPress={go}
      />
    ) : null,
  ].filter(Boolean);
  return (
    <View
      testID={`code-idea-${idea.projectId}`}
      style={{
        marginBottom: 8,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 14,
        borderWidth: 1,
        borderStyle: plan?.row.queued ? 'solid' : 'dashed',
        borderColor: theme.colors.line2,
        gap: 8,
      }}
    >
      {plan ? (
        <Touchable
          onPress={() => setOpen((o) => !o)}
          feedback="wash"
          ringRadius={10}
          accessibilityRole="button"
          accessibilityLabel={[idea.title, status, waits].filter(Boolean).join('. ')}
          accessibilityHint={t('codeProjects.idea.detailsHint')}
          accessibilityState={{ expanded: open }}
          style={{ minHeight: 44, justifyContent: 'center' }}
        >
          {head}
        </Touchable>
      ) : (
        head
      )}
      {actions.length ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
          {actions}
        </View>
      ) : null}
      {open && plan ? (
        <View
          style={{
            gap: 10,
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          {dependencies ? <Dependencies idea={idea} plan={plan} send={send} /> : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, justifyContent: 'flex-end' }}>
            {talkOnRow ? null : <SmallButton label={t('codeProjects.idea.talk')} onPress={onTalk} />}
            {moves.map((m) => (
              <SmallButton
                key={m.what}
                label={m.label}
                accessibilityLabel={m.spoken ?? `${m.label}: ${idea.title}`}
                disabled={held}
                busy={plan.busy === key(m.what)}
                onPress={() => void send(m.what, m.body, 'manageFailed')}
              />
            ))}
            {plan.row.queued ? (
              <SmallButton
                label={t('codeProjects.idea.unqueue')}
                accessibilityLabel={`${t('codeProjects.idea.unqueue')}: ${idea.title}`}
                disabled={held}
                busy={plan.busy === key('remove')}
                onPress={() =>
                  void send(
                    'remove',
                    { revision: plan.board.revision, action: 'remove', projectId: idea.projectId },
                    'manageFailed',
                  )
                }
              />
            ) : null}
          </View>
          {plan.row.queued && lane === 'next' ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut} style={{ textAlign: 'right' }}>
              {t('codeProjects.idea.revokeNote')}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

/** One thing an idea waits for: a tick once done, a ring while not, a warning when it is gone; its name and state. */
function DependencyLine({ dep }: { dep: Dependency }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const name = dependencyName(dep, rawLocale);
  const state = t(`codeProjects.deps.${dep.state}`);
  return (
    <View
      accessible
      accessibilityLabel={`${name}, ${state}`}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28 }}
    >
      {dep.state === 'done' ? (
        <Check size={14} color={theme.colors.okText} strokeWidth={2.4} />
      ) : dep.state === 'unavailable' ? (
        <TriangleAlert size={14} color={theme.colors.warnText} strokeWidth={2} />
      ) : (
        <View style={{ width: 14, alignItems: 'center' }}>
          <View
            style={{ width: 9, height: 9, borderRadius: 5, borderWidth: 1.5, borderColor: theme.colors.mut }}
          />
        </View>
      )}
      <Text size={13.5} color={theme.colors.ink2} numberOfLines={2} style={{ flex: 1 }}>
        {name}
      </Text>
      <Text size={12.5} color={dep.state === 'unavailable' ? theme.colors.warnText : theme.colors.mut}>
        {state}
      </Text>
    </View>
  );
}

/**
 * What an idea waits for, each with where it stands, and Change: the box's choices to tick (its other ideas and the
 * work at hand), never the idea itself, and never one that already waits for it (that would be a loop). Saving a change
 * takes back an approval for the queue, and the row says so first.
 */
function Dependencies({
  idea,
  plan,
  send,
}: {
  idea: CodeProjectIdea;
  plan: IdeaPlan;
  send: (what: string, body: ManageProjectBody, failedKey: 'manageFailed') => Promise<boolean>;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const id = idea.projectId;
  const deps = plan.row.dependencies ?? [];
  const editable = plan.board.dependencyOptions !== undefined;
  // What the person ticked, until saved: kept through a change made elsewhere meanwhile.
  const [picked, setPicked] = useState<string[] | null>(null);
  const [editingRevision, setEditingRevision] = useState<number | null>(null);
  const current = dependsOn(plan.board, id);
  const choices = picked ? dependencyChoices(plan.board, id, picked, rawLocale) : [];
  const changed = !!picked && !sameIds(picked, current);
  const full = !!picked && picked.length >= DEPENDENCIES_MAX;
  const held = !!plan.busy;
  const save = async () => {
    if (!picked || !changed) return;
    const body = dependenciesBody(plan.board, id, picked);
    if (await send('deps', { ...body, revision: editingRevision ?? body.revision }, 'manageFailed'))
      setPicked(null);
    setEditingRevision(null);
  };
  const toggle = (projectId: string) =>
    setPicked((p) =>
      p ? (p.includes(projectId) ? p.filter((x) => x !== projectId) : [...p, projectId]) : p,
    );
  return (
    <View style={{ gap: 4 }} testID={`code-deps-${id}`}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 30 }}>
        <Text
          size={10.5}
          weight={500}
          mono
          uppercase
          tracking={0.05}
          color={theme.colors.mut}
          style={{ flex: 1 }}
        >
          {t('codeProjects.deps.title')}
        </Text>
        {editable && !picked ? (
          <SmallButton
            label={t('codeProjects.deps.change')}
            accessibilityLabel={t('codeProjects.deps.changeSpoken', { title: idea.title })}
            disabled={held}
            onPress={() => {
              setEditingRevision(plan.board.revision);
              setPicked(current);
            }}
          />
        ) : null}
      </View>
      {picked ? (
        <>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {t('codeProjects.deps.pick')}
          </Text>
          {choices.length ? (
            choices.map((c) => {
              const sub =
                c.loops && !c.chosen
                  ? t('codeProjects.deps.loops')
                  : c.state
                    ? t(`codeProjects.deps.${c.state}`)
                    : null;
              return (
                <CheckRow
                  key={c.projectId}
                  label={c.title}
                  sub={sub}
                  checked={c.chosen}
                  disabled={held || (!c.chosen && (c.loops || full))}
                  onPress={() => toggle(c.projectId)}
                />
              );
            })
          ) : (
            <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
              {t('codeProjects.deps.noOptions')}
            </Text>
          )}
          {full ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {t('codeProjects.deps.max')}
            </Text>
          ) : null}
          {plan.row.queued && changed ? (
            <Text size={12.5} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
              {t('codeProjects.deps.revoke')}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end', paddingTop: 4 }}>
            <SmallButton
              label={t('codeProjects.deps.cancel')}
              disabled={held}
              onPress={() => setPicked(null)}
            />
            <SmallButton
              label={t('codeProjects.deps.save')}
              primary
              disabled={!changed}
              busy={plan.busy === `${id}:deps`}
              onPress={() => void save()}
            />
          </View>
        </>
      ) : deps.length ? (
        deps.map((d) => <DependencyLine key={d.projectId} dep={d} />)
      ) : (
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {t('codeProjects.deps.none')}
        </Text>
      )}
    </View>
  );
}
