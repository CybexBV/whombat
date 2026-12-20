/**
 * Search across All Whombats on the phone (docs/decisions/multi-box.md), the web's All Search: the chats each of the
 * person's Whombats finds for the words, newest first, and the servers and connections each one knows, every result
 * tagged with its Whombat (`allSearchView`). A result opens on its own Whombat. Asking stays with one Whombat the person
 * picks (the one new chats go to until they pick another), and its answer shows here with its Whombat's name.
 */
import { useIsFocused } from '@react-navigation/native';
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { appPath } from '@whombat/client';
import { licenceRefusalText } from '@whombat/client/managed';
import {
  type AllSearchChat,
  type AllSearchThing,
  allSearchScope,
  allSearchView,
  allWhombatsWords,
  askDeviceOf,
  type SearchSource,
  unifiedWords,
} from '@whombat/client/unified';
import { type AgentLook, type AnswerAction, formatAnswerMeta, type SearchAnswer } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { segmentCitations } from '@whombat/core/text';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { WhombatAvatar } from '../avatars/Avatars';
import { placeWords } from '../data/places';
import { useIsOwner } from '../data/role';
import { type SearchEntry, searchCopy } from '../data/search';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import type { RootStackParamList } from '../navigation/routes';
import { ResultRow, SearchField, SmallButton, StateCard } from '../screens/SearchScreen';
import { Text } from '../theme/Text';
import type { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { BackBar, Screen } from '../ui/headers';
import { Check, ChevronDown } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { SHELL_TARGET } from '../ui/places';
import { Skeleton } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Mark, useWhombatName, whombatAccentColor } from '../ui/whombatButton';
import { UnreachableLine } from './AllChat';
import { useAllData } from './dataContext';
import { useHomeInbox } from './homes';
import { hopOf, readableOthers, unreachableLine } from './model';
import { HomeSearchRow, SearchSources } from './SearchSources';
import { ForeignScope, openHrefOn } from './scope';
import { type BoxSearch, BoxSearchReader } from './searchReader';

type Props = NativeStackScreenProps<RootStackParamList, 'Search'>;

const NO_BOXES: readonly never[] = [];

export function AllSearchScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const copy = searchCopy(rawLocale);
  const w = unifiedWords(rawLocale).switcher;
  const aw = allWhombatsWords(rawLocale).search;
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const data = useAllData();
  const managed = useManaged();
  const owner = useIsOwner();
  const ownName = useWhombatName();
  const mounted = data?.mounted ?? managed?.applianceId ?? '';
  const boxes = data?.boxes ?? NO_BOXES;
  const [source, setSource] = useState<string | null>(null);
  const [draft, setDraft] = useState(route.params?.q ?? '');
  const [homeDraft, setHomeDraft] = useState<string | null>(null);
  const input = useRef<TextInput>(null);

  // Whose chats are searched: the person's own Whombats, as All Whombats' Chat reads them (a member has none there).
  const others = useMemo(() => readableOthers(boxes, mounted), [boxes, mounted]);
  const available = useMemo(
    () => [...(owner && mounted ? [mounted] : []), ...others.map((b) => b.device)],
    [owner, mounted, others],
  );
  const nameOf = useCallback(
    (device: string) =>
      boxes.find((b) => b.device === device)?.name ?? (device === mounted ? (ownName ?? device) : device),
    [boxes, mounted, ownName],
  );
  const colorOf = (device: string) => {
    const known = boxes.find((b) => b.device === device);
    return whombatAccentColor(known?.accent ?? null, theme);
  };

  // Only the owner's enabled Inbox targets. No check, stored Home session or household readings on this phone.
  const { t } = useMobileT();
  const inbox = useHomeInbox(useIsFocused());
  const scope = useMemo(
    () =>
      allSearchScope({
        source,
        whombats: available.map((device) => ({
          device,
          name: nameOf(device),
          accent: boxes.find((b) => b.device === device)?.accent ?? null,
        })),
        homes: inbox.on
          ? inbox.targets.map(({ box, short }) => ({
              box,
              name: inbox.targets.length > 1 ? t('homeInbox.homeKey', { key: short }) : t('homeInbox.home'),
            }))
          : [],
        locale: rawLocale,
      }),
    [source, available, boxes, nameOf, inbox.on, inbox.targets, rawLocale, t],
  );
  const { devices, selected } = scope;
  const homeOnly = selected?.kind === 'home';
  const local = homeOnly || !selected;
  const query = local ? (homeDraft ?? draft) : draft;
  const setQuery = local ? setHomeDraft : setDraft;
  const title = source === null && !scope.homes.length ? w.allSearchTitle : copy.title;
  const [reads, setReads] = useState<ReadonlyMap<string, BoxSearch>>(new Map());
  const report = useCallback((device: string, value: BoxSearch | null) => {
    setReads((cur) => {
      if (value === null ? !cur.has(device) : cur.get(device) === value) return cur;
      const next = new Map(cur);
      if (value === null) next.delete(device);
      else next.set(device, value);
      return next;
    });
  }, []);

  const read = useMemo(
    () =>
      allSearchView({
        q: query,
        order: devices,
        homes: scope.homes,
        browseHome: homeOnly,
        locale: rawLocale,
        reads,
        keyOf: (e: SearchEntry) => e.key,
      }),
    [query, devices, scope.homes, homeOnly, rawLocale, reads],
  );
  const firstRead = !!query.trim() && devices.some((device) => !reads.has(device));
  const found =
    firstRead && read.state === 'none' ? { ...read, state: 'loading' as const, loading: true } : read;
  const unreachable = unreachableLine(
    {
      boxes: source === null ? boxes : boxes.filter((b) => devices.includes(b.device)),
      mounted,
      failed: found.failed,
    },
    rawLocale,
  );

  // Who answers an Ask: one Whombat, the one new chats go to until the person picks another.
  const [picked, setPicked] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const askAt = askDeviceOf(devices, picked, mounted);
  const askRead = askAt ? reads.get(askAt) : undefined;
  const [asked, setAsked] = useState<{ q: string; device: string; answer: SearchAnswer } | null>(null);
  const [asking, setAsking] = useState(false);
  const [askProblem, setAskProblem] = useState<string | null>(null);
  const typed = query.trim();
  const request = useRef(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a reply belongs to these words on this Whombat.
  useEffect(() => {
    request.current++;
    setAsked(null);
    setAsking(false);
    setAskProblem(null);
  }, [askAt, typed]);
  const choose = ({ key, kind }: SearchSource) => {
    if (kind !== 'home') setHomeDraft(null);
    if (!selected) setDraft('');
    setSource(key);
    setPicking(false);
  };
  const runAsk = async () => {
    if (!typed || !askAt || !askRead || asking) return;
    const current = ++request.current;
    setAsking(true);
    setAskProblem(null);
    try {
      const answer = await askRead.ask(typed);
      if (current === request.current && answer && answer.status !== 'none')
        setAsked({ q: typed, device: askAt, answer });
    } catch (err) {
      if (current === request.current) setAskProblem(licenceRefusalText(err, rawLocale) ?? aw.noAnswer);
    } finally {
      if (current === request.current) setAsking(false);
    }
  };
  // The answer as its Whombat says it now (its live updates patch it), else as the Ask came back.
  const shownAnswer = (() => {
    if (!asked || asked.device !== askAt || asked.q !== typed || !askRead) return null;
    const live = reads.get(asked.device)?.answer;
    return live && live.id === asked.answer.id && live.status !== 'none' ? live : asked.answer;
  })();

  const openChat = (chat: AllSearchChat) => {
    const scope = reads.get(chat.device)?.scope ?? null;
    openHrefOn(scope?.hop ?? null, appPath(chat.result.link));
  };
  const openThing = ({ device, thing }: AllSearchThing<SearchEntry>) => {
    const o = thing.open;
    if (o.kind !== 'thing') return;
    const scope = reads.get(device)?.scope ?? null;
    if (o.href) return void openHrefOn(scope?.hop ?? null, o.href);
    const params = { thingId: o.thingId, title: o.title, back: title };
    if (scope) scope.hop(hopOf({ name: 'Thing', params }));
    else navigation.navigate('Thing', params);
  };
  const onAnswerAction = (action: AnswerAction) => {
    if (!shownAnswer || !asked) return;
    const read = reads.get(asked.device);
    if (!read) return;
    if (action.kind === 'post') void read.post(shownAnswer.id, action.conversationId).catch(() => {});
    else openHrefOn(read.scope?.hop ?? null, appPath(action.link));
  };
  const retry = () => {
    for (const device of found.failed) reads.get(device)?.retry();
  };

  const status =
    !selected || found.state === 'empty'
      ? ''
      : found.state === 'loading'
        ? copy.searching
        : copy.count(found.total);
  const goBack = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs'));
  const tagOf = (device: string) => <WhombatTag name={nameOf(device)} color={colorOf(device)} />;

  return (
    <Screen>
      {devices.map((device) =>
        device === mounted ? (
          <BoxSearchReader key={device} device={device} q={typed} report={report} />
        ) : (
          <OtherReader key={device} device={device} q={typed} report={report} others={others} />
        ),
      )}
      <BackBar label={route.params?.back ?? placeWords(rawLocale).chat} onPress={goBack} />
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={{ flex: 1, borderTopWidth: 1, borderTopColor: theme.colors.line }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          contentContainerStyle={{
            paddingHorizontal: 16,
            paddingTop: 20,
            paddingBottom: 28 + bottomRoom,
            gap: 12,
          }}
        >
          <View style={{ gap: 6 }}>
            <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header">
              {title}
            </Text>
            <Text size={15} lh={1.4} color={theme.colors.ink2}>
              {scope.intro}
            </Text>
          </View>
          {unreachable ? (
            <View style={{ marginHorizontal: -16 }}>
              <UnreachableLine text={unreachable} />
            </View>
          ) : null}
          <SearchField
            ref={input}
            value={query}
            onChange={setQuery}
            autoFocus={!route.params?.q}
            label={
              homeOnly ? w.searchThisHome : selected && source ? w.searchHere(selected.name) : copy.field
            }
            clearLabel={copy.clear}
          />
          <SearchSources filters={scope.filters} source={source} onChoose={choose} />
          <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {status}
          </Text>
          {shownAnswer && asked ? (
            <AnswerCard
              answer={shownAnswer}
              agent={reads.get(asked.device)?.agent ?? ''}
              look={reads.get(asked.device)?.look ?? null}
              whombat={nameOf(asked.device)}
              onAction={onAnswerAction}
            />
          ) : null}
          {!selected ? null : found.state === 'empty' ? (
            <StateCard icon title={copy.emptyTitle} body={scope.intro} />
          ) : found.state === 'loading' ? (
            <View accessibilityState={{ busy: true }} style={{ gap: 12 }}>
              <StateCard title={copy.looking(typed)} />
              <Skeleton height={64} radius={14} />
              <Skeleton height={64} radius={14} width="70%" />
            </View>
          ) : found.state === 'none' && !shownAnswer ? (
            found.failed.length ? (
              <StateCard
                title={copy.failedTitle}
                body={copy.failedBody}
                actions={[<SmallButton key="retry" label={copy.retry} onPress={retry} />]}
              />
            ) : (
              <StateCard
                figure="searching"
                title={copy.noneTitle(typed)}
                body={copy.noneBody}
                actions={[<SmallButton key="clear" label={copy.clear} onPress={() => setQuery('')} />]}
              />
            )
          ) : (
            <>
              {found.homes.length ? (
                <ResultGroup title={w.searchHomes} group="homes">
                  {found.homes.map((home, index) => (
                    <HomeSearchRow
                      key={home.key}
                      first={index === 0}
                      result={home}
                      openDoor={inbox.openDoor}
                    />
                  ))}
                </ResultGroup>
              ) : null}
              {found.chats.length ? (
                <ResultGroup title={copy.groups.chats} group="chats">
                  {found.chats.map((chat, i) => (
                    <ResultRow
                      key={chat.key}
                      first={i === 0}
                      entry={{
                        key: chat.key,
                        group: 'chats',
                        title: chat.result.snippet || chat.result.where,
                        line: chat.result.snippet ? chat.result.where : '',
                        terms: '',
                        open: { kind: 'thread', rootId: chat.result.id },
                      }}
                      label={interpolate(aw.chatOn, {
                        text: [chat.result.snippet, chat.result.where].filter(Boolean).join(', '),
                        whombat: nameOf(chat.device),
                      })}
                      tag={tagOf(chat.device)}
                      onPress={() => openChat(chat)}
                    />
                  ))}
                </ResultGroup>
              ) : null}
              {found.things.length ? (
                <ResultGroup title={copy.groups.things} group="things">
                  {found.things.map((thing, i) => (
                    <ResultRow
                      key={thing.key}
                      first={i === 0}
                      entry={thing.thing}
                      label={interpolate(aw.chatOn, {
                        text: [thing.thing.title, thing.thing.line].filter(Boolean).join(', '),
                        whombat: nameOf(thing.device),
                      })}
                      tag={tagOf(thing.device)}
                      onPress={() => openThing(thing)}
                    />
                  ))}
                </ResultGroup>
              ) : null}
              {found.state === 'results' && found.failed.length ? (
                <View
                  style={{
                    flexDirection: 'row',
                    flexWrap: 'wrap',
                    alignItems: 'center',
                    gap: 8,
                    marginTop: 8,
                  }}
                >
                  <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ flexShrink: 1 }}>
                    {copy.partial}
                  </Text>
                  <SmallButton label={copy.retry} onPress={retry} />
                </View>
              ) : null}
            </>
          )}
          {typed && askAt && askRead ? (
            <View style={{ gap: 8, marginTop: 8 }} testID="all-search-ask">
              {devices.length > 1 ? (
                <Touchable
                  onPress={() => setPicking(true)}
                  feedback="wash"
                  ringRadius={10}
                  accessibilityRole="button"
                  accessibilityLabel={`${w.agentOn(askRead.agent, nameOf(askAt))}. ${aw.pick}`}
                  accessibilityState={{ expanded: picking }}
                  style={{ minHeight: SHELL_TARGET, flexDirection: 'row', alignItems: 'center', gap: 8 }}
                >
                  <Text size={11.5} mono color={theme.colors.mut}>
                    {w.whoAnswers}
                  </Text>
                  <Text size={14} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
                    {w.agentOn(askRead.agent, nameOf(askAt))}
                  </Text>
                  <ChevronDown size={14} color={theme.colors.mut} strokeWidth={2.25} />
                </Touchable>
              ) : null}
              <View style={{ alignItems: 'flex-start' }}>
                <SmallButton
                  label={w.allSearchAsk(askRead.agent, nameOf(askAt))}
                  onPress={() => void runAsk()}
                />
              </View>
              {asking ? (
                <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
                  {aw.thinking}
                </Text>
              ) : askProblem ? (
                <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
                  {askProblem}
                </Text>
              ) : null}
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      <Sheet
        visible={picking && devices.length > 1}
        onClose={() => setPicking(false)}
        title={w.whoAnswers}
        label={aw.pick}
      >
        <SheetScrollView>
          {devices.map((device) => {
            const agent = reads.get(device)?.agent ?? '';
            const look = reads.get(device)?.look ?? null;
            const known = boxes.find((b) => b.device === device);
            const label = w.agentOn(agent, nameOf(device));
            return (
              <Touchable
                key={device}
                onPress={() => {
                  setPicked(device);
                  setPicking(false);
                }}
                feedback="wash"
                accessibilityRole="button"
                accessibilityState={{ selected: device === askAt }}
                accessibilityLabel={label}
                style={{
                  minHeight: 44,
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 12,
                  paddingVertical: 10,
                  paddingHorizontal: 22,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Mark
                  name={nameOf(device)}
                  accent={known?.accent ?? null}
                  size={38}
                  soft
                  agent={look ? { name: agent, look } : null}
                />
                <Text size={15.5} weight={600} numberOfLines={1} style={{ flex: 1, minWidth: 0 }}>
                  {label}
                </Text>
                {device === askAt ? <Check size={20} color={theme.colors.ink} strokeWidth={2.25} /> : null}
              </Touchable>
            );
          })}
          <View style={{ height: 1, backgroundColor: theme.colors.line }} />
        </SheetScrollView>
      </Sheet>
    </Screen>
  );
}

/** Another Whombat's reader, inside its own reads. */
function OtherReader({
  device,
  q,
  report,
  others,
}: {
  device: string;
  q: string;
  report: (device: string, value: BoxSearch | null) => void;
  others: readonly { device: string; burrowSlug: string; name: string }[];
}) {
  const box = others.find((b) => b.device === device);
  if (!box) return null;
  return (
    <ForeignScope device={device} slug={box.burrowSlug} name={box.name}>
      <BoxSearchReader device={device} q={q} report={report} />
    </ForeignScope>
  );
}

/** A group of results: its heading over one card of rows. */
function ResultGroup({
  title,
  group,
  children,
}: {
  title: string;
  group: string;
  children: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8, marginTop: 8 }} testID={`all-search-${group}`}>
      <Text size={15} weight={600} accessibilityRole="header">
        {title}
      </Text>
      <View
        style={{
          borderRadius: 14,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        {children}
      </View>
    </View>
  );
}

/** The Whombat a result is on: its dot in its colour and its name, under the result's line. */
function WhombatTag({ name, color }: { name: string; color: string }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 2 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: color }}
      />
      <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
        {name}
      </Text>
    </View>
  );
}

/** The assistant's answer: its face, “Dusty on Work”, how it answered, its words with their receipts, its buttons. */
function AnswerCard({
  answer,
  agent,
  look,
  whombat,
  onAction,
}: {
  answer: SearchAnswer;
  agent: string;
  look: AgentLook | null;
  whombat: string;
  onAction: (action: AnswerAction) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const aw = allWhombatsWords(rawLocale).search;
  const name = interpolate(aw.answerOn, { agent, whombat });
  const meta =
    answer.status === 'pending'
      ? aw.thinking
      : answer.status === 'failed'
        ? aw.noAnswer
        : formatAnswerMeta(answer.citations.length, answer.durationMs, rawLocale);
  return (
    <View
      testID="all-search-answer"
      style={{
        flexDirection: 'row',
        gap: 12,
        padding: 16,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <WhombatAvatar size={40} crop="head" look={look} label={agent} />
      <View style={{ flex: 1, minWidth: 0, gap: 6 }}>
        <View style={{ gap: 2 }}>
          <Text size={15} weight={600}>
            {name}
          </Text>
          <Text size={12.5} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {meta}
          </Text>
        </View>
        {answer.status === 'ready' ? (
          <Text size={15} lh={1.45}>
            {segmentCitations(answer.text).map((segment, i) =>
              segment.kind === 'text' ? (
                segment.text
              ) : (
                <Text
                  // biome-ignore lint/suspicious/noArrayIndexKey: segments are a stable split of the answer's text
                  key={i}
                  size={12}
                  weight={600}
                  color={theme.colors.brand}
                  accessibilityLabel={interpolate(aw.receipt, { n: segment.n })}
                >
                  {` [${segment.n}]`}
                </Text>
              ),
            )}
          </Text>
        ) : null}
        {answer.status === 'ready' && answer.actions.length ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {answer.actions.map((action) => (
              <SmallButton key={action.label} label={action.label} onPress={() => onAction(action)} />
            ))}
          </View>
        ) : null}
      </View>
    </View>
  );
}
