/** Only the visible basemap goes to OpenStreetMap. Names and avatar pins are native controls. */
import { initialsFor, toneFor } from '@whombat/avatars';
import {
  fillWords,
  MAP_CREDIT,
  MAP_HEIGHT,
  MAP_LICENSE,
  MAP_MAX_ZOOM,
  type PeopleMapPin,
  peopleMapKey,
  peopleMapPins,
} from '@whombat/client/home-box-app';
import { type DashPeople, usePeopleMap } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import LocateFixed from 'lucide-react-native/icons/locate-fixed';
import { Linking, ScrollView, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/HumanAvatar';

import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Minus, Plus } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { liveAge } from './PeopleLive';
import type { DashCtx } from './sections';

type Words = DashCtx['w']['people'];
const preference = {
  get: async (key: string) => (await import('../../../lib/storage')).secureStore.get(key),
  set: async (key: string, value: string) =>
    (await import('../../../lib/storage')).secureStore.set(key, value),
};
const headers = { 'User-Agent': 'WhombatHome/1.0 (+https://whombat.com)' };

export function PeopleMap({ box, data, w }: { box: string; data: DashPeople; w: Words }) {
  const pins = peopleMapPins(data, w.you);
  if (!data.person || !pins.length) return null;
  const scope = peopleMapKey(box, data.person);
  return <MapPanel key={scope} scope={scope} pins={pins} w={w} />;
}

function MapPanel({ scope, pins, w }: { scope: string; pins: PeopleMapPin[]; w: Words }) {
  const { colors: c, radii, dark } = useTheme();
  const map = usePeopleMap(pins, scope, preference);
  const { shown, view } = map;
  if (shown === null) return null;
  const line = { borderTopWidth: 1, borderTopColor: c.line };
  if (!shown)
    return (
      <View style={[line, { paddingHorizontal: 16, paddingVertical: 12, gap: 10 }]}>
        <Text size={13.5} color={c.ink2} lh={1.45}>
          {w.mapConsent}
        </Text>
        <Button label={w.mapShow} variant="secondary" onPress={() => map.display(true)} />
      </View>
    );
  const controls = [
    { icon: Plus, label: w.mapIn, disabled: view?.zoom === MAP_MAX_ZOOM, press: () => map.zoomBy(1) },
    { icon: Minus, label: w.mapOut, disabled: view?.zoom === 0, press: () => map.zoomBy(-1) },
    { icon: LocateFixed, label: w.mapAll, disabled: false, press: map.fit },
  ];
  return (
    <View style={line}>
      <View
        testID="people-map"
        onLayout={(e) => map.setWidth(Math.round(e.nativeEvent.layout.width))}
        style={{ height: MAP_HEIGHT, overflow: 'hidden', backgroundColor: c.sf2 }}
      >
        {view?.tiles.map((tile) => (
          <Image
            key={tile.key}
            source={{ uri: tile.url, headers }}
            cachePolicy="memory-disk"
            accessible={false}
            contentFit="fill"
            onError={map.fail}
            style={{
              position: 'absolute',
              top: tile.top,
              left: tile.left,
              width: view.tileSize,
              height: view.tileSize,
              opacity: dark ? 0.76 : 1,
            }}
          />
        ))}
        {view?.markers.map(({ pin, group, x, y }) => {
          const selected = map.selected === pin.person;
          const color = selected ? c.brand : c.sf;
          return (
            <Touchable
              key={pin.person}
              accessibilityLabel={fillWords(w.mapFocus, { name: group.map((p) => p.label).join(', ') })}
              accessibilityState={{ selected }}
              ringRadius={radii.pill}
              onPress={() => map.select(pin.person)}
              style={{
                position: 'absolute',
                left: x - 22,
                top: y - 50,
                alignItems: 'center',
                justifyContent: 'center',
                width: 44,
                height: 44,
                borderRadius: radii.pill,
                backgroundColor: color,
                borderWidth: 1,
                borderColor: c.line2,
              }}
            >
              <View
                style={{
                  position: 'absolute',
                  width: 12,
                  height: 12,
                  bottom: -4,
                  backgroundColor: color,
                  transform: [{ rotate: '45deg' }],
                }}
              />
              <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={34} />
              {group.length > 1 ? (
                <View
                  style={{
                    position: 'absolute',
                    top: -5,
                    right: -9,
                    backgroundColor: c.ink,
                    borderRadius: radii.pill,
                    paddingHorizontal: 6,
                    paddingVertical: 2,
                  }}
                >
                  <Text color={c.sf} weight={600} size={12}>
                    +{group.length - 1}
                  </Text>
                </View>
              ) : null}
            </Touchable>
          );
        })}
        {map.failed ? (
          <View
            accessibilityLiveRegion="polite"
            style={{ flex: 1, padding: 24, justifyContent: 'center', alignItems: 'center', gap: 10 }}
          >
            <Text size={14} color={c.ink2}>
              {w.mapFailed}
            </Text>
            <Button label={w.retry} variant="secondary" onPress={map.retry} />
          </View>
        ) : null}
        {view ? (
          <View
            style={{
              position: 'absolute',
              right: 12,
              top: 12,
              borderRadius: radii.button,
              overflow: 'hidden',
              backgroundColor: c.sf,
              borderWidth: 1,
              borderColor: c.line,
            }}
          >
            {controls.map(({ icon: Glyph, label, disabled, press }, i) => (
              <Touchable
                key={label}
                accessibilityLabel={label}
                feedback="wash"
                disabled={disabled}
                onPress={press}
                style={[
                  i > 0 ? line : null,
                  { height: 44, width: 44, justifyContent: 'center', alignItems: 'center' },
                ]}
              >
                <Glyph size={18} color={disabled ? c.mut : c.ink} strokeWidth={1.75} />
              </Touchable>
            ))}
          </View>
        ) : null}
        <Touchable
          accessibilityRole="link"
          accessibilityLabel={MAP_CREDIT}
          onPress={() => void Linking.openURL(MAP_LICENSE).catch(() => {})}
          style={{ position: 'absolute', right: 0, bottom: 0, minHeight: 44, justifyContent: 'flex-end' }}
        >
          <View
            style={{
              backgroundColor: c.sf,
              borderTopLeftRadius: radii.small,
              paddingVertical: 3,
              paddingHorizontal: 6,
            }}
          >
            <Text size={11} color={c.ink2}>
              {MAP_CREDIT}
            </Text>
          </View>
        </Touchable>
      </View>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          paddingVertical: 4,
          paddingLeft: 6,
          paddingRight: 14,
        }}
      >
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          style={{ flex: 1 }}
          contentContainerStyle={{ gap: 4 }}
        >
          {pins.map((pin) => (
            <Touchable
              key={pin.person}
              accessibilityLabel={`${pin.label} · ${liveAge(pin, w)}`}
              accessibilityState={{ selected: map.selected === pin.person }}
              disabled={!view}
              onPress={() => map.select(pin.person)}
              style={{
                minHeight: 44,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 7,
                paddingHorizontal: 10,
                borderRadius: radii.pill,
                backgroundColor: map.selected === pin.person ? c.sel : undefined,
              }}
            >
              <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={24} />
              <Text size={13.5} weight={600}>
                {pin.label}
              </Text>
              <Text size={13} color={c.mut}>
                {liveAge(pin, w)}
              </Text>
            </Touchable>
          ))}
        </ScrollView>
        <Touchable
          accessibilityLabel={w.mapHide}
          style={{ minHeight: 44, justifyContent: 'center' }}
          onPress={() => map.display(false)}
        >
          <Text size={13} weight={500} color={c.ink2}>
            {w.mapHide}
          </Text>
        </Touchable>
      </View>
    </View>
  );
}
