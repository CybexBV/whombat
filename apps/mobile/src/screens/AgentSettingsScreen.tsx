/**
 * Settings → the assistant by its name (docs/decisions/settings-pages.md): one page you scroll, no tabs. Under
 * “‹ Settings”, the agent standing in its look (Dusty or a friend) in the pose of the hour beside its name, then Name
 * and look (with the way of talking), then a row each for Memory (what it remembers about you and the notes it reads in
 * every chat), Looks ahead (what it checks on your calendar and mail, on a Whombat that has it) and Council (who sits
 * on the councils it asks), each opening its own page under “‹ {Name}”. `whombat://settings/agent` opens it,
 * `?part=council` one of those pages; an older part opens where it is now (the AI sign-in and the model on AI and model,
 * What it may do on its own page, the keys under it, what runs on How it's doing; `assistantTarget`). You change all of
 * it. Leaving a page with unsaved changes asks first. A failed load says what happened.
 */

import { StackActions } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { figurePoseAt } from '@whombat/avatars/figures';
import { hasLooksAhead, settingsDetailWords, settingsListWords } from '@whombat/client';
import { useAgent, useSessionProtocol } from '@whombat/client/react';
import { agentStatusCopy } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { DustyFigure } from '../avatars/DustyFigure';
import { useMomentHeight } from '../avatars/DustyMoment';
import { agentLoadProblem, contractMismatchLine } from '../data/agentLoad';
import { agentKeyParam, agentPageText } from '../data/agentPage';
import { useBurrow } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { useI18n } from '../i18n';
import { NeedsNewerApp } from '../managed/NeedsNewerApp';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { AgentPartPage } from '../settings/AssistantPages';
import { type AssistantDetail, assistantTarget } from '../settings/pages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { ErrorState, Skeleton, SkeletonRows } from '../ui/primitives';
import { CouncilPart } from './agent/CouncilPart';
import { LooksAheadPart } from './agent/LooksAheadPart';
import { MemoryPart } from './agent/MemoryPart';
import { NameAndFacePart } from './agent/NameAndFacePart';
import { type PartProps, useUnsavedGuard } from './agent/parts';

type Props = NativeStackScreenProps<RootStackParamList, 'SettingsAgent'>;

export function AgentSettingsScreen({ route, navigation }: Props) {
  const looksAhead = hasLooksAhead(useSessionProtocol());
  const target = assistantTarget(route.params?.part, { looksAhead }, agentKeyParam(route.params?.key));
  // An older part opens where it is now, in this page's place.
  const moved = useRef(false);
  const elsewhere = target.kind === 'elsewhere' ? target.route : null;
  useEffect(() => {
    if (!elsewhere || moved.current) return;
    moved.current = true;
    (navigation.replace as (name: string, params?: object) => void)(elsewhere.name, elsewhere.params);
  }, [elsewhere, navigation]);
  if (target.kind === 'elsewhere') return <Screen>{null}</Screen>;
  if (target.kind === 'detail') return <AssistantDetailPage part={target.part} />;
  return <AssistantPage looksAhead={looksAhead} />;
}

/** Memory, Looks ahead or Council as a page of its own, under “‹ {Name}”. */
function AssistantDetailPage({ part }: { part: AssistantDetail }) {
  const { rawLocale } = useI18n();
  const words = useAgentWords();
  const detail = settingsDetailWords(words.name, rawLocale)[part];
  return (
    <AgentPartPage title={detail.title} line={detail.line} back={words.Name}>
      {(props) =>
        part === 'memory' ? (
          <MemoryPart {...props} />
        ) : part === 'ahead' ? (
          <LooksAheadPart {...props} />
        ) : (
          <CouncilPart {...props} />
        )
      }
    </AgentPartPage>
  );
}

/** Dusty's height beside the name, where the screen has room. */
const HEAD_FIGURE = 140;
const HEAD_ROW = {
  flexDirection: 'row',
  alignItems: 'center',
  gap: 16,
  paddingHorizontal: 22,
  paddingBottom: 14,
} as const;

function AssistantPage({ looksAhead }: { looksAhead: boolean }) {
  const { rawLocale } = useI18n();
  const agentStatusCopyHere = agentStatusCopy(rawLocale);
  const agentPageTextHere = agentPageText(rawLocale);
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { slug } = useBurrow();
  const words = useAgentWords();
  const query = useAgent({ params: { burrow: slug } }, { retry: false });
  const profile = query.data;
  const name = profile?.agent.name ?? words.name;
  const guard = useUnsavedGuard(name, settingsDetailWords(name, rawLocale).memory.title);
  // Read when the page opens: the pose doesn't change while someone looks at it.
  const [pose] = useState(() => figurePoseAt(new Date().getHours()));
  const figure = useMomentHeight(HEAD_FIGURE);

  // What didn't match, in the log (`adb logcat`), paths and messages only.
  useEffect(() => {
    const line = contractMismatchLine(query.error);
    if (line) console.warn(`Settings → ${name}: the Whombat's answer doesn't match this app. ${line}`);
  }, [query.error, name]);
  const back = settingsListWords(rawLocale).back;
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'Settings' });

  if (!profile) {
    const problem = query.error ? agentLoadProblem(query.error, rawLocale) : null;
    return (
      <Screen>
        <BackBar label={back} onPress={goBack} />
        {problem?.kind === 'newer' ? (
          <NeedsNewerApp />
        ) : problem?.kind === 'gone' ? (
          <ErrorState text={problem.text} />
        ) : problem ? (
          <ErrorState text={problem.text} onRetry={() => void query.refetch()} />
        ) : (
          // The scroll's own top, so he stands where the page will show him.
          <View style={{ paddingTop: 14 }} accessibilityLabel={agentPageTextHere.loading(words.name)}>
            {/* He stands here already, so the head doesn't move when the page has read its name. */}
            <View style={HEAD_ROW}>
              {figure !== null ? <DustyFigure pose={pose} height={figure} /> : null}
              <Skeleton width={140} height={20} />
            </View>
            <SkeletonRows count={4} lines={1} />
          </View>
        )}
      </Screen>
    );
  }

  const agent = profile.agent;
  const props: PartProps = {
    profile,
    refetch: () => void query.refetch(),
    onDirtyChange: guard.onDirtyChange,
  };
  const details = settingsDetailWords(agent.name, rawLocale);
  const rows: AssistantDetail[] = looksAhead ? ['memory', 'ahead', 'council'] : ['memory', 'council'];
  return (
    <Screen>
      <BackBar label={back} onPress={goBack} />
      <View style={{ flex: 1 }}>
        <NameAndFacePart
          {...props}
          // One figure of the agent on the page, in its look, decorative: the name beside it is what a screen reader
          // says. It scrolls with the page, so the rows under it get the room.
          before={
            <View style={HEAD_ROW}>
              {figure !== null ? <DustyFigure pose={pose} height={figure} /> : null}
              <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                <Text
                  size={25}
                  weight={700}
                  lh={1.15}
                  tracking={-0.02}
                  accessibilityRole="header"
                  numberOfLines={1}
                >
                  {agent.name}
                </Text>
                <Text size={11} weight={500} mono tracking={0.05} color={theme.status[agent.status]}>
                  {agentStatusCopyHere[agent.status].label.toUpperCase()}
                </Text>
              </View>
            </View>
          }
          after={
            <View style={{ paddingHorizontal: 16 }}>
              <Card>
                {rows.map((part, i) => (
                  <LinkRow
                    key={part}
                    first={i === 0}
                    title={details[part].title}
                    body={details[part].line}
                    label={`${details[part].title}. ${details[part].line}`}
                    // A page of its own on top, so Back comes here.
                    onPress={() => navigation.dispatch(StackActions.push('SettingsAgent', { part }))}
                  />
                ))}
              </Card>
            </View>
          }
        />
      </View>
    </Screen>
  );
}
