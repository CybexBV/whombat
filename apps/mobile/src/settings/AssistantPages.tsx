/**
 * The assistant's pages on the phone besides its own (docs/decisions/settings-pages.md): **AI and model** — the AI
 * sign-in, the model and effort, web search, a row to Usage and, under More options, AI on this Whombat — and **What it
 * may do**, then the detail pages Settings opens from a row with a chevron at the addresses they always had
 * (`settings/advanced/:part`): AI on this Whombat, Running (How it's doing's) and the keys (What it may do's). Leaving a
 * page with unsaved changes asks first.
 */

import { type RouteProp, StackActions, useRoute } from '@react-navigation/native';
import { agentKeysText, settingsDetailWords, settingsListWords, settingsUsageWords } from '@whombat/client';
import { useAgent, useClients, useSignIns } from '@whombat/client/react';
import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';
import { agentLoadProblem } from '../data/agentLoad';
import { agentKeyParam } from '../data/agentPage';
import { useBurrow } from '../data/BurrowProvider';
import { useAgentWords } from '../data/useAgent';
import { useI18n } from '../i18n';
import { NeedsNewerApp } from '../managed/NeedsNewerApp';
import { Card, LinkRow } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { KeysPart } from '../screens/agent/KeysPart';
import { MayPart } from '../screens/agent/MayPart';
import { type PartProps, useUnsavedGuard } from '../screens/agent/parts';
import { ServicesPart } from '../screens/agent/ServicesPart';
import { RunsOnSection } from '../screens/RunsOnSection';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { ErrorState, SkeletonRows } from '../ui/primitives';
import { AiOnThisWhombat, AiSignIns } from './AiSection';
import { MoreOptions } from './MoreOptions';
import { detailTarget } from './pages';
import { Bleed, SettingsPage, usePageWords } from './SettingsPages';
import { WebSearchCard } from './WebSearchCard';

/**
 * AI and model: how the assistant signs in to its AI (a card per provider, the phone's own sign-in under one that
 * isn't), which model it uses and how hard it thinks, web search, and Usage, a place of its own. The AI programs and
 * gateway on this Whombat are under More options. Pulling down reads the sign-ins and the profile again.
 */
export function SettingsAiScreen() {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const { slug } = useBurrow();
  const words = useAgentWords();
  const pages = usePageWords();
  const detail = settingsDetailWords(words.name, rawLocale).machine;
  const query = useAgent({ params: { burrow: slug } }, { retry: false });
  const signIns = useSignIns({}, { retry: false });
  const clients = useClients({}, { retry: false });
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([signIns.refetch(), clients.refetch(), query.refetch()]).catch(() => {});
    setRefreshing(false);
  };
  const profile = query.data;
  const problem = !profile && query.error ? agentLoadProblem(query.error, rawLocale) : null;
  // Usage is a place of its own (its old name, Spend, is its address); this row is the way to it.
  const usage = settingsUsageWords(words.name, rawLocale);
  return (
    <SettingsPage title={pages.ai.title} refreshing={refreshing} onRefresh={() => void refresh()}>
      <AiSignIns />
      {profile ? (
        <Bleed>
          <RunsOnSection profile={profile} onChanged={() => void query.refetch()} />
        </Bleed>
      ) : problem?.kind === 'newer' ? (
        <NeedsNewerApp />
      ) : problem ? (
        <ErrorState text={problem.text} onRetry={() => void query.refetch()} />
      ) : (
        <SkeletonRows count={2} lines={1} />
      )}
      <WebSearchCard />
      <Card>
        <LinkRow
          first
          title={usage.title}
          body={usage.line}
          label={`${usage.title}. ${usage.line}`}
          onPress={() => navigation.navigate('Spend', { back: pages.ai.title })}
        />
      </Card>
      <MoreOptions>
        <Card>
          <LinkRow
            first
            title={detail.title}
            body={detail.line}
            label={`${detail.title}. ${detail.line}`}
            onPress={() => navigation.navigate('SettingsAdvancedPart', { part: 'ai' })}
          />
        </Card>
      </MoreOptions>
    </SettingsPage>
  );
}

/** What the assistant may do: every permission on one page, the keys a page under it. */
export function SettingsMayScreen() {
  const pages = usePageWords();
  return <AgentPartPage title={pages.may.title}>{(props) => <MayPart {...props} />}</AgentPartPage>;
}

/**
 * A detail page at `settings/advanced/:part`: AI on this Whombat under “‹ AI and model”, Running under “‹ How it’s
 * doing”, the keys (at `key`) under “‹ What {assistant} may do”. Model and effort opens AI and model, where it is now;
 * anything else the Settings list.
 */
export function SettingsAdvancedPartScreen() {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const route = useRoute<RouteProp<RootStackParamList, 'SettingsAdvancedPart'>>();
  const words = useAgentWords();
  const pages = usePageWords();
  const details = settingsDetailWords(words.name, rawLocale);
  const target = detailTarget(route.params?.part);
  const elsewhere = target.kind === 'elsewhere' ? target.route : null;
  useEffect(() => {
    if (!elsewhere) return;
    if (elsewhere.name === 'Tabs') navigation.navigate('Tabs', { screen: 'Settings' });
    else navigation.dispatch(StackActions.replace(elsewhere.name, elsewhere.params));
  }, [elsewhere, navigation]);
  switch (target.kind) {
    case 'machine':
      return (
        <SettingsPage
          title={details.machine.title}
          back={pages.ai.title}
          onBack={() => navigation.navigate('SettingsAi')}
        >
          <PartLine line={details.machine.line} />
          <AiOnThisWhombat />
        </SettingsPage>
      );
    case 'running':
      return (
        <AgentPartPage
          title={details.running.title}
          line={details.running.line}
          back={pages.status.title}
          onBack={() => navigation.navigate('SettingsStatus')}
        >
          {(props) => <ServicesPart {...props} />}
        </AgentPartPage>
      );
    case 'keys': {
      const keys = agentKeysText(words.name, rawLocale);
      return (
        <AgentPartPage
          title={keys.title}
          line={keys.line}
          back={pages.may.title}
          onBack={() => navigation.navigate('SettingsMay')}
        >
          {(props) => <KeysPart {...props} showKey={agentKeyParam(route.params?.key)} />}
        </AgentPartPage>
      );
    }
    default:
      return <Screen>{null}</Screen>;
  }
}

function PartLine({ line }: { line: string }) {
  const theme = useTheme();
  return (
    <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 6, marginTop: -10 }}>
      {line}
    </Text>
  );
}

/**
 * A page that works on the assistant's profile: “‹ {back}”, its title and line, then the part (in its own scroll, with
 * pull to refresh) once the profile is read, with the guard that asks before unsaved changes are left.
 */
export function AgentPartPage({
  title,
  line,
  back,
  onBack,
  children,
}: {
  title: string;
  line?: string;
  /** The page under it; Settings when not given. */
  back?: string;
  onBack?: () => void;
  children: (props: PartProps) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { slug } = useBurrow();
  const words = useAgentWords();
  const query = useAgent({ params: { burrow: slug } }, { retry: false });
  const profile = query.data;
  const guard = useUnsavedGuard(profile?.agent.name ?? words.name, title);
  const goBack = () =>
    navigation.canGoBack()
      ? navigation.goBack()
      : onBack
        ? onBack()
        : navigation.navigate('Tabs', { screen: 'Settings' });
  const problem = !profile && query.error ? agentLoadProblem(query.error, rawLocale) : null;
  const props: PartProps | null = profile
    ? { profile, refetch: () => void query.refetch(), onDirtyChange: guard.onDirtyChange }
    : null;
  return (
    <Screen>
      <BackBar label={back ?? settingsListWords(rawLocale).back} onPress={goBack} />
      <View style={{ paddingHorizontal: 22, paddingTop: 2, gap: 4 }}>
        <Text size={25} weight={700} lh={1.15} tracking={-0.02} accessibilityRole="header">
          {title}
        </Text>
        {line ? (
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {line}
          </Text>
        ) : null}
      </View>
      <View style={{ flex: 1 }}>
        {props ? (
          children(props)
        ) : problem?.kind === 'newer' ? (
          <NeedsNewerApp />
        ) : problem?.kind === 'gone' ? (
          <ErrorState text={problem.text} />
        ) : problem ? (
          <ErrorState text={problem.text} onRetry={() => void query.refetch()} />
        ) : (
          <SkeletonRows count={3} lines={1} label={title} />
        )}
      </View>
    </Screen>
  );
}
