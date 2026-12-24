/**
 * Security on the phone (Whombat security-watch.md; the web's `/security`): the known security problems in what the
 * person runs, in the box's own words and grouped by what they ask (Update now, For later, and folded closed what
 * doesn't affect them and what they ignored), each with Update where Whombat can, Ask the assistant, Ignore or Bring it
 * back (Undo in the toast)
 * and the conversation it was told in; then where Whombat looked and what it can't compare. The same reads and words as
 * the web (`useSecurityProblems`, `securityText`).
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  SECURITY_PLACE_LEVEL,
  type SecurityGroupView,
  securityAskSubject,
  securityGroups,
  securityText,
  severityTone,
} from '@whombat/client';
import {
  useSecurityIgnore,
  useSecurityProblems,
  useSecurityUpdate,
  useStartChat,
} from '@whombat/client/react';
import { chatThreadHref, type SecurityFinding, type SecurityPlace } from '@whombat/core';
import { type ReactNode, useMemo, useState } from 'react';
import { Linking, ScrollView, View } from 'react-native';
import { useBurrowBase, useNowLabel } from '../data/BurrowProvider';
import { startedChatRoute, threadRoute } from '../data/chatRoom';
import { quietNote } from '../data/quiet';
import { showToast } from '../data/toast';
import { useAgentWords } from '../data/useAgent';
import { useI18n } from '../i18n';
import { backWordUnder } from '../navigation/backWord';
import { openHref } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ToneBadge } from '../ui/assistant';
import { BackBar, Screen } from '../ui/headers';
import { ChevronDown, ExternalLink, ShieldAlert } from '../ui/icons';
import { Button, ErrorState, QuietText, Section, SkeletonRows, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { StatusMark } from '../ui/statusMark';
import { Touchable } from '../ui/Touchable';
import { showFailure, showNotThrough } from './feedback';

type Props = NativeStackScreenProps<RootStackParamList, 'Security'>;
type Words = ReturnType<typeof securityText>;

export function SecurityScreen({ navigation, route }: Props) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  const { slug, timeZone } = useBurrowBase();
  const { rawLocale } = useI18n();
  const T = useMemo(() => securityText(rawLocale), [rawLocale]);
  const agent = useAgentWords();
  const { supported, data, isPending, isError, refetch } = useSecurityProblems(slug);
  const readAt = data?.readAt ?? null;
  const checked = useNowLabel((now) => (readAt ? T.checked(readAt, now, timeZone) : null));
  const ignore = useSecurityIgnore(slug, T, (message, o) => {
    if (!message) return;
    quietNote(
      (text, options) => showToast(text, { ...options, locale: rawLocale }),
      (text) => showFailure(text, rawLocale),
    )(message, o);
  });
  const update = useSecurityUpdate(slug, T, (text, o) =>
    o.failed ? showFailure(text, rawLocale) : showToast(text, { locale: rawLocale }),
  );
  const start = useStartChat(slug);
  const [refreshing, setRefreshing] = useState(false);

  const back = () => (navigation.canGoBack() ? navigation.goBack() : navigation.navigate('ServersPlace'));
  const ask = (f: SecurityFinding) => {
    start
      .mutateAsync({ text: f.ask, subject: securityAskSubject(f) })
      .then((result) => {
        if (result.status !== 'ok') return showNotThrough(result, T.askFailed, rawLocale);
        const to = startedChatRoute(result.data, T.title);
        if (to.name === 'Thread') navigation.navigate('Thread', to.params);
        else navigation.navigate('Chat', to.params);
      })
      .catch(() => showFailure(T.askFailed, rawLocale));
  };
  const openThread = (rootId: string) => {
    const to = threadRoute(chatThreadHref('chat', rootId), T.title);
    if (to) navigation.navigate('Thread', to.params);
  };

  return (
    <Screen>
      <BackBar
        label={route.params?.back ?? backWordUnder(navigation.getState(), route.key, rawLocale)}
        onPress={back}
      />
      <ScrollView
        contentContainerStyle={{ paddingBottom: bottomRoom + 16 }}
        refreshControl={
          <ThemedRefreshControl
            refreshing={refreshing}
            onRefresh={() => {
              setRefreshing(true);
              void refetch().finally(() => setRefreshing(false));
            }}
          />
        }
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16, paddingTop: 6 }}>
          <View
            style={{
              width: 44,
              height: 44,
              borderRadius: 12,
              backgroundColor: theme.colors.sf2,
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            <ShieldAlert size={24} color={theme.colors.ink2} strokeWidth={1.75} />
          </View>
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={22} weight={700} tracking={-0.01} accessibilityRole="header">
              {T.title}
            </Text>
            {data && readAt ? (
              <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ marginTop: 2 }}>
                {data.summary}
              </Text>
            ) : null}
            {checked ? (
              <Text size={12.5} lh={1.4} color={theme.colors.mut} style={{ marginTop: 1 }}>
                {checked}
              </Text>
            ) : null}
          </View>
        </View>
        {!supported ? (
          <QuietText style={{ paddingHorizontal: 16 }}>{T.older}</QuietText>
        ) : isError && !data ? (
          <ErrorState text={T.failed} onRetry={() => void refetch()} />
        ) : isPending || !data ? (
          <SkeletonRows count={4} label={T.loading} />
        ) : (
          <>
            {data.problem ? (
              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 9,
                  paddingHorizontal: 16,
                  paddingBottom: 14,
                }}
              >
                <StatusMark level="needsLook" />
                <Text size={14} lh={1.45} color={theme.colors.warnText} style={{ flexShrink: 1 }}>
                  {data.problem}
                </Text>
              </View>
            ) : null}
            {readAt === null && !data.problem ? (
              <Section>
                <View style={{ padding: 16 }}>
                  <Text size={15} lh={1.45} color={theme.colors.ink2}>
                    {T.first}
                  </Text>
                </View>
              </Section>
            ) : null}
            {securityGroups(data).map((g) => (
              <Group key={g.group} view={g} title={T.groups[g.group]}>
                {g.findings.map((f, i) => (
                  <Finding
                    key={f.id}
                    finding={f}
                    first={i === 0 && !g.folded}
                    T={T}
                    agentName={agent.Name}
                    askLabel={agent.ask}
                    busy={ignore.busy(f.id)}
                    updating={update.busy}
                    onUpdate={() => update.update([f.id])}
                    onIgnore={(value) => ignore.set(f, value)}
                    onAsk={() => ask(f)}
                    onThread={openThread}
                  />
                ))}
              </Group>
            ))}
            {data.places.length ? (
              <Section title={T.places}>
                {data.places.map((p, i) => (
                  <PlaceRow key={p.thing ?? p.name} place={p} first={i === 0} />
                ))}
                <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {data.note}
                  </Text>
                </View>
              </Section>
            ) : (
              <Text size={13} lh={1.45} color={theme.colors.mut} style={{ paddingHorizontal: 22 }}>
                {data.note}
              </Text>
            )}
          </>
        )}
      </ScrollView>
    </Screen>
  );
}

/** A group's card: open, or folded closed under its title and count (what asks nothing of the person). */
function Group({ view, title, children }: { view: SecurityGroupView; title: string; children: ReactNode }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  if (!view.folded) return <Section title={title}>{children}</Section>;
  const count = String(view.findings.length);
  return (
    <Section>
      <Touchable
        onPress={() => setOpen((was) => !was)}
        feedback="wash"
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${count}`}
        accessibilityState={{ expanded: open }}
        style={{
          minHeight: 48,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          paddingHorizontal: 16,
        }}
      >
        <Text size={15} weight={600}>
          {title}
        </Text>
        <Text size={13.5} color={theme.colors.mut} style={{ flex: 1 }}>
          {count}
        </Text>
        <View style={open ? { transform: [{ rotate: '180deg' }] } : undefined}>
          <ChevronDown size={18} color={theme.colors.mut} />
        </View>
      </Touchable>
      {open ? children : null}
    </Section>
  );
}

function Finding({
  finding: f,
  first,
  T,
  agentName,
  askLabel,
  busy,
  updating,
  onUpdate,
  onIgnore,
  onAsk,
  onThread,
}: {
  finding: SecurityFinding;
  first: boolean;
  T: Words;
  agentName: string;
  askLabel: string;
  busy: boolean;
  updating: boolean;
  onUpdate: () => void;
  onIgnore: (ignored: boolean) => void;
  onAsk: () => void;
  onThread: (rootId: string) => void;
}) {
  const theme = useTheme();
  const thread = f.thread;
  return (
    <View
      style={{
        padding: 16,
        gap: 4,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
        <Text size={15} weight={600} lh={1.35} style={{ flexShrink: 1 }}>
          {f.title}
        </Text>
        <ToneBadge text={f.severityWords} tone={severityTone(f.severity)} />
        {f.exploited ? <ToneBadge text={T.exploited} tone="bad" /> : null}
      </View>
      <Text size={14} lh={1.45} color={theme.colors.ink2}>
        {f.words}
      </Text>
      {f.fix ? (
        <Text size={14} weight={600} lh={1.45}>
          {f.fix}
        </Text>
      ) : null}
      {f.checking ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 }}>
          <StatusMark level="learning" />
          <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ flexShrink: 1 }}>
            {T.checking(agentName)}
          </Text>
        </View>
      ) : null}
      {f.update === 'doing' ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7, marginTop: 2 }}>
          <StatusMark level="learning" />
          <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ flexShrink: 1 }}>
            {T.updating(agentName)}
          </Text>
        </View>
      ) : null}
      {f.targets.length ? (
        <Facts label={T.where}>
          {f.targets.map((t) => {
            const href = t.href;
            return href ? (
              <LinkText
                key={`${t.thing}:${t.name}`}
                label={t.name}
                after={t.installed}
                onPress={() => openHref(href)}
              />
            ) : (
              <Text key={`${t.thing}:${t.name}`} size={13.5} lh={1.4} color={theme.colors.mut}>
                {t.installed ? `${t.name} ${t.installed}` : t.name}
              </Text>
            );
          })}
        </Facts>
      ) : null}
      {f.advisories.length ? (
        <Facts label={T.about}>
          {f.advisories.map((a) => (
            <LinkText
              key={a.id}
              label={a.id}
              external
              onPress={() => void Linking.openURL(a.url).catch(() => {})}
            />
          ))}
          {f.more > 0 ? (
            <Text size={13.5} color={theme.colors.mut}>
              {T.more(f.more)}
            </Text>
          ) : null}
        </Facts>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 6 }}>
        {f.update === 'ready' && f.group !== 'ignored' ? (
          <Button label={T.update} variant="primary" busy={updating} onPress={onUpdate} />
        ) : null}
        <Button label={askLabel} variant="secondary" onPress={onAsk} />
        {f.group === 'ignored' ? (
          <Button label={T.bringBack} variant="quiet" busy={busy} onPress={() => onIgnore(false)} />
        ) : (
          <Button label={T.ignore} variant="quiet" busy={busy} onPress={() => onIgnore(true)} />
        )}
      </View>
      {thread ? <LinkText label={T.openThread} onPress={() => onThread(thread.threadRootId)} /> : null}
    </View>
  );
}

/** Where it runs, or its advisories: a grey word, then the links on the same line. */
function Facts({ label, children }: { label: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14 }}>
      <Text size={13.5} color={theme.colors.mut}>
        {label}
      </Text>
      {children}
    </View>
  );
}

/** A link in the brand's colour, 44 tall to the finger; `external` leaves the app, `after` is said grey behind it. */
function LinkText({
  label,
  onPress,
  external,
  after,
}: {
  label: string;
  onPress: () => void;
  external?: boolean;
  after?: string | undefined;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="fade"
      accessibilityRole="link"
      accessibilityLabel={after ? `${label} ${after}` : label}
      style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 4 }}
    >
      <Text size={14} color={theme.colors.brand}>
        {label}
        {after ? (
          <Text size={13.5} color={theme.colors.mut}>
            {` ${after}`}
          </Text>
        ) : null}
      </Text>
      {external ? <ExternalLink size={13} color={theme.colors.brand} /> : null}
    </Touchable>
  );
}

function PlaceRow({ place: p, first }: { place: SecurityPlace; first: boolean }) {
  const theme = useTheme();
  const body = (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10 }}>
      <View style={{ width: 14, height: 21, alignItems: 'center', justifyContent: 'center' }}>
        <StatusMark level={SECURITY_PLACE_LEVEL[p.state]} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600} lh={1.4}>
          {p.name}
        </Text>
        <Text size={13.5} lh={1.4} color={theme.colors.mut}>
          {p.words}
        </Text>
      </View>
    </View>
  );
  const frame = {
    paddingVertical: 12,
    paddingHorizontal: 16,
    minHeight: 44,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
  };
  const href = p.href;
  if (!href) return <View style={frame}>{body}</View>;
  return (
    <Touchable
      onPress={() => openHref(href)}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={`${p.name}, ${p.words}`}
      style={frame}
    >
      {body}
    </Touchable>
  );
}
