/** The owner's map and recurring problems share one live read. A link can land here without visiting Servers. */
import { useNavigationState } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  infrastructureAskSubject,
  infrastructureDetail,
  infrastructureGapsFor,
  infrastructureHref,
  infrastructureText,
  thingMark,
} from '@whombat/client';
import { useHomeOverview, useInfrastructure } from '@whombat/client/react';
import { type InfrastructureNode, type RecurringProblem, thingId } from '@whombat/core';
import { useMemo, useState } from 'react';
import { ActivityIndicator, Keyboard, ScrollView, View } from 'react-native';
import { useBurrowBase, useNowLabel } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { backWordUnder } from '../navigation/backWord';
import type { RootStackParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { RefreshCw } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { Button, ErrorState, QuietText, Section, SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { StatusMark } from '../ui/statusMark';
import { Touchable } from '../ui/Touchable';
import { type UnderlineTab, UnderlineTabs } from '../ui/UnderlineTabs';
import { DependencyMap, NodeDetails } from './infrastructure/DependencyMap';
import { MissingReadings } from './infrastructure/MissingReadings';
import { NodeTile } from './infrastructure/NodeLink';
import { RecurringProblems } from './infrastructure/RecurringProblems';
import { Risks } from './infrastructure/Risks';
import { NewChatSheet } from './NewChatSheet';

type Props = NativeStackScreenProps<RootStackParamList, 'Infrastructure'>;
type Tab = 'map' | 'risks' | 'problems';

export function InfrastructureScreen(props: Props) {
  const { t } = useMobileT();
  const { navigation } = props;
  if (useIsOwner()) return <OwnerInfrastructure {...props} />;
  return (
    <Screen>
      <BackBar
        label={t('screens2.common.back')}
        onPress={() => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'))}
      />
      <ErrorState text={t('screens2.infrastructure.owner')} />
    </Screen>
  );
}

function OwnerInfrastructure({ navigation, route }: Props) {
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const { rawLocale } = useI18n();
  const T = useMemo(() => infrastructureText(rawLocale), [rawLocale]);
  const { supported, pageData: data, isError, isPaused, isFetching, refetch } = useInfrastructure(slug);
  // Links can open the map before Servers has loaded the installed systems' marks and custom logos.
  const things = useHomeOverview({ params: { burrow: slug } }, { enabled: supported, retry: false }).data
    ?.things;
  const marks = useMemo(() => new Map(things?.map((t) => [t.id, thingMark(t)])), [things]);
  const id = route.params?.node || undefined;
  const detail = useMemo(() => (data && id ? infrastructureDetail(data, id) : null), [data, id]);
  const nodes = useMemo(() => new Map(data?.nodes.map((node) => [node.id, node])), [data?.nodes]);
  const labels = { map: T.overview, risks: T.explore, problems: T.recurring };
  const tabFor = (requested?: Tab): Tab =>
    requested === 'problems' || (requested === 'risks' && data?.risks) ? requested : 'map';
  const tab = tabFor(route.params?.tab);
  const overview = !id && tab === 'map';
  const gaps = useMemo(() => {
    if (!data) return [];
    if (id) return infrastructureGapsFor(data, id);
    // The summary already warns about older boxes that report only a partial flag.
    return overview && data.gaps?.length ? infrastructureGapsFor(data) : [];
  }, [data, id, overview]);
  const [asking, setAsking] = useState<InfrastructureNode | RecurringProblem | null>(null);
  const [pulling, setPulling] = useState(false);
  const bottom = useBottomRoom();
  const checked = useNowLabel((now) => (data ? T.checked(data.at, now, data.timeZone) : null));
  const stale = isError || isPaused;
  // Following a loop brings an existing page to the top. Its neighbours in the stack can change.
  const previous = useNavigationState((state) => {
    const index = state.routes.findIndex((r) => r.key === route.key);
    const under = state.routes[index - 1];
    return under?.name === 'Infrastructure' ? (under.params as Props['route']['params']) : null;
  });
  const previousTab = previous !== null && !previous?.node ? tabFor(previous?.tab) : null;
  const backLabel = previousTab
    ? labels[previousTab]
    : previous?.node
      ? (nodes.get(previous.node)?.name ?? T.title)
      : (route.params?.back ?? backWordUnder(navigation.getState(), route.key, rawLocale));
  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('ServersPlace'));
  const showOverview = () => navigation.popTo('Infrastructure', { tab: 'map' });
  const bar = (
    <BackBar
      label={backLabel}
      onPress={back}
      right={
        supported && data ? (
          <Touchable
            accessibilityLabel={T.refresh}
            accessibilityState={{ busy: isFetching }}
            disabled={isFetching}
            onPress={() => void refetch()}
            feedback="wash"
            ringRadius={24}
            style={{ width: 48, height: 48, justifyContent: 'center', alignItems: 'center' }}
          >
            {isFetching ? (
              <ActivityIndicator color={theme.colors.mut} />
            ) : (
              <RefreshCw size={19} color={theme.colors.ink2} />
            )}
          </Touchable>
        ) : null
      }
    />
  );
  const node = detail?.node;
  const notice = stale
    ? T.stale
    : tab === 'problems' && !id && data?.partial && !data.gaps?.length
      ? T.partial
      : null;
  const head = (
    <View style={{ paddingHorizontal: 16, paddingTop: 6, paddingBottom: 12, gap: 10 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <NodeTile node={node} marks={marks} large />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={22} weight={700} tracking={-0.01} accessibilityRole="header">
            {node?.name ?? T.title}
          </Text>
          {checked && data ? (
            <Text
              size={13}
              lh={1.4}
              color={theme.colors.mut}
              accessibilityLabel={`${checked}, ${T.date(data.at, data.timeZone)}, ${data.timeZone}`}
            >
              {checked}
            </Text>
          ) : null}
        </View>
      </View>
      {data && notice && !overview ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9 }}>
          <StatusMark level="needsLook" />
          <Text
            size={14}
            color={theme.colors.warnText}
            lh={1.4}
            style={{ flex: 1 }}
            accessibilityLiveRegion="polite"
          >
            {notice}
          </Text>
        </View>
      ) : null}
    </View>
  );
  if (!supported || !data || (id && !detail))
    return (
      <Screen>
        {bar}
        <ScrollView contentContainerStyle={{ paddingBottom: bottom + 16 }}>
          {head}
          {!supported ? (
            <QuietText>{T.older}</QuietText>
          ) : data ? (
            <View style={{ alignItems: 'center', paddingHorizontal: 16 }}>
              <QuietText>{T.missing}</QuietText>
              <Button label={T.overview} variant="secondary" wrap onPress={showOverview} />
            </View>
          ) : stale ? (
            <ErrorState text={T.failed} onRetry={() => void refetch()} />
          ) : (
            <SkeletonRows count={5} avatarSize={40} label={T.loading} />
          )}
        </ScrollView>
      </Screen>
    );

  const page = {
    T,
    view: data,
    marks,
    nodes,
    currentId: id,
    uncertain: stale || gaps.length > 0,
    contentContainerStyle: { paddingBottom: bottom + 16 },
    refreshControl: (
      <ThemedRefreshControl
        refreshing={pulling}
        onRefresh={() => {
          setPulling(true);
          void refetch({ cancelRefetch: false }).finally(() => setPulling(false));
        }}
      />
    ),
    select: (next: InfrastructureNode) => {
      Keyboard.dismiss();
      navigation.navigate('Infrastructure', { node: next.id });
    },
    ask: setAsking,
  };
  const readings = gaps.length ? <MissingReadings page={page} gaps={gaps} current={node} /> : null;
  // Navigate from this page, so on an unfolded phone the server list stays beside its details.
  const open = (item: InfrastructureNode) => {
    const { serverId, guestId, thingId: thing, name } = item;
    const back = node?.name ?? T.title;
    if (serverId && guestId) navigation.navigate('Guest', { serverId, guestId, title: name, back });
    else if (serverId && item.kind === 'storage')
      navigation.navigate('Thing', { thingId: thingId('server', serverId), back });
    else if (thing) navigation.navigate('Thing', { thingId: thing, title: name, back });
  };
  const tabs: UnderlineTab<Tab>[] = [{ key: 'map', label: labels.map }];
  if (data.risks?.length || tab === 'risks') tabs.push({ key: 'risks', label: labels.risks });
  if (data.problems.length || tab === 'problems')
    tabs.push({ key: 'problems', label: labels.problems, count: data.problems.length || undefined });
  const top = (
    <>
      {head}
      <View style={{ paddingHorizontal: 16, marginBottom: 14 }}>
        <UnderlineTabs<Tab>
          label={T.title}
          bleed={16}
          value={tab}
          onChange={(tab) => navigation.setParams({ tab })}
          tabs={tabs}
        />
      </View>
    </>
  );
  return (
    <Screen>
      {bar}
      <KeyboardAvoidingView style={{ flex: 1 }}>
        {detail ? (
          <NodeDetails
            {...page}
            head={
              <>
                {head}
                {readings ? <Section>{readings}</Section> : null}
              </>
            }
            detail={detail}
            onOverview={previousTab === 'map' ? undefined : showOverview}
            onOpen={infrastructureHref(detail.node) ? () => open(detail.node) : undefined}
          />
        ) : tab === 'map' ? (
          <DependencyMap
            {...page}
            head={
              <>
                {top}
                <Section>
                  <Text
                    size={15.5}
                    lh={1.45}
                    weight={500}
                    accessibilityLiveRegion="polite"
                    style={{ padding: 14, paddingBottom: readings ? 4 : 14 }}
                  >
                    {T.summary(data, stale)}
                  </Text>
                  {readings}
                </Section>
              </>
            }
          />
        ) : tab === 'risks' ? (
          <Risks {...page} head={top} />
        ) : (
          <RecurringProblems
            {...page}
            head={top}
            open={open}
            openThread={(messageId) => navigation.navigate('Thread', { messageId, back: T.title })}
          />
        )}
      </KeyboardAvoidingView>
      <NewChatSheet
        visible={!!asking}
        back={node?.name ?? T.title}
        onClose={() => setAsking(null)}
        subject={asking ? infrastructureAskSubject(asking) : null}
        initialText={asking ? ('occurrences' in asking ? T.fixQuestion(asking) : T.question(asking)) : null}
      />
    </Screen>
  );
}
