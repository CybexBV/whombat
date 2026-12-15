/**
 * One project on the phone (docs/decisions/projects.md): the web's sections stacked. Its name with its star and Settings
 * (read-only here); the assistant's line; today's numbers to swipe, each opening its list;
 * Needs you (the Inbox's items for the project, and what its threads ask); At work, each card with its one button —
 * Pause or Carry on for the assistant's own work, Take back for a thread handed over, Hand to the assistant for the
 * person's own, Open in Chat for a job started there; Ideas with Talk about it and Go; Done today; the settle line; and
 * at the bottom the way into the project chat, whose `/` opens Start something. Read again every 20 seconds.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { ownCardsShown, problemText, projectCard } from '@whombat/client';
import {
  useAnswerThread,
  useCodeProject,
  useCodeProjectChat,
  useDecideApproval,
  useHandThread,
  usePlanWrite,
  useRefreshCodeProjects,
} from '@whombat/client/react';
import {
  api,
  CODE_OWN_CARDS_MAX,
  type CodeChatWork,
  type CodeProjectIdea,
  type CodeProjectResponse,
  type CodeThreadCard,
  type NeedsYouItem,
  type ProjectWork,
  type UsePromptResponse,
} from '@whombat/core';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { useBurrowBase } from '../../data/BurrowProvider';
import {
  askView,
  type CodeAskView,
  type CodeStart,
  type CodeUnderRow,
  type CodeWorkCardView,
  type CodeWorkTone,
  chatWorkCard,
  codeTiles,
  doneWhen,
  dustyOrigin,
  startFill,
  threadCard,
  threadsUnder,
  tilesNote,
  underRow,
} from '../../data/codeProjects';
import { useAgentWords, useTheAgentHere } from '../../data/useAgent';
import { useI18n, useMobileT } from '../../i18n';
import { backWordUnder } from '../../navigation/backWord';
import { useAppNavigation, useOpenUrl } from '../../navigation/hooks';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import { BackBar, Screen } from '../../ui/headers';
import { Check, ExternalLink } from '../../ui/icons';
import { PlacesButton } from '../../ui/places';
import { ErrorState, SkeletonRows, ThemedRefreshControl } from '../../ui/primitives';
import { ProjectWay, useClock, useProjectPress } from '../../ui/projectCard';
import { useBottomRoom } from '../../ui/screenBottom';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';
import { NeedsYouSheet } from '../NeedsYouSheet';
import {
  Badge,
  Card,
  PAGE_SIDE,
  SectionHead,
  SettleLine,
  SmallButton,
  StarButton,
  T3Notice,
  TodayTiles,
  WorkMark,
} from './parts';
import { StartSomethingSheet } from './StartSomethingSheet';

type Props = NativeStackScreenProps<RootStackParamList, 'CodeProject'>;

export function CodeProjectScreen({ navigation, route }: Props) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const bottomRoom = useBottomRoom();
  const { codeProjectId, title: titleParam, back: backParam, thread } = route.params;
  const query = useCodeProject(slug, codeProjectId);
  const page = query.data;
  const name = page?.project.name ?? titleParam ?? t('codeProjects.title');
  const back = backParam ?? backWordUnder(navigation.getState(), route.key, rawLocale);
  const goBack = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('Tabs', { screen: 'Projects' });

  // A link to a thread of the project chat (an Inbox question asked there) opens that thread over the page, once.
  const openedThread = useRef<string | null>(null);
  useEffect(() => {
    if (!thread || openedThread.current === thread) return;
    openedThread.current = thread;
    navigation.navigate('Thread', { messageId: thread, back: name });
  }, [thread, navigation, name]);

  const notFound = !!query.error && (query.error as { status?: number }).status === 404;
  return (
    <Screen>
      <BackBar label={back} onPress={goBack} right={<PlacesButton current="projects" here={name} />} />
      {!page ? (
        <View style={{ paddingHorizontal: PAGE_SIDE, paddingTop: titleParam && !query.error ? 2 : 8 }}>
          {!query.error && titleParam ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingBottom: 12 }}>
              <Text
                size={30}
                weight={700}
                tracking={-0.02}
                numberOfLines={1}
                accessibilityRole="header"
                style={{ flex: 1 }}
              >
                {titleParam}
              </Text>
            </View>
          ) : null}
          {notFound ? (
            <ErrorState text={t('codeProjects.page.gone')} />
          ) : query.error ? (
            <ErrorState text={t('codeProjects.page.failed')} onRetry={() => void query.refetch()} />
          ) : (
            <SkeletonRows count={5} lines={2} label={t('codeProjects.page.loading')} />
          )}
        </View>
      ) : (
        <ProjectPage
          page={page}
          assistant={words.Name}
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
          bottomRoom={bottomRoom}
        />
      )}
    </Screen>
  );
}

function ProjectPage({
  page,
  assistant,
  refreshing,
  onRefresh,
  bottomRoom,
}: {
  page: CodeProjectResponse;
  assistant: string;
  refreshing: boolean;
  onRefresh: () => void;
  bottomRoom: number;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const navigation = useAppNavigation();
  const openUrl = useOpenUrl();
  const project = page.project;
  const id = project.id;
  const name = project.name;
  const refresh = useRefreshCodeProjects();
  const chat = useCodeProjectChat(slug, id);
  const [startOpen, setStartOpen] = useState(false);
  const [opening, setOpening] = useState(0);
  const [conversationId, setConversationId] = useState<string | null>(page.chat.conversationId);
  useEffect(() => {
    if (page.chat.conversationId) setConversationId(page.chat.conversationId);
  }, [page.chat.conversationId]);
  const [item, setItem] = useState<NeedsYouItem | null>(null);

  const openChat = (fill?: string) =>
    navigation.navigate('CodeProjectChat', {
      codeProjectId: id,
      title: name,
      back: name,
      ...(fill ? { fill } : {}),
    });
  // Start something runs in the project chat: it is made first when this project has none yet.
  const openStart = () => {
    const open = () => {
      setOpening((n) => n + 1);
      setStartOpen(true);
    };
    if (conversationId) return open();
    chat.mutate(undefined, {
      onSuccess: (r) => {
        setConversationId(r.conversationId);
        open();
      },
      onError: (error) =>
        showFailure(problemText(error, t('codeProjects.chat.failed'), rawLocale), rawLocale),
    });
  };
  const started = (start: CodeStart) => {
    setStartOpen(false);
    openChat(startFill(start, rawLocale));
  };
  const used = (_used: UsePromptResponse) => {
    setStartOpen(false);
    refresh();
    openChat();
  };

  const tiles = useMemo(() => codeTiles(page.today, rawLocale), [page.today, rawLocale]);
  const note = tilesNote(page.today, assistant, rawLocale);
  const asks = page.needsYou.asks.map((a) => askView(a, assistant, rawLocale));
  const needsCount = page.needsYou.inbox.length + asks.length;
  const own = ownCardsShown(page.work.own, page.work.ownMore, CODE_OWN_CARDS_MAX, page.work.handed);
  const atWork =
    page.work.dusty.length + page.work.handed.length + own.cards.length + own.folded + page.work.chat.length;
  // Other agents' threads hang under the card they were started from, unless they show as cards of their own.
  const onTop = new Set([...page.work.handed, ...own.cards].map((c) => c.threadId));
  const under = (card: CodeThreadCard) =>
    threadsUnder(card.threadId, page.work.own, onTop).map((c) => underRow(c, rawLocale));
  const dot: CodeWorkTone = needsCount > 0 ? 'warn' : atWork > 0 ? 'live' : 'calm';

  return (
    <>
      <ScrollView
        showsVerticalScrollIndicator={false}
        contentContainerStyle={{ paddingHorizontal: PAGE_SIDE, paddingBottom: 28 }}
        refreshControl={<ThemedRefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingTop: 2 }}>
          <View style={{ flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 2 }}>
            <Text
              size={30}
              weight={700}
              tracking={-0.02}
              numberOfLines={1}
              accessibilityRole="header"
              style={{ flexShrink: 1 }}
            >
              {name}
            </Text>
            {project.favorite !== undefined ? (
              <StarButton codeProjectId={id} name={name} favorite={project.favorite} />
            ) : null}
          </View>
          <SmallButton
            label={t('codeProjects.page.settings')}
            onPress={() =>
              navigation.navigate('CodeProjectSettings', { codeProjectId: id, title: name, back: name })
            }
          />
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingTop: 10 }}>
          <View style={{ paddingTop: 3 }}>
            <WorkMark tone={dot} />
          </View>
          <Text size={15} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {page.line ?? t('codeProjects.page.calm')}
          </Text>
        </View>
        <T3Notice t3={page.t3} />

        <SectionHead title={t('codeProjects.section.today')} />
        <TodayTiles
          tiles={tiles}
          onOpen={(tile) =>
            navigation.navigate('CodeProjectTile', {
              tile: tile.tile,
              codeProjectId: id,
              title: tile.label,
              back: name,
            })
          }
        />
        {note ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut} style={{ paddingTop: 8 }}>
            {note}
          </Text>
        ) : null}

        {needsCount > 0 ? (
          <>
            <SectionHead title={t('codeProjects.section.needsYou')} count={needsCount} />
            {page.needsYou.inbox.map((it) => (
              <InboxRow key={it.id} item={it} onPress={() => setItem(it)} />
            ))}
            {asks.map((ask) => (
              <AskCard
                key={ask.id}
                ask={ask}
                codeProjectId={id}
                onTalk={(thread) => openChat(t('codeProjects.ask.talkFill', { thread }))}
                threadTitle={page.needsYou.asks.find((a) => a.id === ask.id)?.threadTitle ?? ''}
              />
            ))}
          </>
        ) : null}

        {atWork > 0 ? (
          <>
            <SectionHead title={t('codeProjects.section.atWork')} count={atWork} />
            {page.work.dusty.map((work) => (
              <DustyWorkCard key={work.id} work={work} assistant={assistant} />
            ))}
            {[...page.work.handed, ...own.cards].map((card) => (
              <ThreadWorkCard
                key={card.threadId}
                card={card}
                under={under(card)}
                beta={project.beta}
                codeProjectId={id}
              />
            ))}
            {own.folded > 0 ? (
              <Text size={13} color={theme.colors.mut} style={{ paddingBottom: 10, paddingLeft: 4 }}>
                {t('codeProjects.work.ownMore', { count: own.folded })}
              </Text>
            ) : null}
            {page.work.chat.map((work) => (
              <ChatWorkCard
                key={`${work.conversationId}:${work.rootId ?? ''}:${work.title}`}
                work={work}
                beta={project.beta}
                codeProjectId={id}
                back={name}
              />
            ))}
          </>
        ) : null}

        {page.ideas.length ? (
          <>
            <SectionHead title={t('codeProjects.section.ideas')} count={page.ideas.length} />
            {page.ideas.map((idea) => (
              <IdeaRow
                key={idea.projectId}
                idea={idea}
                assistant={assistant}
                onTalk={() =>
                  idea.rootId
                    ? navigation.navigate('Thread', { messageId: idea.rootId, back: name })
                    : openChat()
                }
              />
            ))}
          </>
        ) : null}

        {page.done.length ? (
          <>
            <SectionHead title={t('codeProjects.section.done')} />
            {page.done.map((d) => (
              <DoneRow
                key={`${d.kind}:${d.at}:${d.title}`}
                title={d.title}
                when={doneWhen(d, page.today.timeZone, rawLocale)}
                onPress={d.url ? () => d.url && openUrl(d.url) : null}
              />
            ))}
          </>
        ) : null}

        <SettleLine settle={page.settle} assistant={assistant} />
      </ScrollView>
      <TalkBar assistant={assistant} bottomRoom={bottomRoom} onTalk={() => openChat()} onStart={openStart} />
      <NeedsYouSheet
        item={item}
        onClose={() => {
          setItem(null);
          // A decided item leaves at once, not at the next read.
          refresh();
        }}
      />
      {conversationId ? (
        <StartSomethingSheet
          visible={startOpen}
          opening={opening}
          project={project}
          conversationId={conversationId}
          assistant={assistant}
          onClose={() => setStartOpen(false)}
          onStart={started}
          onUsed={used}
        />
      ) : null}
    </>
  );
}

/** One of the Inbox's items about this project: tapped, it opens with all its answers, as in the Inbox. */
function InboxRow({ item, onPress }: { item: NeedsYouItem; onPress: () => void }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const tone: CodeWorkTone = item.severity === 'bad' ? 'bad' : item.severity === 'warn' ? 'warn' : 'calm';
  return (
    <Touchable
      testID={`code-inbox-${item.id}`}
      onPress={onPress}
      feedback="wash"
      ringRadius={18}
      accessibilityRole="button"
      accessibilityLabel={[item.title, item.body].filter(Boolean).join('. ')}
      accessibilityHint={t('codeProjects.inbox.hint')}
      style={{
        marginBottom: 10,
        minHeight: 44,
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 10,
        paddingVertical: 13,
        paddingHorizontal: 14,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      <View style={{ paddingTop: 3 }}>
        <WorkMark tone={tone} />
      </View>
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={15} weight={600}>
          {item.title}
        </Text>
        {item.body ? (
          <Text size={13.5} lh={1.4} color={theme.colors.ink2} numberOfLines={3}>
            {item.body}
          </Text>
        ) : null}
      </View>
    </Touchable>
  );
}

/**
 * What a thread asks: a handed thread's question is answered here (one of its options, or the person's own words); a
 * plan or a permission is approved in T3 Code; the person's own thread is answered there or handed over.
 */
function AskCard({
  ask,
  codeProjectId,
  threadTitle,
  onTalk,
}: {
  ask: CodeAskView;
  codeProjectId: string;
  threadTitle: string;
  onTalk: (thread: string) => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const openUrl = useOpenUrl();
  const agent = useAgentWords();
  const answer = useAnswerThread(slug, codeProjectId);
  const hand = useHandThread(slug, codeProjectId);
  const [words, setWords] = useState('');
  const [gone, setGone] = useState(false);
  const failed = (error: unknown) => {
    if ((error as { status?: number }).status === 409) {
      setGone(true);
      return;
    }
    showFailure(problemText(error, t('codeProjects.ask.failed'), rawLocale), rawLocale);
  };
  const busyOption = answer.isPending ? (answer.variables?.option ?? null) : null;
  const field = textMetrics({ size: 15 });
  return (
    <Card testID={`code-ask-${ask.threadId}`} waiting={!ask.hand}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ paddingTop: 3 }}>
          <WorkMark tone="warn" />
        </View>
        <View style={{ flex: 1, gap: 4 }}>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {ask.from}
          </Text>
          <Text size={15} weight={600} lh={1.4}>
            {ask.text}
          </Text>
          {ask.note ? (
            <Text size={13.5} lh={1.4} color={theme.colors.ink2}>
              {ask.note}
            </Text>
          ) : null}
          {gone ? (
            <Text size={13} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
              {t('codeProjects.ask.gone')}
            </Text>
          ) : null}
        </View>
      </View>
      {ask.words ? (
        <View style={{ gap: 8 }}>
          <TextInput
            value={words}
            onChangeText={setWords}
            placeholder={t('codeProjects.ask.replyPlaceholder')}
            accessibilityLabel={t('codeProjects.ask.reply')}
            placeholderTextColor={theme.colors.placeholder}
            selectionColor={theme.colors.brand}
            multiline
            style={{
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
            }}
          />
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end' }}>
            <SmallButton
              label={t('codeProjects.ask.send')}
              primary
              disabled={!words.trim() || gone}
              busy={answer.isPending && !busyOption}
              onPress={() =>
                answer.mutate({ threadId: ask.threadId, words: words.trim() }, { onError: failed })
              }
            />
          </View>
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, paddingLeft: 24, paddingTop: 2 }}>
        {ask.options.map((option, i) => (
          <SmallButton
            key={option}
            label={option}
            primary={i === 0}
            disabled={gone || (answer.isPending && busyOption !== option)}
            busy={busyOption === option}
            onPress={() => answer.mutate({ threadId: ask.threadId, option }, { onError: failed })}
          />
        ))}
        {ask.openLabel && ask.url ? (
          <SmallButton
            label={ask.openLabel}
            primary={!ask.options.length}
            icon={ExternalLink}
            onPress={() => ask.url && openUrl(ask.url)}
          />
        ) : null}
        {ask.hand ? (
          <SmallButton
            label={ask.hand}
            busy={hand.isPending}
            onPress={() =>
              hand.mutate(
                { threadId: ask.threadId, handed: true },
                {
                  onError: (error) =>
                    showFailure(
                      problemText(
                        error,
                        t('codeProjects.work.handFailed', { assistant: agent.Name }),
                        rawLocale,
                      ),
                      rawLocale,
                    ),
                },
              )
            }
          />
        ) : null}
        {ask.talk ? <SmallButton label={ask.talk} onPress={() => onTalk(threadTitle)} /> : null}
      </View>
    </Card>
  );
}

/** The assistant's own work: the project card's words and way, its origin and Pause or Carry on; tapped, its plan. */
function DustyWorkCard({ work, assistant }: { work: ProjectWork; assistant: string }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { slug } = useBurrowBase();
  const navigation = useAppNavigation();
  const now = useClock(work.live);
  const view = projectCard(work, now, rawLocale, assistant);
  const { press, pressing } = useProjectPress(slug, work.conversationId);
  const control = view.control;
  return (
    <Card testID={`code-work-${work.id}`}>
      <Touchable
        onPress={() => view.planId && navigation.navigate('Plan', { planId: view.planId, back: work.title })}
        disabled={!view.planId}
        feedback="wash"
        ringRadius={12}
        accessibilityRole={view.planId ? 'button' : undefined}
        accessibilityLabel={view.spoken}
        style={{ flexDirection: 'row', gap: 10, minHeight: 44 }}
      >
        <View style={{ paddingTop: 3 }}>
          <WorkMark tone={view.tone} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={16} weight={700} numberOfLines={2}>
            {view.title}
          </Text>
          <Text size={14} lh={1.4} color={theme.colors.ink2} numberOfLines={2}>
            {view.headline}
          </Text>
        </View>
      </Touchable>
      {view.way ? <WayRow way={view.way} /> : null}
      <OriginRow origin={dustyOrigin(assistant, rawLocale)} dusty>
        {control ? (
          <SmallButton
            label={control.label}
            busy={pressing === work.id}
            onPress={() => press(work, control.action)}
          />
        ) : null}
      </OriginRow>
    </Card>
  );
}

/**
 * A thread that isn't one of the assistant's projects: handed over (Take back) or the person's own (Hand to the
 * assistant), with the lighter way row; tapped, it opens in T3 Code.
 */
function ThreadWorkCard({
  card,
  under,
  beta,
  codeProjectId,
}: {
  card: CodeThreadCard;
  under: CodeUnderRow[];
  beta: boolean;
  codeProjectId: string;
}) {
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const words = useAgentWords();
  const view = threadCard(card, beta, words.Name, rawLocale);
  const hand = useHandThread(slug, codeProjectId);
  const failedKey =
    view.action.kind === 'takeBack' ? 'codeProjects.work.takeBackFailed' : 'codeProjects.work.handFailed';
  return (
    <WorkCard
      view={view}
      under={under}
      busy={hand.isPending}
      onAction={() =>
        hand.mutate(
          { threadId: card.threadId, handed: view.action.kind === 'hand' },
          {
            onError: (error) =>
              showFailure(problemText(error, t(failedKey, { assistant: words.Name }), rawLocale), rawLocale),
          },
        )
      }
    />
  );
}

/** A job started in Chat: it stays there, and Open in Chat goes to its thread. */
function ChatWorkCard({
  work,
  beta,
  codeProjectId,
  back,
}: {
  work: CodeChatWork;
  beta: boolean;
  codeProjectId: string;
  back: string;
}) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const words = useAgentWords();
  const view = chatWorkCard(work, beta, words.Name, rawLocale);
  const open = () => {
    if (work.rootId) navigation.navigate('Thread', { messageId: work.rootId, back });
    // Without its thread, a job of the project's own chat opens that chat, never Chat.
    else if (work.inProject) navigation.navigate('CodeProjectChat', { codeProjectId, title: back, back });
    else navigation.navigate('Chat', { conversationId: work.conversationId, title: work.title, back });
  };
  return <WorkCard view={view} busy={false} onAction={open} />;
}

function WorkCard({
  view,
  under = [],
  busy,
  onAction,
}: {
  view: CodeWorkCardView;
  under?: CodeUnderRow[];
  busy: boolean;
  onAction: () => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const openUrl = useOpenUrl();
  const url = view.url;
  const primary = view.action.kind === 'hand';
  return (
    <Card testID={`code-work-${view.key}`}>
      <Touchable
        onPress={() => url && openUrl(url)}
        disabled={!url}
        feedback="wash"
        ringRadius={12}
        accessibilityRole={url ? 'link' : undefined}
        accessibilityLabel={view.spoken}
        accessibilityHint={url ? t('codeProjects.work.openT3') : undefined}
        style={{ flexDirection: 'row', gap: 10, minHeight: 44 }}
      >
        <View style={{ paddingTop: 3 }}>
          <WorkMark tone={view.tone} />
        </View>
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={16} weight={700} numberOfLines={2}>
            {view.title}
          </Text>
          <Text size={14} lh={1.4} color={theme.colors.ink2} numberOfLines={2}>
            {view.line}
          </Text>
        </View>
      </Touchable>
      <WayRow way={view.way} />
      <OriginRow origin={view.originWord} dusty={view.origin === 'dusty'}>
        <SmallButton
          label={view.action.label}
          primary={primary}
          busy={busy}
          icon={view.action.kind === 'openChat' ? ExternalLink : undefined}
          onPress={onAction}
        />
      </OriginRow>
      {under.length ? (
        <View
          style={{
            marginTop: 12,
            marginLeft: 24,
            paddingTop: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Text size={10.5} weight={500} mono uppercase tracking={0.05} color={theme.colors.mut}>
            {t('codeProjects.work.under', { count: under.length })}
          </Text>
          {under.map((row) => (
            <UnderLine key={row.key} row={row} />
          ))}
        </View>
      ) : null}
    </Card>
  );
}

/** Another agent's thread under a card, as one small line that opens it in T3 Code. */
function UnderLine({ row }: { row: CodeUnderRow }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const openUrl = useOpenUrl();
  const url = row.url;
  return (
    <Touchable
      onPress={() => url && openUrl(url)}
      disabled={!url}
      feedback="wash"
      ringRadius={8}
      accessibilityRole={url ? 'link' : undefined}
      accessibilityLabel={row.spoken}
      accessibilityHint={url ? t('codeProjects.work.openT3') : undefined}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}
    >
      <WorkMark tone={row.tone} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={13} numberOfLines={1}>
          {row.title}
        </Text>
        <Text size={12} color={theme.colors.mut} numberOfLines={1}>
          {row.meta}
        </Text>
      </View>
      {url ? <ExternalLink size={14} color={theme.colors.mut} /> : null}
    </Touchable>
  );
}

/** A card's way row, in line with its title after the mark. */
function WayRow({ way }: { way: CodeWorkCardView['way'] }) {
  return (
    <View style={{ paddingLeft: 24 }}>
      <ProjectWay way={way} />
    </View>
  );
}

/** Where a piece of work came from, as a small label, and its one button at the end. */
function OriginRow({
  origin,
  dusty = false,
  children,
}: {
  origin: string;
  dusty?: boolean;
  children?: ReactNode;
}) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        justifyContent: 'space-between',
        paddingLeft: 24,
        paddingTop: 2,
      }}
    >
      <Badge text={origin} filled={dusty} />
      {children}
    </View>
  );
}

/** An idea: its title, whether its plan is ready, Talk about it, and Go once the plan is drafted. */
function IdeaRow({
  idea,
  assistant,
  onTalk,
}: {
  idea: CodeProjectIdea;
  assistant: string;
  onTalk: () => void;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const { slug } = useBurrowBase();
  const refresh = useRefreshCodeProjects();
  const decide = useDecideApproval(slug);
  const start = usePlanWrite(api.plans.startStep);
  const busy = decide.isPending || start.isPending;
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
  const canGo = idea.drafted && (!!idea.approvalNumber || (!!idea.planId && !!idea.stepId));
  return (
    <View
      testID={`code-idea-${idea.projectId}`}
      style={{
        marginBottom: 8,
        paddingVertical: 12,
        paddingHorizontal: 16,
        borderRadius: 14,
        borderWidth: 1,
        borderStyle: 'dashed',
        borderColor: theme.colors.line2,
        gap: 8,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 12 }}>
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
        <View style={{ flex: 1, gap: 1 }}>
          <Text size={14.5} weight={600}>
            {idea.title}
          </Text>
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {idea.drafted ? t('codeProjects.idea.drafted') : t('codeProjects.idea.talking', { assistant })}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', gap: 8, justifyContent: 'flex-end' }}>
        <SmallButton label={t('codeProjects.idea.talk')} onPress={onTalk} />
        {canGo ? <SmallButton label={t('codeProjects.idea.go')} primary busy={busy} onPress={go} /> : null}
      </View>
    </View>
  );
}

/** One thing done today: a tick, its title, and when (“Landed 14:02”); tapped, where it is. */
function DoneRow({ title, when, onPress }: { title: string; when: string; onPress: (() => void) | null }) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress ?? undefined}
      disabled={!onPress}
      feedback="wash"
      ringRadius={10}
      accessibilityRole={onPress ? 'link' : undefined}
      accessibilityLabel={`${title}, ${when}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        minHeight: 44,
        paddingVertical: 6,
        borderBottomWidth: 1,
        borderBottomColor: theme.colors.line,
      }}
    >
      <Check size={15} color={theme.colors.okText} strokeWidth={2.2} />
      <Text size={14} color={theme.colors.ink2} numberOfLines={2} style={{ flex: 1 }}>
        {title}
      </Text>
      <Text size={12.5} color={theme.colors.mut}>
        {when}
      </Text>
    </Touchable>
  );
}

/** At the bottom: Talk to the assistant opens the project chat; `/` opens Start something. */
function TalkBar({
  assistant,
  bottomRoom,
  onTalk,
  onStart,
}: {
  assistant: string;
  bottomRoom: number;
  onTalk: () => void;
  onStart: () => void;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const agent = useTheAgentHere();
  const label = t('codeProjects.page.talk', { assistant });
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        marginHorizontal: 12,
        marginTop: 6,
        marginBottom: 10 + bottomRoom,
        paddingLeft: 8,
        paddingRight: 4,
        borderRadius: 24,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
      }}
    >
      <Touchable
        testID="code-talk"
        onPress={onTalk}
        feedback="wash"
        ringRadius={20}
        accessibilityRole="button"
        accessibilityLabel={label}
        style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 48 }}
      >
        {agent ? <WhombatAvatar size={26} label={agent.name} /> : <WhombatAvatar size={26} silhouette />}
        <Text size={15} color={theme.colors.mut} numberOfLines={1} style={{ flex: 1 }}>
          {label}
        </Text>
      </Touchable>
      <Touchable
        testID="code-start"
        onPress={onStart}
        feedback="wash"
        ringRadius={22}
        accessibilityRole="button"
        accessibilityLabel={t('codeProjects.page.start')}
        style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <View
          style={{
            width: 34,
            height: 34,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Text size={16} weight={500} mono>
            /
          </Text>
        </View>
      </Touchable>
    </View>
  );
}
