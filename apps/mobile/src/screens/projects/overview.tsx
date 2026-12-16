/**
 * The top of All projects on the phone (docs/decisions/projects.md): what changed in each project since the person's
 * last visit, each line opening its project, and where to start; then Waiting for you, the decisions across projects,
 * the most first. A project's decisions are read only when it is open (the first is), from its own page, so they are
 * exactly what its Needs you holds, each with what it holds up, what to do and what happens when it waits, and the
 * same answers as there: a plan or a permission is still approved in T3 Code, the person's own thread still answered
 * there or handed over.
 */
import { useCodeProject, useRefreshCodeProjects } from '@whombat/client/react';
import type { CodeProjectSummary, NeedsYouItem, ProjectBriefing } from '@whombat/core';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useBurrowBase, useNow } from '../../data/BurrowProvider';
import { askView, letterOf } from '../../data/codeProjects';
import {
  askDecision,
  briefingView,
  decisionProjects,
  inboxDecision,
  whereToStart,
} from '../../data/projectBoard';
import { useI18n, useMobileT } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, ChevronDown, ChevronUp } from '../../ui/icons';
import { SkeletonRows } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { NeedsYouSheet } from '../NeedsYouSheet';
import { AskCard, InboxRow } from './needsYou';
import { Card, ProjectMark, SectionHead, SmallButton, WorkMark } from './parts';

type OpenProject = (codeProjectId: string, name: string) => void;

/** Since the last visit: a line per project where something landed, reached Beta, finished or failed; where to start. */
export function Briefing({
  briefing,
  projects,
  timeZone,
  onOpen,
}: {
  briefing: ProjectBriefing;
  projects: readonly CodeProjectSummary[];
  timeZone: string;
  onOpen: OpenProject;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const now = useNow();
  const view = useMemo(
    () => briefingView(briefing, projects, now, timeZone, rawLocale),
    [briefing, projects, now, timeZone, rawLocale],
  );
  const start = whereToStart(projects, briefing, rawLocale);
  return (
    <>
      <SectionHead title={t('codeProjects.briefing.title')} />
      <Card testID="code-briefing">
        <Text size={12.5} color={theme.colors.mut}>
          {view.since}
        </Text>
        {view.lines.length ? (
          view.lines.map((line) => (
            <Touchable
              key={line.codeProjectId}
              testID={`code-briefing-${line.codeProjectId}`}
              onPress={() => onOpen(line.codeProjectId, line.name)}
              feedback="wash"
              ringRadius={10}
              accessibilityRole="button"
              accessibilityLabel={line.spoken}
              accessibilityHint={t('codeProjects.briefing.hint')}
              style={{
                flexDirection: 'row',
                gap: 10,
                minHeight: 44,
                alignItems: 'flex-start',
                paddingTop: 4,
              }}
            >
              <View style={{ paddingTop: 3 }}>
                {line.failed ? (
                  <WorkMark tone="bad" />
                ) : (
                  <Check size={14} color={theme.colors.okText} strokeWidth={2.4} />
                )}
              </View>
              <View style={{ flex: 1, gap: 1 }}>
                <Text size={14.5} color={theme.colors.ink2}>
                  <Text size={14.5} weight={600}>
                    {line.name}
                  </Text>
                  {` · ${line.counts}`}
                </Text>
                {line.latest ? (
                  <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
                    {line.latest}
                  </Text>
                ) : null}
              </View>
            </Touchable>
          ))
        ) : (
          <Text size={14} lh={1.45} color={theme.colors.ink2}>
            {t('codeProjects.briefing.quiet')}
          </Text>
        )}
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={14} lh={1.4} weight={500} style={{ flex: 1 }}>
            {start.text}
          </Text>
          {start.codeProjectId && start.name ? (
            <SmallButton
              label={t('codeProjects.briefing.open', { project: start.name })}
              primary
              onPress={() => start.codeProjectId && start.name && onOpen(start.codeProjectId, start.name)}
            />
          ) : null}
        </View>
      </Card>
    </>
  );
}

/**
 * Waiting for you: every project where something needs the person, the most first. Each opens in place (the first
 * opens by itself) and reads its page for its decisions; an Inbox item opens with its answers as in the Inbox.
 */
export function Decisions({
  projects,
  assistant,
  back,
  onOpen,
}: {
  projects: readonly CodeProjectSummary[];
  assistant: string;
  back: string;
  onOpen: OpenProject;
}) {
  const refresh = useRefreshCodeProjects();
  const list = useMemo(() => decisionProjects(projects), [projects]);
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [item, setItem] = useState<NeedsYouItem | null>(null);
  const { t } = useMobileT();
  if (!list.length) return null;
  const total = list.reduce((n, p) => n + p.needsYou, 0);
  return (
    <>
      <SectionHead title={t('codeProjects.decide.title')} count={total} />
      {list.map((p, i) => {
        const id = p.project.id;
        const isOpen = open[id] ?? i === 0;
        return (
          <DecisionProject
            key={id}
            summary={p}
            open={isOpen}
            assistant={assistant}
            back={back}
            onToggle={() => setOpen((o) => ({ ...o, [id]: !isOpen }))}
            onItem={setItem}
            onOpen={onOpen}
          />
        );
      })}
      <NeedsYouSheet
        item={item}
        onClose={() => {
          setItem(null);
          // A decided item leaves at once, not at the next read.
          refresh();
        }}
      />
    </>
  );
}

function DecisionProject({
  summary,
  open,
  assistant,
  back,
  onToggle,
  onItem,
  onOpen,
}: {
  summary: CodeProjectSummary;
  open: boolean;
  assistant: string;
  back: string;
  onToggle: () => void;
  onItem: (item: NeedsYouItem) => void;
  onOpen: OpenProject;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const navigation = useAppNavigation();
  const id = summary.project.id;
  const name = summary.project.name;
  // Read only while open: its own page says exactly what waits, as its Needs you does.
  const query = useCodeProject(slug, open ? id : null);
  const page = query.data;
  const count = t('codeProjects.decide.count', { count: summary.needsYou });
  const shown = page ? page.needsYou.inbox.length + page.needsYou.asks.length : 0;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View testID={`code-decide-${id}`} style={{ marginBottom: open ? 6 : 0 }}>
      <Touchable
        onPress={onToggle}
        feedback="wash"
        ringRadius={12}
        accessibilityRole="button"
        accessibilityLabel={t('codeProjects.decide.spoken', { project: name, count })}
        accessibilityState={{ expanded: open }}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48, paddingBottom: 8 }}
      >
        <ProjectMark seed={name} letter={letterOf(name)} size={28} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15.5} weight={700} numberOfLines={1}>
            {name}
          </Text>
          <Text size={13} weight={600} color={theme.colors.warnText}>
            {count}
          </Text>
        </View>
        <Chevron size={18} color={theme.colors.mut} />
      </Touchable>
      {open ? (
        !page ? (
          query.error ? (
            <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ paddingBottom: 10 }}>
              {t('codeProjects.decide.failed')}
            </Text>
          ) : (
            <SkeletonRows count={1} lines={2} label={t('codeProjects.decide.loading', { project: name })} />
          )
        ) : (
          <>
            {page.needsYou.inbox.map((it) => (
              <InboxRow
                key={it.id}
                item={it}
                why={inboxDecision(it, assistant, rawLocale)}
                onPress={() => onItem(it)}
              />
            ))}
            {page.needsYou.asks.map((a) => (
              <AskCard
                key={a.id}
                ask={askView(a, assistant, rawLocale)}
                codeProjectId={id}
                threadTitle={a.threadTitle}
                why={askDecision(a, assistant, rawLocale)}
                onTalk={(thread) =>
                  navigation.navigate('CodeProjectChat', {
                    codeProjectId: id,
                    title: name,
                    back,
                    fill: t('codeProjects.ask.talkFill', { thread }),
                  })
                }
              />
            ))}
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 8 }}>
              <Text size={13} lh={1.4} color={theme.colors.mut} style={{ flex: 1 }}>
                {shown === 0
                  ? t('codeProjects.decide.none')
                  : shown < summary.needsYou
                    ? t('codeProjects.decide.rest')
                    : ''}
              </Text>
              <SmallButton
                label={t('codeProjects.decide.open')}
                accessibilityLabel={t('codeProjects.briefing.open', { project: name })}
                onPress={() => onOpen(id, name)}
              />
            </View>
          </>
        )
      ) : null}
    </View>
  );
}
