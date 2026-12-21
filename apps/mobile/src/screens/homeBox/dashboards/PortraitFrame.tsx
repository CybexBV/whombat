import { Image } from 'expo-image';
import { useRef, useState } from 'react';
import { type GestureResponderEvent, View } from 'react-native';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Minus, Plus, RotateCcw } from '../../../ui/icons';
import { Touchable } from '../../../ui/Touchable';
import type { MobileWords } from './PeoplePortrait';
import type { PortraitDraft } from './peoplePhoto';
import { centred, cropRect, type Frame, moveFrame } from './portraitCrop';

function fingers(event: GestureResponderEvent) {
  const [a, b] = event.nativeEvent.touches;
  if (!a) return null;
  if (!b) return { x: a.locationX, y: a.locationY, distance: 0 };
  return {
    x: (a.locationX + b.locationX) / 2,
    y: (a.locationY + b.locationY) / 2,
    distance: Math.hypot(a.locationX - b.locationX, a.locationY - b.locationY),
  };
}

export function PortraitFrame({
  draft,
  frame,
  change,
  disabled,
  m,
}: {
  draft: PortraitDraft;
  frame: Frame;
  change: (next: Frame) => void;
  disabled: boolean;
  m: MobileWords;
}) {
  const { colors } = useTheme();
  const [width, setWidth] = useState(232);
  const start = useRef<{ at: NonNullable<ReturnType<typeof fingers>>; frame: Frame } | null>(null);
  const drag = (event: GestureResponderEvent) => {
    const point = fingers(event);
    const prev = start.current;
    if (!point || !prev || !!point.distance !== !!prev.at.distance) {
      start.current = point ? { at: point, frame } : null;
      return;
    }
    const ratio = prev.at.distance ? point.distance / prev.at.distance : 1;
    const height = width * 1.25;
    change(
      moveFrame(
        draft,
        prev.frame,
        prev.frame.zoom * ratio,
        (point.x - prev.at.x) / width,
        (point.y - prev.at.y) / height,
        prev.at.x / width,
        prev.at.y / height,
      ),
    );
  };
  const rect = cropRect(draft, frame);
  const scale = width / rect.width;
  const zoom = (step: number) => change(moveFrame(draft, frame, frame.zoom + step));
  const control = (label: string, Glyph: typeof Minus, action: () => void, limit = false) => (
    <Touchable
      accessibilityLabel={label}
      disabled={disabled || limit}
      onPress={action}
      style={{
        width: 44,
        height: 44,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: colors.sf2,
        opacity: limit ? 0.4 : 1,
      }}
    >
      <Glyph size={19} color={colors.ink} />
    </Touchable>
  );
  return (
    <View style={{ gap: 10, alignItems: 'center' }}>
      <View
        testID="portrait-frame"
        onLayout={({ nativeEvent }) => {
          if (nativeEvent.layout.width > 0) setWidth(nativeEvent.layout.width);
        }}
        onStartShouldSetResponder={() => !disabled}
        onResponderGrant={(event) => {
          start.current = null;
          drag(event);
        }}
        onResponderMove={drag}
        onResponderTerminationRequest={() => false}
        onResponderRelease={() => {
          start.current = null;
        }}
        style={{
          width: 232,
          maxWidth: '100%',
          aspectRatio: 4 / 5,
          borderRadius: 16,
          overflow: 'hidden',
          backgroundColor: colors.sf2,
        }}
      >
        <View pointerEvents="none" style={{ position: 'absolute', inset: 0 }}>
          <Image
            source={{ uri: draft.uri }}
            contentFit="fill"
            cachePolicy="none"
            style={{
              position: 'absolute',
              left: -rect.originX * scale,
              top: -rect.originY * scale,
              width: draft.width * scale,
              height: draft.height * scale,
            }}
          />
          {[1, 2].map((n) => (
            <View key={n} style={{ position: 'absolute', inset: 0 }}>
              <View
                style={{
                  position: 'absolute',
                  top: 0,
                  bottom: 0,
                  width: 1,
                  left: (width * n) / 3,
                  backgroundColor: 'rgba(255,255,255,0.38)',
                }}
              />
              <View
                style={{
                  position: 'absolute',
                  left: 0,
                  right: 0,
                  height: 1,
                  top: (width * 1.25 * n) / 3,
                  backgroundColor: 'rgba(255,255,255,0.38)',
                }}
              />
            </View>
          ))}
        </View>
      </View>
      <Text size={14} color={colors.ink2}>
        {m.cropHint}
      </Text>
      <View style={{ flexDirection: 'row', gap: 10, alignItems: 'center' }}>
        {control(m.zoomOut, Minus, () => zoom(-0.25), frame.zoom <= 1)}
        <Text size={15} weight={600} accessibilityLiveRegion="polite">
          {Math.round(frame.zoom * 100)}%
        </Text>
        {control(m.zoomIn, Plus, () => zoom(0.25), frame.zoom >= 4)}
        {control(m.resetCrop, RotateCcw, () => change(centred))}
      </View>
    </View>
  );
}
