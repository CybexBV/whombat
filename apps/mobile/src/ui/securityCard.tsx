/**
 * A known security problem in the chat on the phone (Whombat security-watch.md; the web's `SecurityCard`), from the same
 * view (`securityCardView`): how important it is, the headline and what it means, the version there beside the one with
 * the fix, the known problems as one bar by how bad they are, and the buttons: Update where Whombat can, *How do I
 * update it?* where it can't, and Ignore. It follows the update by itself and turns green once the fix runs.
 */
import {
  SECURITY_PATH,
  type SecurityBarPart,
  type SecurityCardRow,
  type SecurityTone,
  type SecurityTrack,
  securityCardView,
  securityCardWords,
  securityText,
} from '@whombat/client';
import { useSecurityIgnore, useSecurityUpdate, useSendMessage } from '@whombat/client/react';
import type { SecurityCard as SecurityCardData } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, Animated, Linking, View } from 'react-native';
import { useBurrowBase } from '../data/BurrowProvider';
import { quietNote } from '../data/quiet';
import { showToast } from '../data/toast';
import { useI18n } from '../i18n';
import { openHref } from '../navigation/hooks';
import { showFailure } from '../screens/feedback';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { CARD_TARGET } from './cardFrame';
import { tint } from './glanceColors';
import { Check, ExternalLink, Flame, MapPin, ShieldAlert, ShieldCheck, ShieldOff } from './icons';
import { Button } from './primitives';
import { Touchable } from './Touchable';
import { useReducedMotion } from './useReducedMotion';

type Words = ReturnType<typeof securityCardWords>;

function colorOf(theme: NativeTheme, tone: SecurityTone): string {
  switch (tone) {
    case 'bad':
      return theme.colors.bad;
    case 'warn':
      return theme.chart.chart2;
    case 'brand':
      return theme.colors.warn;
    case 'ok':
      return theme.colors.ok;
    default:
      return theme.colors.mut;
  }
}

/** The bar's parts: worst the strongest, each with its words in the legend. */
function severityColor(theme: NativeTheme, severity: SecurityBarPart['severity']): string {
  switch (severity) {
    case 'critical':
      return theme.colors.bad;
    case 'high':
      return theme.chart.chart2;
    case 'medium':
      return tint(theme.chart.chart2, 0.42);
    case 'low':
      return tint(theme.colors.mut, 0.5);
    default:
      return tint(theme.colors.mut, 0.25);
  }
}

/** A ring that goes out from the shield while attackers use it; still when the phone asks for less motion. */
function Shield({ color, live, children }: { color: string; live: boolean; children: ReactNode }) {
  const still = useReducedMotion();
  const value = useRef(new Animated.Value(0)).current;
  const moves = live && !still;
  useEffect(() => {
    if (!moves) return;
    const loop = Animated.loop(
      Animated.timing(value, {
        toValue: 1,
        duration: 2400,
        useNativeDriver: true,
      }),
    );
    loop.start();
    return () => loop.stop();
  }, [moves, value]);
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 42,
        height: 42,
        borderRadius: 21,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: tint(color, 0.18),
      }}
    >
      {moves ? (
        <Animated.View
          style={{
            position: 'absolute',
            width: 42,
            height: 42,
            borderRadius: 21,
            borderWidth: 2,
            borderColor: color,
            opacity: value.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.65, 0, 0] }),
            transform: [
              { scale: value.interpolate({ inputRange: [0, 0.7, 1], outputRange: [1, 1.4, 1.4] }) },
            ],
          }}
        />
      ) : null}
      {children}
    </View>
  );
}

/** Four bars that rise, filled up to how important it is, and the word. */
function Gauge({ row }: { row: SecurityCardRow }) {
  const theme = useTheme();
  const color = colorOf(theme, row.tone);
  return (
    <View
      accessible
      accessibilityLabel={row.gradeLabel}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 2, height: 14 }}>
        {[1, 2, 3, 4].map((n) => (
          <View
            key={n}
            style={{
              width: 4,
              height: 2 + n * 3,
              borderRadius: 1.5,
              backgroundColor: n <= row.level ? color : tint(theme.colors.mut, 0.28),
            }}
          />
        ))}
      </View>
      <Text size={13} weight={600}>
        {row.grade}
      </Text>
    </View>
  );
}

function Pill({ text, color, dot = false }: { text: string; color: string; dot?: boolean }) {
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        borderRadius: 999,
        paddingVertical: 2,
        paddingHorizontal: 9,
        backgroundColor: tint(color, 0.16),
      }}
    >
      {dot ? <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: color }} /> : null}
      <Text size={12.5} weight={600}>
        {text}
      </Text>
    </View>
  );
}

/** The version there and the one with the fix, as two ends of a line. */
function Track({ track, color, W }: { track: SecurityTrack; color: string; W: Words }) {
  const theme = useTheme();
  const ok = theme.colors.ok;
  return (
    <View
      accessible
      accessibilityLabel={track.behind ? `${track.label} ${track.behind}.` : track.label}
      style={{
        gap: 8,
        borderRadius: 14,
        paddingVertical: 12,
        paddingHorizontal: 14,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', gap: 10 }}>
        <View style={{ gap: 2 }}>
          <Text size={12} color={theme.colors.mut}>
            {track.done ? W.had : W.have}
          </Text>
          <Text
            size={14.5}
            weight={500}
            mono
            color={track.done ? theme.colors.mut : theme.colors.ink}
            style={track.done ? { textDecorationLine: 'line-through' } : undefined}
          >
            {track.from}
          </Text>
        </View>
        <View style={{ gap: 2, alignItems: 'flex-end', marginLeft: 'auto' }}>
          <Text size={12} color={theme.colors.mut}>
            {W.fixedIn}
          </Text>
          <Text size={14.5} weight={500} mono color={theme.colors.okText}>
            {track.to}
          </Text>
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
        <View style={{ width: 12, height: 12, borderRadius: 6, backgroundColor: track.done ? ok : color }} />
        <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: track.done ? ok : color }} />
        {track.behind ? (
          <View style={{ borderRadius: 999, paddingHorizontal: 9, backgroundColor: tint(color, 0.2) }}>
            <Text size={12} weight={600} lh={1.6}>
              {track.behind}
            </Text>
          </View>
        ) : null}
        {track.done ? null : <View style={{ flex: 1, height: 4, borderRadius: 2, backgroundColor: ok }} />}
        <View
          style={{
            width: 18,
            height: 18,
            borderRadius: 9,
            borderWidth: 2,
            borderColor: ok,
            backgroundColor: track.done ? ok : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Check size={10} color={track.done ? theme.colors.sf : ok} strokeWidth={3} />
        </View>
      </View>
    </View>
  );
}

function Stack({ parts, height }: { parts: readonly SecurityBarPart[]; height: number }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', gap: 2, height, borderRadius: height / 3, overflow: 'hidden' }}>
      {parts.map((p) => (
        <View
          key={p.severity}
          style={{ flexGrow: p.count, minWidth: 5, backgroundColor: severityColor(theme, p.severity) }}
        />
      ))}
    </View>
  );
}

/** The known problems by how bad they are: the total, one stacked bar, and what each part is. */
function Problems({ bar }: { bar: NonNullable<SecurityCardRow['bar']> }) {
  const theme = useTheme();
  return (
    <View accessible accessibilityLabel={bar.label} style={{ gap: 8 }}>
      <View
        style={{
          flexDirection: 'row',
          flexWrap: 'wrap',
          alignItems: 'center',
          justifyContent: 'space-between',
          columnGap: 12,
        }}
      >
        <Text size={14.5} weight={600}>
          {bar.total}
        </Text>
        {bar.exploited ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
            <Flame size={13} color={theme.colors.bad} />
            <Text size={13} weight={600}>
              {bar.exploited}
            </Text>
          </View>
        ) : null}
      </View>
      <Stack parts={bar.parts} height={14} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 14, rowGap: 3 }}>
        {bar.parts.map((p) => (
          <View key={p.severity} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <View
              style={{
                width: 10,
                height: 10,
                borderRadius: 3,
                backgroundColor: severityColor(theme, p.severity),
              }}
            />
            <Text size={13} color={theme.colors.ink2}>
              {p.words}
            </Text>
          </View>
        ))}
      </View>
    </View>
  );
}

function Places({ name, places }: { name?: string; places: SecurityCardRow['places'] }) {
  const theme = useTheme();
  if (!name && !places.length) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
      {name ? (
        <Text size={14.5} weight={600} style={{ marginRight: 4 }}>
          {name}
        </Text>
      ) : null}
      {places.map((p) => {
        const { href } = p;
        const chip = (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 5,
              borderRadius: 999,
              paddingVertical: 4,
              paddingHorizontal: 10,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <MapPin size={12} color={theme.colors.mut} />
            <Text size={13} weight={500} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
              {p.name}
              {p.version ? <Text size={12} mono color={theme.colors.mut}>{` ${p.version}`}</Text> : null}
            </Text>
          </View>
        );
        const key = `${href ?? ''}${p.name}`;
        if (!href) return <View key={key}>{chip}</View>;
        return (
          <Touchable
            key={key}
            onPress={() => openHref(href)}
            feedback="fade"
            hitSlop={8}
            accessibilityRole="link"
            accessibilityLabel={p.version ? `${p.name} ${p.version}` : p.name}
          >
            {chip}
          </Touchable>
        );
      })}
    </View>
  );
}

function LinkText({
  label,
  onPress,
  external = false,
}: {
  label: string;
  onPress: () => void;
  external?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      onPress={onPress}
      feedback="fade"
      accessibilityRole="link"
      accessibilityLabel={label}
      style={{ minHeight: CARD_TARGET, flexDirection: 'row', alignItems: 'center', gap: 4 }}
    >
      <Text size={13} color={theme.colors.brand}>
        {label}
      </Text>
      {external ? <ExternalLink size={11} color={theme.colors.brand} /> : null}
    </Touchable>
  );
}

const Links = ({ links }: { links: SecurityCardRow['links'] }) =>
  links.map((l) => (
    <LinkText key={l.id} label={l.id} external onPress={() => void Linking.openURL(l.url).catch(() => {})} />
  ));

/** One of several findings, on a row: what it is and where, its versions and its problems in small. */
function Row({
  row,
  W,
  onIgnore,
  busy,
}: {
  row: SecurityCardRow;
  W: Words;
  onIgnore: ((ignored: boolean) => void) | null;
  busy: boolean;
}) {
  const theme = useTheme();
  const open = row.state === 'open';
  return (
    <View style={{ gap: 7, paddingVertical: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <View
        style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 12, rowGap: 4 }}
      >
        <Text size={15} weight={600} lh={1.35} style={{ flexShrink: 1 }}>
          {row.name}
        </Text>
        {open ? (
          <Gauge row={row} />
        ) : (
          <Pill text={row.state === 'fixed' ? W.fixed : W.ignored} color={colorOf(theme, row.tone)} />
        )}
        {row.live ? <Pill text={row.live} color={theme.colors.bad} dot /> : null}
        {row.waiting ? <Pill text={W.noFixYet} color={theme.colors.mut} /> : null}
      </View>
      {row.why && open ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {row.why}
        </Text>
      ) : null}
      {row.track ? (
        <View accessible accessibilityLabel={row.track.label}>
          <Text size={13} mono color={theme.colors.ink2}>
            {`${row.track.from} → `}
            <Text size={13} mono weight={500} color={theme.colors.okText}>
              {row.track.to}
            </Text>
            {row.track.behind ? (
              <Text size={13} color={theme.colors.mut}>{`  ${row.track.behind}`}</Text>
            ) : null}
          </Text>
        </View>
      ) : row.fix && open ? (
        <Text size={14} weight={600}>
          {row.fix}
        </Text>
      ) : null}
      {row.bar ? (
        <View
          accessible
          accessibilityLabel={row.bar.label}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
        >
          <View style={{ flex: 1, maxWidth: 160 }}>
            <Stack parts={row.bar.parts} height={8} />
          </View>
          <Text size={13} color={theme.colors.ink2}>
            {row.bar.total}
          </Text>
        </View>
      ) : null}
      <Places places={row.places} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', columnGap: 14 }}>
        <Links links={row.links.slice(0, 1)} />
        {onIgnore && row.state !== 'fixed' ? (
          <Button
            label={open ? W.ignore : W.bringBack}
            variant="quiet"
            busy={busy}
            onPress={() => onIgnore(open)}
            accessibilityLabel={`${open ? W.ignore : W.bringBack}: ${row.name}`}
            style={{ marginLeft: 'auto', borderWidth: 0 }}
          />
        ) : null}
      </View>
    </View>
  );
}

export function SecurityCard({
  card,
  messageId,
  conversationId,
  onOpenThread,
  owner,
}: {
  card: SecurityCardData;
  messageId: string;
  conversationId: string;
  /** Opens the card's thread, where a question about it is answered; none while it shows in that thread. */
  onOpenThread: (() => void) | null;
  /** Updating and ignoring are the owner's: a member only reads it. */
  owner: boolean;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const W = useMemo(() => securityCardWords(rawLocale), [rawLocale]);
  const T = useMemo(() => securityText(rawLocale), [rawLocale]);
  const view = securityCardView(card, Date.now(), rawLocale);
  const fail = (text: string) => showFailure(text, rawLocale);
  const { update, busy: updating } = useSecurityUpdate(slug, T, (text, o) =>
    o.failed ? fail(text) : showToast(text, { locale: rawLocale }),
  );
  const ignore = useSecurityIgnore(slug, T, (text, o) =>
    quietNote((t, options) => showToast(t, { ...options, locale: rawLocale }), fail)(text, o),
  );
  const { mutate: send, isPending: sending } = useSendMessage(
    { burrow: slug, conversationId, threadRootId: messageId },
    { onError: () => fail(T.askFailed) },
  );
  const busy = updating || sending;
  const [first] = view.rows;
  const one = view.single && first ? first : null;
  const color = colorOf(theme, view.tone);
  const { live } = view;
  const ShieldGlyph =
    view.phase === 'fixed' ? ShieldCheck : view.phase === 'ignored' ? ShieldOff : ShieldAlert;
  const setIgnored = (row: SecurityCardRow, ignored: boolean) =>
    ignore.set({ id: row.id, title: row.name }, ignored);
  const { update: yes, how } = view;
  return (
    <View
      style={{
        alignSelf: 'stretch',
        gap: 14,
        paddingTop: 16,
        paddingBottom: 8,
        paddingHorizontal: 16,
        borderRadius: theme.radii.card,
        borderWidth: 1,
        borderColor: tint(color, 0.4),
        backgroundColor: tint(color, 0.06),
      }}
    >
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <Shield color={color} live={live !== null}>
          <ShieldGlyph size={21} color={color} strokeWidth={1.9} />
        </Shield>
        <View style={{ flex: 1, minWidth: 0, gap: 5 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
            {view.badge ? <Pill text={view.badge} color={color} /> : one ? <Gauge row={one} /> : null}
            {live ? <Pill text={live} color={theme.colors.bad} dot /> : null}
          </View>
          <Text size={18} weight={700} lh={1.3} tracking={-0.01} accessibilityRole="header">
            {view.title}
          </Text>
        </View>
      </View>
      {view.text ? (
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {view.text}
        </Text>
      ) : null}
      {one ? (
        <>
          <Places name={one.name} places={one.places} />
          {one.track ? <Track track={one.track} color={color} W={W} /> : null}
          {one.fix && view.phase !== 'fixed' ? (
            <Text size={14.5} weight={600} lh={1.45}>
              {one.fix}
            </Text>
          ) : null}
          {one.bar && view.phase !== 'ignored' ? <Problems bar={one.bar} /> : null}
        </>
      ) : (
        <View>
          {view.rows.map((r) => (
            <Row
              key={r.id}
              row={r}
              W={W}
              busy={ignore.busy(r.id)}
              onIgnore={owner ? (ignored) => setIgnored(r, ignored) : null}
            />
          ))}
        </View>
      )}
      {view.status ? (
        <View
          accessible
          accessibilityLiveRegion="polite"
          accessibilityLabel={view.status.text}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            borderRadius: 14,
            paddingVertical: 10,
            paddingHorizontal: 14,
            backgroundColor: tint(view.status.tone === 'warn' ? theme.colors.warn : theme.colors.ok, 0.14),
          }}
        >
          {view.status.busy ? <ActivityIndicator size="small" color={theme.colors.ok} /> : null}
          <Text size={14} weight={500} lh={1.45} style={{ flexShrink: 1 }}>
            {view.status.text}
          </Text>
        </View>
      ) : null}
      {view.steps ? (
        <View style={{ gap: 4 }}>
          <Text size={14} weight={600}>
            {view.steps.head}
          </Text>
          {view.steps.items.map((step, i) => (
            <Text
              // A plan's steps have no ids; their order is the plan's.
              // biome-ignore lint/suspicious/noArrayIndexKey: steps are the plan's own order
              key={i}
              size={14}
              lh={1.45}
              color={theme.colors.ink2}
            >
              {`• ${step}`}
            </Text>
          ))}
        </View>
      ) : null}
      {owner && (yes || how || one?.state === 'ignored') ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {yes ? (
            <Button
              label={yes.label}
              variant="primary"
              busy={updating}
              disabled={busy}
              onPress={() => update(yes.findingIds)}
              style={{ flexGrow: 2, minHeight: CARD_TARGET }}
            />
          ) : null}
          {how ? (
            <Button
              label={how.label}
              variant={yes ? 'secondary' : 'primary'}
              busy={sending}
              disabled={busy}
              onPress={() => {
                send({ text: how.text });
                onOpenThread?.();
              }}
              style={{ flexGrow: 1, minHeight: CARD_TARGET }}
            />
          ) : null}
          {one ? (
            <Button
              label={one.state === 'ignored' ? W.bringBack : W.ignore}
              variant={one.state === 'ignored' ? 'secondary' : 'quiet'}
              busy={ignore.busy(one.id)}
              onPress={() => setIgnored(one, one.state !== 'ignored')}
              style={{ flexGrow: 1, minHeight: CARD_TARGET }}
            />
          ) : null}
        </View>
      ) : null}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, marginTop: -8 }}>
        {one ? <Links links={one.links} /> : null}
        {owner ? <LinkText label={W.page} onPress={() => openHref(SECURITY_PATH)} /> : null}
      </View>
    </View>
  );
}
