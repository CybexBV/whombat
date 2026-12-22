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
  peopleMapOffset,
  peopleMapRadius,
} from '@whombat/client/home-box-app';
import { usePeopleMap } from '@whombat/client/home-box-app/react';
import { Image } from 'expo-image';
import LocateFixed from 'lucide-react-native/icons/locate-fixed';
import type { ReactNode } from 'react';
import { Linking, StyleSheet, View } from 'react-native';
import { HumanAvatar } from '../../../avatars/HumanAvatar';

import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Minus, Plus } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';

import type { DashCtx } from './sections';

type Words = DashCtx['w']['people'];
const preference = {
  get: async (key: string) => (await import('../../../lib/storage')).secureStore.get(key),
  set: async (key: string, value: string) =>
    (await import('../../../lib/storage')).secureStore.set(key, value),
};
const headers = { 'User-Agent': 'WhombatHome/1.0 (+https://whombat.com)' };

type MapProps = {
  box: string;
  viewer: string;
  w: Words;
  pin: PeopleMapPin;
  centre: string;
  photo?: string | undefined;
  caption?: ReactNode;
  radius?: number;
  waitingForPin?: boolean;
  move?: (point: { latitude: number; longitude: number }) => void;
};

export function PeopleMap(props: MapProps) {
  const scope = peopleMapKey(props.box, props.viewer);
  return <MapPanel key={scope} scope={scope} {...props} />;
}

function MapPanel({
  scope,
  pin,
  w,
  centre,
  photo,
  caption,
  radius,
  waitingForPin,
  move,
}: MapProps & { scope: string }) {
  const { colors: c, radii, dark } = useTheme();
  const map = usePeopleMap([pin], scope, preference);
  const { shown, view } = map;
  if (shown === null) return null;
  const line = { borderTopWidth: 1, borderTopColor: c.line };
  if (!shown)
    return (
      <View style={[line, { paddingHorizontal: 16, paddingVertical: 12, gap: 10 }]}>
        {caption}
        <Text size={13.5} color={c.ink2} lh={1.45}>
          {w.mapConsent}
        </Text>
        <Button label={w.mapShow} variant="secondary" onPress={() => map.display(true)} />
      </View>
    );
  const controls = [
    { icon: Plus, label: w.mapIn, disabled: view?.zoom === MAP_MAX_ZOOM, press: () => map.zoomBy(1) },
    { icon: Minus, label: w.mapOut, disabled: view?.zoom === 0, press: () => map.zoomBy(-1) },
    { icon: LocateFixed, label: centre, disabled: false, press: map.fit },
  ];
  return (
    <View style={line}>
      <View
        testID="people-map"
        onLayout={(e) => map.setWidth(Math.round(e.nativeEvent.layout.width))}
        style={{ borderRadius: 14, height: MAP_HEIGHT, overflow: 'hidden', backgroundColor: c.sf2 }}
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

        {waitingForPin
          ? null
          : view?.markers.map(({ x, y }) => {
              const pixels = peopleMapRadius(pin.point, view.zoom, radius ?? pin.point.accuracyM);
              return (
                <View style={StyleSheet.absoluteFill} key={pin.person} pointerEvents="none">
                  {pixels > 0 && pixels < 1200 ? (
                    <View
                      style={{
                        position: 'absolute',
                        left: x - pixels,
                        top: y - pixels,
                        width: pixels * 2,
                        height: pixels * 2,
                        borderRadius: pixels,
                        borderWidth: 2,
                        borderColor: c.brand,
                        backgroundColor: c.sel,
                      }}
                    />
                  ) : null}
                  <View
                    style={{
                      position: 'absolute',
                      left: x - 22,
                      top: y - 48,
                      width: 44,
                      height: 44,
                      borderRadius: 22,
                      alignItems: 'center',
                      justifyContent: 'center',
                      backgroundColor: c.sf,
                    }}
                  >
                    <View
                      style={{
                        position: 'absolute',
                        width: 12,
                        height: 12,
                        bottom: -4,
                        backgroundColor: c.sf,
                        transform: [{ rotate: '45deg' }],
                      }}
                    />
                    {radius ? (
                      <LocateFixed color={c.ink} size={26} />
                    ) : photo ? (
                      <Image
                        source={{ uri: photo }}
                        style={{ width: 36, height: 36, borderRadius: 18 }}
                        cachePolicy="none"
                      />
                    ) : (
                      <HumanAvatar initials={initialsFor(pin.name)} tone={toneFor(pin.person)} size={36} />
                    )}
                  </View>
                </View>
              );
            })}
        {move && view ? (
          <Touchable
            feedback="none"
            accessibilityLabel={fillWords(w.mapFocus, { name: pin.name })}
            style={StyleSheet.absoluteFill}
            onPress={(e) => {
              const anchor = view.markers[0];
              if (anchor)
                move(
                  peopleMapOffset(
                    pin.point,
                    view.zoom,
                    e.nativeEvent.locationX - anchor.x,
                    e.nativeEvent.locationY - anchor.y,
                  ),
                );
            }}
          />
        ) : null}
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
            <Text size={12} color={c.ink2}>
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
          paddingVertical: 8,
          justifyContent: 'space-between',
          paddingLeft: 6,
          paddingRight: 14,
        }}
      >
        {caption ?? (
          <Text size={13} color={c.mut} style={{ flex: 1 }}>
            {pin.label}
          </Text>
        )}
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
