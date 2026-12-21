/**
 * Settings → Personalization, the assistant's page (docs/decisions/settings-pages.md): one page you scroll, no tabs.
 * Under “‹ Settings”, a card with the agent standing in its look (Dusty or a friend) in the pose of the hour, its name
 * and Edit, which opens Name and look; then IN CHAT, a row each for Way of talking, Memory (what it remembers about you
 * and the notes it reads in every chat) and Looks ahead (on a Whombat that has it); then TOOLS, Skills and prompts. Each
 * row opens its own page under “‹ Personalization”. `whombat://settings/agent` opens it, `?part=memory` one of those
 * pages; an older part opens where it is now (the AI sign-in and the model on AI account, What it may do on Permissions,
 * the keys under it, what runs on How it's doing; `assistantTarget`). A failed load says what happened.
 */

import { StackActions } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { figurePoseAt } from '@whombat/avatars/figures';
import {
  agentFaceOf,
  hasLooksAhead,
  type SettingsAssistantWords,
  settingsAssistantWords,
  settingsDetailWords,
  settingsListWords,
} from '@whombat/client';
import {
  useAgent,
  useAssistantPreferences,
  useSaveAssistantPreferences,
  useSessionProtocol,
} from '@whombat/client/react';
import { talkingFace } from '@whombat/core';
import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Switch, View } from 'react-native';
import { DustyFigure } from '../avatars/DustyFigure';
import { useMomentHeight } from '../avatars/DustyMoment';
import { agentLoadProblem, contractMismatchLine } from '../data/agentLoad';
import { talkChoices } from '../data/agentName';
import { agentKeyParam, agentPageText } from '../data/agentPage';
import { useBurrow } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { useI18n } from '../i18n';
import { NeedsNewerApp } from '../managed/NeedsNewerApp';
import { useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { AgentPartPage } from '../settings/AssistantPages';
import { type AssistantDetail, assistantTarget } from '../settings/pages';
import { usePageWords } from '../settings/SettingsPages';
import { SubPages } from '../settings/SubPages';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { BookOpen, Lightbulb, type LucideIcon, MessageCircle } from '../ui/icons';
import { PlaceCard, PlaceRow } from '../ui/place';
import { Button, ErrorState, SectionLabel, Skeleton, SkeletonRows } from '../ui/primitives';
import { switchColors } from '../ui/switchColors';
import { LooksAheadPart } from './agent/LooksAheadPart';
import { MemoryPart } from './agent/MemoryPart';
import { NameAndFacePart } from './agent/NameAndFacePart';
import { PartScroll } from './agent/parts';
import { errorText } from './feedback';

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

/** Name and look, Way of talking, Memory or Looks ahead as a page of its own, under “‹ Personalization”. */
function AssistantDetailPage({ part }: { part: AssistantDetail }) {
  const { rawLocale } = useI18n();
  const words = useAgentWords();
  const page = usePageWords().assistant.title;
  const W = settingsAssistantWords(words.name, rawLocale);
  if (part === 'name' || part === 'talk')
    return (
      <AgentPartPage title={part === 'name' ? W.personal.identity : W.personal.talk} back={page}>
        {(props) => <NameAndFacePart {...props} only={part === 'name' ? 'identity' : 'talk'} />}
      </AgentPartPage>
    );
  const detail = settingsDetailWords(words.name, rawLocale)[part];
  return (
    <AgentPartPage title={detail.title} line={detail.line} back={page}>
      {(props) => (part === 'memory' ? <MemoryPart {...props} /> : <LooksAheadPart {...props} />)}
    </AgentPartPage>
  );
}

/** The assistant's height in its card, where the screen has room. */
const HERO_FIGURE = 120;

function AssistantPage({ looksAhead }: { looksAhead: boolean }) {
  const { rawLocale } = useI18n();
  const agentPageTextHere = agentPageText(rawLocale);
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { slug } = useBurrow();
  const words = useAgentWords();
  const pages = usePageWords();
  const query = useAgent({ params: { burrow: slug } }, { retry: false });
  const profile = query.data;
  const name = profile?.agent.name ?? words.name;
  // Read when the page opens: the pose doesn't change while someone looks at it.
  const [pose] = useState(() => figurePoseAt(new Date().getHours()));
  const figure = useMomentHeight(HERO_FIGURE);
  const [refreshing, setRefreshing] = useState(false);

  // What didn't match, in the log (`adb logcat`), paths and messages only.
  useEffect(() => {
    const line = contractMismatchLine(query.error);
    if (line) console.warn(`Settings → ${name}: the Whombat's answer doesn't match this app. ${line}`);
  }, [query.error, name]);
  const back = settingsListWords(rawLocale).back;
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'Settings' });
  const title = (
    <Text
      size={25}
      weight={700}
      lh={1.15}
      tracking={-0.02}
      accessibilityRole="header"
      style={{ paddingHorizontal: 22 }}
    >
      {pages.assistant.title}
    </Text>
  );

  if (!profile) {
    const problem = query.error ? agentLoadProblem(query.error, rawLocale) : null;
    return (
      <Screen>
        <BackBar label={back} onPress={goBack} />
        {title}
        {problem?.kind === 'newer' ? (
          <NeedsNewerApp />
        ) : problem?.kind === 'gone' ? (
          <ErrorState text={problem.text} />
        ) : problem ? (
          <ErrorState text={problem.text} onRetry={() => void query.refetch()} />
        ) : (
          <View style={{ paddingTop: 14 }} accessibilityLabel={agentPageTextHere.loading(words.name)}>
            {/* It stands here already, so the card doesn't move when the page has read its name. */}
            <View style={{ paddingHorizontal: 16 }}>
              <View style={[heroStyle(theme), { paddingVertical: 16 }]}>
                <Skeleton width={140} height={20} />
              </View>
            </View>
            <SkeletonRows count={3} lines={1} />
          </View>
        )}
      </Screen>
    );
  }

  const agent = profile.agent;
  const W = settingsAssistantWords(agent.name, rawLocale);
  const details = settingsDetailWords(agent.name, rawLocale);
  const talk = talkChoices(rawLocale).find((c) => c.value === talkingFace(agentFaceOf(agent)));
  const push = (part: AssistantDetail) => navigation.dispatch(StackActions.push('SettingsAgent', { part }));
  const rows: { part: AssistantDetail; icon: LucideIcon; title: string; line: string }[] = [
    { part: 'talk', icon: MessageCircle, title: W.personal.talk, line: talk?.name ?? words.talkLine },
    { part: 'memory', icon: BookOpen, title: details.memory.title, line: details.memory.line },
    ...(looksAhead
      ? [{ part: 'ahead' as const, icon: Lightbulb, title: details.ahead.title, line: details.ahead.line }]
      : []),
  ];
  return (
    <Screen>
      <BackBar label={back} onPress={goBack} />
      <PartScroll
        refreshing={refreshing}
        onRefresh={() => {
          setRefreshing(true);
          void query.refetch().finally(() => setRefreshing(false));
        }}
      >
        {title}
        <View style={{ paddingHorizontal: 16, paddingTop: 18, gap: 18 }}>
          {/* The assistant in its own look, decorative: its name beside it is what a screen reader says. */}
          <View style={heroStyle(theme)}>
            {figure !== null ? (
              <View style={{ alignSelf: 'flex-end', marginLeft: -6 }}>
                <DustyFigure pose={pose} height={figure} />
              </View>
            ) : null}
            <View style={{ flex: 1, minWidth: 0, paddingVertical: 16 }}>
              <Text size={20} weight={700} lh={1.2} tracking={-0.03}>
                {agent.name}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {W.personal.yourAssistant}
              </Text>
            </View>
            <Button
              label={W.common.edit}
              variant="secondary"
              accessibilityLabel={W.personal.editLabel}
              onPress={() => push('name')}
            />
          </View>
          <View>
            <SectionLabel>{W.personal.inChat.toUpperCase()}</SectionLabel>
            <PlaceCard>
              {rows.map((row, i) => (
                <PlaceRow
                  key={row.part}
                  first={i === 0}
                  icon={row.icon}
                  title={row.title}
                  line={row.line}
                  onPress={() => push(row.part)}
                />
              ))}
              <SuggestionsRow words={W} />
            </PlaceCard>
          </View>
          <SubPages parent="assistant" title={W.personal.tools.toUpperCase()} />
        </View>
      </PartScroll>
    </Screen>
  );
}

/** The card the assistant stands in: its colour, the figure at its foot, the name and Edit beside it. */
function heroStyle(theme: ReturnType<typeof useTheme>) {
  return {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    minHeight: 122,
    paddingHorizontal: 14,
    borderRadius: 18,
    overflow: 'hidden',
    backgroundColor: theme.colors.bubble,
  } as const;
}

/**
 * Suggestions: whether the assistant now and then offers to set something up for you, and, once you said “Don’t ask
 * again” to one, a way to undo that.
 */
function SuggestionsRow({ words: W }: { words: SettingsAssistantWords }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { slug } = useBurrow();
  const prefs = useAssistantPreferences(slug);
  const save = useSaveAssistantPreferences(slug);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);
  const run = (change: Parameters<typeof save>[0], done?: string) => {
    setNote(null);
    save(change).then(
      () => {
        if (done) {
          setNote({ text: done, bad: false });
          AccessibilityInfo.announceForAccessibility(done);
        }
      },
      (error: unknown) => {
        const text = errorText(error, rawLocale);
        setNote({ text, bad: true });
        AccessibilityInfo.announceForAccessibility(text);
      },
    );
  };
  return (
    <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          minHeight: 64,
          paddingVertical: 12,
          paddingHorizontal: 16,
        }}
      >
        <View style={{ width: 28, alignItems: 'center' }}>
          <Lightbulb size={20} color={theme.colors.ink2} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
          <Text size={16} weight={600}>
            {W.personal.suggestions}
          </Text>
          <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
            {W.personal.suggestionsLine}
          </Text>
        </View>
        <Switch
          value={prefs.suggestions}
          onValueChange={(suggestions) => run((current) => ({ ...current, suggestions }))}
          accessibilityLabel={W.personal.suggestions}
          accessibilityHint={W.personal.suggestionsLine}
          accessibilityRole="switch"
          {...switchColors(theme, prefs.suggestions)}
          style={{ minHeight: 44 }}
        />
      </View>
      {prefs.dontAsk.length > 0 || note ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4, alignItems: 'flex-start' }}>
          {prefs.dontAsk.length > 0 ? (
            <Button
              label={W.personal.resetDontAsk}
              variant="quiet"
              onPress={() => run((current) => ({ ...current, dontAsk: [] }), W.personal.resetDone)}
            />
          ) : null}
          {note ? (
            <Text size={13} lh={1.4} color={note.bad ? theme.colors.bad : theme.colors.mut}>
              {note.text}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
