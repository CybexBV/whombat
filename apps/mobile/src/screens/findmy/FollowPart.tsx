/**
 * “Following Noor Visser” on the phone (docs/decisions/findmy-follow.md), in a sheet: Find My's own map of one person
 * as the Mac shows it, looked at every few seconds while the sheet is open and the app in front. The words are the web's
 * (`findMyFollowView`): where Find My has them and how long ago, when the map was looked at, that nothing got newer, and
 * why it stopped. The picture turns pale once it is no longer of now, and stays after the end. Closing the sheet stops
 * it; the box stops by itself when the phone is put away.
 */
import {
  type FindMyPersonRow,
  findMyDeviceTimeZone,
  findMyFollowView,
  findMyFollowWords,
  findMyWords,
} from '@whombat/client/hosts';
import { useFindMyFollow } from '@whombat/client/hosts/react';
import type { FindMyFollowMode } from '@whombat/core';
import { Image } from 'expo-image';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useBurrowBase, useNowStore } from '../../data/BurrowProvider';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';

/** The app's clock (the demo world's own in the demo), read every second while the sheet is open. */
function useSeconds(): number {
  const clock = useNowStore();
  const [now, setNow] = useState(() => clock.get().getTime());
  useEffect(() => {
    const t = setInterval(() => setNow(clock.get().getTime()), 1000);
    return () => clearInterval(t);
  }, [clock]);
  return now;
}

export function FollowPart({
  serverId,
  server,
  person,
  mode,
  onShowExactly,
  onClose,
}: {
  serverId: string;
  /** The Mac's name as the page shows it. */
  server: string;
  person: FindMyPersonRow;
  mode: FindMyFollowMode | null | undefined;
  /** Show exactly instead, where Follow may not unlock the Mac. */
  onShowExactly: () => void;
  /** Closed, with why when it couldn't even start. */
  onClose: (problem?: string) => void;
}) {
  const { rawLocale } = useI18n();
  const words = findMyFollowWords(rawLocale);
  const tabWords = findMyWords(rawLocale);
  const theme = useTheme();
  const { slug } = useBurrowBase();
  const clock = useNowStore();
  const now = useSeconds();
  const timeZone = useMemo(findMyDeviceTimeZone, []);
  const follow = useFindMyFollow({
    burrow: slug,
    serverId,
    person: person.id,
    clock: () => clock.get().getTime(),
    onRefused: onClose,
  });
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const view = findMyFollowView({
    name: person.name,
    server,
    state: follow.state,
    last: follow.last,
    answeredAt: follow.answeredAt,
    now,
    lost: follow.lost,
    mode,
    timeZone,
    locale: rawLocale,
  });
  const ended = view.kind === 'ended';
  const map = follow.map;
  const uri = useMemo(() => (map ? `data:image/${map.format};base64,${map.imageB64}` : null), [map]);
  const ask = async () => {
    setAsking(true);
    setProblem(await follow.ask());
    setAsking(false);
  };
  const line = { size: 13.5, lh: 1.45, color: theme.colors.mut } as const;
  return (
    <View style={{ paddingHorizontal: 22, paddingBottom: 8, gap: 14 }} testID="findmy-follow">
      <View style={{ gap: 4 }}>
        <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
          {view.title}
        </Text>
        {/* Said when the place changes, never at each look. */}
        <Text size={13.5} lh={1.4} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {view.where ?? view.map}
        </Text>
      </View>
      <View
        style={{
          width: '100%',
          aspectRatio: map && map.w > 0 && map.h > 0 ? map.w / map.h : 16 / 10,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf2,
          overflow: 'hidden',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {uri ? (
          // From memory only: a picture of where someone is never lands in the phone's picture cache.
          <Image
            source={{ uri }}
            cachePolicy="none"
            contentFit="cover"
            transition={0}
            accessible
            accessibilityLabel={words.alt(person.name)}
            style={{ width: '100%', height: '100%', opacity: view.old ? 0.5 : 1 }}
          />
        ) : ended ? null : (
          <ActivityIndicator color={theme.colors.mut} />
        )}
      </View>
      <View style={{ gap: 6 }}>
        {view.where && view.map ? (
          <Text {...line} color={view.old && !ended ? theme.colors.ink : theme.colors.mut}>
            {view.map}
          </Text>
        ) : null}
        {view.more.map((text) => (
          <Text key={text} {...line} accessibilityLiveRegion={ended ? 'polite' : 'none'}>
            {text}
          </Text>
        ))}
        {ended ? null : <Text {...line}>{words.note}</Text>}
        {problem ? (
          <Text {...line} color={theme.colors.bad} accessibilityLiveRegion="assertive">
            {problem}
          </Text>
        ) : null}
      </View>
      {ended ? (
        <>
          <Button label={words.again} busy={asking} onPress={() => void ask()} />
          {view.offerExact ? (
            <Button label={tabWords.showExactly} variant="secondary" onPress={onShowExactly} />
          ) : null}
          <Button label={tabWords.close} variant="secondary" onPress={() => onClose()} />
        </>
      ) : (
        <>
          {view.canGoOn ? <Button label={words.more} busy={asking} onPress={() => void ask()} /> : null}
          <Button label={words.stop} variant="secondary" onPress={() => onClose()} />
        </>
      )}
    </View>
  );
}
