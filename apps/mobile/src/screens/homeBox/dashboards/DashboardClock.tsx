import { type DashWidgetSection, dashLayoutWords } from '@whombat/client/home-box-app';
import { useDashboardClock } from '@whombat/client/home-box-app/react';
import { homeDusk as dusk } from '@whombat/tokens';
import { Image as PictureView } from 'expo-image';
import Clock from 'lucide-react-native/icons/clock';
import { useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { Touchable } from '../../../ui/Touchable';
import { PHONE_ART, WIDE_ART } from './luminous';
import type { DashCtx } from './sections';

export function DashboardClock({
  widget,
  ctx,
}: {
  widget: Extract<DashWidgetSection, { kind: 'clock' }>;
  ctx: DashCtx;
}) {
  const { date, time, period, toggle } = useDashboardClock(ctx.o, widget.hour12);
  const [width, setWidth] = useState(0);
  const lit = Math.min(2, ctx.homeLightsOn ?? 0);
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={[time, period, date].filter(Boolean).join(' ')}
      accessibilityHint={dashLayoutWords(ctx.o.locale).clock}
      feedback="fade"
      onPress={toggle}
    >
      <View
        onLayout={(e) => setWidth(Math.round(e.nativeEvent.layout.width))}
        style={{
          borderRadius: 17,
          backgroundColor: dusk.sky,
          minHeight: 132,
          justifyContent: 'center',
          paddingHorizontal: 18,
          paddingVertical: 16,
          overflow: 'hidden',
          gap: 4,
        }}
      >
        <PictureView
          source={width > 600 ? WIDE_ART[lit] : PHONE_ART[lit]}
          contentFit="cover"
          contentPosition="right"
          transition={0}
          style={{ position: 'absolute', top: 0, bottom: 0, left: 0, right: 0 }}
        />
        {widget.title ? <Text color={dusk.ink}>{widget.title}</Text> : null}
        <Text
          weight={600}
          size={46}
          lh={1.08}
          tracking={-0.036}
          color={dusk.ink}
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {time}
          {period ? (
            <Text size={17} color={dusk.ink}>
              {' '}
              {period}
            </Text>
          ) : null}
        </Text>
        <Text size={14} color={dusk.sub}>
          {date}
        </Text>
        <View
          style={{
            position: 'absolute',
            right: 15,
            top: 15,
            alignItems: 'center',
            justifyContent: 'center',
            borderRadius: 17,
            borderWidth: 1,
            borderColor: dusk.offEdge,
            width: 34,
            height: 34,
          }}
        >
          <Clock color={dusk.ink} size={18} />
        </View>
      </View>
    </Touchable>
  );
}
