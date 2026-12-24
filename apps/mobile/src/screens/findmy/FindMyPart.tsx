/**
 * The Find My connection's Find My tab on the phone (docs/archive/implementation/macos/findmy.md §5, findmy-connection.md §1.3):
 * the people Find My shows on the Mac the connection reads, read when the tab opens on an old read, every 15 minutes
 * while someone looks and on “Read again”; the Mac's map in the app's theme with each person's avatar and first name on
 * it, ＋ and − to zoom and “Fit everyone”; under it how the box reads while nobody looks; and the people, each a button
 * that takes the map to them. The words are the web's (`findMyView`, `FIND_MY_WORDS`); the screen's own reason comes
 * first, as on the Mac's Screen segment. The tab names the Mac
 * (`ThingPageTab.server`); its page is read here.
 */

import { HUMAN_TONES, initialsFor } from '@whombat/avatars';
import {
  type FindMyPersonRow,
  findMyBackgroundLine,
  findMyCanZoom,
  findMyMapAsk,
  findMyMapRegion,
  findMyPins,
  findMyView,
  findMyWords,
  hostErrorInfo,
  macScreenView,
} from '@whombat/client/hosts';
import {
  type FindMyMapFocusState,
  useFindMyMap,
  useFindMyMapFocus,
  useFindMyTab,
  useHostServer,
} from '@whombat/client/hosts/react';
import type { HostFindMy, HostServerDetail } from '@whombat/core';
import { useState } from 'react';
import { ActivityIndicator, Image, View } from 'react-native';
import { HumanAvatar } from '../../avatars/Avatars';
import { useBurrowBase, useNow, useNowStore } from '../../data/BurrowProvider';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Dot, OneCard } from '../../ui/assistant';
import { Minus, Plus } from '../../ui/icons';
import { Button, ErrorState } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { showFailure } from '../feedback';
import { CardQuiet } from '../guest/parts';
import { CardSkeletons } from '../home/OverviewParts';

/** The map's height: room for a town without pushing the people off the screen. */
const MAP_HEIGHT = 232;

const toneOf = (p: Pick<FindMyPersonRow, 'tone'>) => HUMAN_TONES[p.tone] ?? HUMAN_TONES[0];

/**
 * The tab of the Find My connection whose Mac is `serverId`: the Mac's page first, for its screen's switches.
 * `onShowMap` brings the map into sight, once someone on the list was chosen.
 */
export function FindMyPart({ serverId, onShowMap }: { serverId: string; onShowMap?: () => void }) {
  const { rawLocale } = useI18n();
  const findMyWordsHere = findMyWords(rawLocale);

  const { slug } = useBurrowBase();
  const now = useNow().getTime();
  const q = useHostServer({ params: { burrow: slug, serverId } }, { retry: false });
  const d = q.data;
  if (d)
    return (
      <FindMyRead
        serverId={serverId}
        serverName={d.server.name ?? serverId}
        detail={d}
        now={now}
        onShowMap={onShowMap}
      />
    );
  return q.error ? (
    <ErrorState text={hostErrorInfo(q.error, rawLocale).message} onRetry={() => void q.refetch()} />
  ) : (
    <CardSkeletons label={findMyWordsHere.title} count={2} />
  );
}

function FindMyRead({
  serverId,
  serverName,
  detail,
  now,
  onShowMap,
}: {
  serverId: string;
  serverName: string;
  detail: HostServerDetail;
  now: number;
  onShowMap: (() => void) | undefined;
}) {
  const { rawLocale } = useI18n();
  const findMyWordsHere = findMyWords(rawLocale);

  const theme = useTheme();
  const { slug } = useBurrowBase();
  const clock = useNowStore();
  // The person may change their own servers; the server's switches decide the rest.
  const screen =
    macScreenView(detail, { name: serverName, owner: true, now, locale: rawLocale })?.screen ?? null;
  // The app's clock, which is the demo world's own in the demo.
  const tab = useFindMyTab({
    burrow: slug,
    serverId,
    canRead: !!screen?.can,
    clock: () => clock.get().getTime(),
  });
  const focus = useFindMyMapFocus(tab.state);
  if (!screen) return null;
  const view = findMyView(tab.state, { name: serverName, now, screen, locale: rawLocale });
  const status =
    tab.error && !tab.state
      ? { tone: 'bad' as const, text: hostErrorInfo(tab.error, rawLocale).message }
      : view.status;

  return (
    <>
      <OneCard label={findMyWordsHere.title} meta={view.readLine}>
        {status ? (
          <View
            accessible
            accessibilityLiveRegion="polite"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 14,
              paddingBottom: 12,
            }}
          >
            {status.tone === 'mut' ? (
              <ActivityIndicator size="small" color={theme.colors.mut} />
            ) : (
              <Dot tone={status.tone === 'ok' ? 'ok' : status.tone} />
            )}
            <Text size={14} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
              {status.text}
            </Text>
          </View>
        ) : null}
        {view.leftUnlocked ? (
          <View
            accessible
            accessibilityRole="alert"
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              paddingHorizontal: 14,
              paddingBottom: 12,
            }}
          >
            <Dot tone="bad" />
            <Text size={14} lh={1.45} style={{ flex: 1 }}>
              {view.leftUnlocked}
            </Text>
          </View>
        ) : null}
        {view.anyLocated ? (
          <FindMyMap
            slug={slug}
            serverId={serverId}
            name={serverName}
            state={tab.state}
            people={view.people}
            focus={focus}
          />
        ) : null}
        {/* How the box reads while nobody looks: only then, every few minutes, or for an automation. */}
        {tab.state ? <CardQuiet>{findMyBackgroundLine(tab.state.background, rawLocale)}</CardQuiet> : null}
        {view.anyLocated ? <CardQuiet>{findMyWordsHere.note}</CardQuiet> : null}
        <View style={{ flexDirection: 'row', padding: 14, paddingTop: view.anyLocated ? 0 : 4 }}>
          <Button
            label={findMyWordsHere.readAgain}
            variant="secondary"
            disabled={!view.canRead}
            busy={tab.asking}
            onPress={() =>
              void tab.readNow().then((problem) => {
                if (problem) showFailure(problem, rawLocale);
              })
            }
            style={{ flexGrow: 1 }}
          />
        </View>
      </OneCard>

      {view.people.length > 0 || view.empty ? (
        <OneCard label={findMyWordsHere.people}>
          {view.empty ? (
            <CardQuiet>{view.empty}</CardQuiet>
          ) : (
            view.people.map((p, i) => (
              <PersonRow
                key={p.id}
                person={p}
                first={i === 0}
                shown={focus.person === p.id}
                onShow={() => {
                  focus.show(p.id);
                  onShowMap?.();
                }}
              />
            ))
          )}
        </OneCard>
      ) : null}
    </>
  );
}

/** One person: who, where they are and since when. With a spot on the map the row is a button that takes the map to them. */
function PersonRow({
  person: p,
  first,
  shown,
  onShow,
}: {
  person: FindMyPersonRow;
  first: boolean;
  shown: boolean;
  onShow: () => void;
}) {
  const { rawLocale } = useI18n();
  const findMyWordsHere = findMyWords(rawLocale);
  const theme = useTheme();
  const label = [p.name, p.line, p.nearby ? findMyWordsHere.nearby : null].filter(Boolean).join(', ');
  const row = {
    flexDirection: 'row' as const,
    alignItems: 'center' as const,
    gap: 12,
    paddingVertical: 11,
    paddingHorizontal: 14,
    minHeight: 52,
    borderTopWidth: first ? 0 : 1,
    borderTopColor: theme.colors.line,
    backgroundColor: shown ? theme.colors.sf2 : undefined,
  };
  const inside = (
    <>
      <HumanAvatar initials={initialsFor(p.name)} tone={toneOf(p)} size={36} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text size={15} weight={600} numberOfLines={1} style={{ flexShrink: 1 }}>
            {p.name}
          </Text>
          {p.nearby ? (
            <View
              style={{
                paddingHorizontal: 8,
                paddingVertical: 1,
                borderRadius: 999,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Text size={11.5} weight={500} color={theme.colors.okText}>
                {findMyWordsHere.nearby}
              </Text>
            </View>
          ) : null}
        </View>
        <Text size={13} color={theme.colors.mut} numberOfLines={3}>
          {p.line}
        </Text>
      </View>
    </>
  );
  return p.located ? (
    <Touchable
      feedback="wash"
      accessibilityLabel={label}
      accessibilityHint={findMyWordsHere.showOnMap(p.name)}
      accessibilityState={{ selected: shown }}
      onPress={onShow}
      style={row}
    >
      {inside}
    </Touchable>
  ) : (
    <View accessible accessibilityLabel={label} style={row}>
      {inside}
    </View>
  );
}

/** The Mac's map at the card's width, each person with a spot as an avatar and first name, with ＋, − and Fit everyone. */
function FindMyMap({
  slug,
  serverId,
  name,
  state,
  people,
  focus,
}: {
  slug: string;
  serverId: string;
  name: string;
  state: HostFindMy | undefined;
  people: readonly FindMyPersonRow[];
  focus: FindMyMapFocusState;
}) {
  const { rawLocale } = useI18n();
  const findMyWordsHere = findMyWords(rawLocale);

  const theme = useTheme();
  const [width, setWidth] = useState(0);
  const box = { w: width, h: MAP_HEIGHT };
  const { region } = focus;
  const ask = findMyMapAsk(box);
  const map = useFindMyMap({
    burrow: slug,
    serverId,
    ask,
    dark: theme.dark,
    region,
    enabled: !!state?.readAt,
  });
  const shown = map.shown;
  const drawn = shown ? findMyMapRegion(shown.map) : null;
  // From the region drawn last, so a zoom while one is drawn goes on from what the person sees.
  const zoom = (dir: 'in' | 'out') => drawn && focus.zoom(drawn, dir);
  const byId = new Map(people.map((p) => [p.id, p]));
  const pins = shown ? findMyPins(shown.map.points, shown.ask, box) : [];
  const control = {
    width: 44,
    height: 44,
    alignItems: 'center' as const,
    justifyContent: 'center' as const,
  };

  return (
    <View
      onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
      style={{
        height: MAP_HEIGHT,
        overflow: 'hidden',
        borderTopWidth: 1,
        borderBottomWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf2,
        marginBottom: 10,
      }}
    >
      {shown ? (
        <Image
          source={{ uri: `data:image/${shown.map.format};base64,${shown.map.imageB64}` }}
          resizeMode="cover"
          accessible
          accessibilityLabel={findMyWordsHere.mapAlt(name)}
          style={{ width: '100%', height: '100%', opacity: map.drawing ? 0.75 : 1 }}
        />
      ) : (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 24 }}>
          {map.error ? (
            <Text
              size={13.5}
              lh={1.45}
              color={theme.colors.mut}
              accessibilityLiveRegion="polite"
              style={{ textAlign: 'center' }}
            >
              {hostErrorInfo(map.error, rawLocale).message}
            </Text>
          ) : (
            <ActivityIndicator color={theme.colors.mut} />
          )}
        </View>
      )}
      <View
        style={{
          position: 'absolute',
          top: 10,
          right: 10,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
          overflow: 'hidden',
        }}
      >
        <Touchable
          feedback="wash"
          ringRadius={12}
          accessibilityLabel={findMyWordsHere.zoomIn}
          disabled={!drawn || !findMyCanZoom(drawn, 'in')}
          onPress={() => zoom('in')}
          style={control}
        >
          <Plus size={18} color={theme.colors.ink} strokeWidth={2} />
        </Touchable>
        <View style={{ height: 1, backgroundColor: theme.colors.line }} />
        <Touchable
          feedback="wash"
          ringRadius={12}
          accessibilityLabel={findMyWordsHere.zoomOut}
          disabled={!drawn || !findMyCanZoom(drawn, 'out')}
          onPress={() => zoom('out')}
          style={control}
        >
          <Minus size={18} color={theme.colors.ink} strokeWidth={2} />
        </Touchable>
      </View>
      {region ? (
        <Touchable
          feedback="wash"
          ringRadius={999}
          accessibilityLabel={findMyWordsHere.fit}
          onPress={focus.fit}
          hitSlop={6}
          style={{
            position: 'absolute',
            right: 10,
            bottom: 10,
            minHeight: 36,
            paddingHorizontal: 12,
            justifyContent: 'center',
            borderRadius: 999,
            borderWidth: 1,
            borderColor: theme.colors.line,
            backgroundColor: theme.colors.sf,
          }}
        >
          <Text size={13} weight={500}>
            {findMyWordsHere.fit}
          </Text>
        </Touchable>
      ) : null}
      {/* Drawn last, over the zoom buttons, so nobody hides behind them (they let touches through). */}
      {pins.map((pin) => {
        const p = byId.get(pin.person);
        if (!p) return null;
        const label = (
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 1,
              borderRadius: 999,
              backgroundColor: theme.colors.sf,
              boxShadow: theme.shadows.toast.boxShadow,
            }}
          >
            <Text size={11.5} weight={600} numberOfLines={1}>
              {p.firstName}
            </Text>
          </View>
        );
        return (
          <View
            key={pin.person}
            pointerEvents="none"
            accessible
            accessibilityLabel={p.name}
            style={{
              position: 'absolute',
              left: pin.x - 50,
              top: pin.above ? pin.y - 15 - 23 : pin.y - 15,
              width: 100,
              alignItems: 'center',
              gap: 3,
            }}
          >
            {pin.above ? label : null}
            <View style={{ borderRadius: 17, borderWidth: 2, borderColor: theme.colors.sf }}>
              <HumanAvatar initials={initialsFor(p.name)} tone={toneOf(p)} size={30} />
            </View>
            {pin.above ? null : label}
          </View>
        );
      })}
    </View>
  );
}
