/**
 * What the full-screen picture viewer shows, zoomable: pinch to zoom (on the point between the fingers), double tap to
 * zoom in on that point and again to go back, and drag to move the picture while zoomed in. It runs on the UI thread
 * with the same math as the web's lightbox (`@whombat/client` zoom). A Modal is a window of its own on Android, so the
 * gestures get their own root here.
 */
import {
  clampZoomView,
  isZoomed,
  toggleZoom,
  ZOOM_FIT,
  type ZoomView as Zoom,
  zoomAround,
} from '@whombat/client';
import type { ReactNode } from 'react';
import type { LayoutChangeEvent, StyleProp, ViewStyle } from 'react-native';
import { Gesture, GestureDetector, GestureHandlerRootView } from 'react-native-gesture-handler';
import Animated, { useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { useReducedMotion } from './chat';

const GLIDE_MS = 200;

export function ZoomView({ children, style }: { children: ReactNode; style?: StyleProp<ViewStyle> }) {
  const reduced = useReducedMotion();
  const scale = useSharedValue(1);
  const x = useSharedValue(0);
  const y = useSharedValue(0);
  const stage = useSharedValue({ width: 0, height: 0 });
  const picture = useSharedValue({ width: 0, height: 0 });
  // Where the gesture started: the view then and the point (from the stage's centre) it started on.
  const start = useSharedValue<Zoom>(ZOOM_FIT);
  const from = useSharedValue({ x: 0, y: 0 });
  const pinching = useSharedValue(false);

  const show = (view: Zoom, glide: boolean) => {
    'worklet';
    if (glide && !reduced) {
      scale.value = withTiming(view.scale, { duration: GLIDE_MS });
      x.value = withTiming(view.x, { duration: GLIDE_MS });
      y.value = withTiming(view.y, { duration: GLIDE_MS });
    } else {
      scale.value = view.scale;
      x.value = view.x;
      y.value = view.y;
    }
  };
  const current = (): Zoom => {
    'worklet';
    return { scale: scale.value, x: x.value, y: y.value };
  };
  const centred = (px: number, py: number) => {
    'worklet';
    return { x: px - stage.value.width / 2, y: py - stage.value.height / 2 };
  };

  const pinch = Gesture.Pinch()
    .onStart((e) => {
      pinching.value = true;
      start.value = current();
      from.value = centred(e.focalX, e.focalY);
    })
    .onUpdate((e) => {
      show(
        zoomAround(
          start.value,
          start.value.scale * e.scale,
          from.value,
          centred(e.focalX, e.focalY),
          picture.value,
          stage.value,
        ),
        false,
      );
    })
    .onFinalize(() => {
      pinching.value = false;
    });

  // One finger moves a zoomed picture; on a fitted one it does nothing and gives way.
  const pan = Gesture.Pan()
    .maxPointers(1)
    .onStart(() => {
      start.value = current();
    })
    .onUpdate((e) => {
      if (pinching.value || !isZoomed(start.value)) return;
      show(
        zoomAround(
          start.value,
          start.value.scale,
          { x: 0, y: 0 },
          { x: e.translationX, y: e.translationY },
          picture.value,
          stage.value,
        ),
        false,
      );
    })
    .onEnd((e) => {
      if (pinching.value || !isZoomed(start.value)) return;
      // A flick carries on a little, then stops at the edge.
      const view = current();
      show(
        clampZoomView(
          { ...view, x: view.x + e.velocityX * 0.12, y: view.y + e.velocityY * 0.12 },
          picture.value,
          stage.value,
        ),
        true,
      );
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((e, success) => {
      if (!success) return;
      show(toggleZoom(current(), centred(e.x, e.y), picture.value, stage.value), true);
    });

  const gesture = Gesture.Simultaneous(pinch, pan, doubleTap);

  const moved = useAnimatedStyle(() => ({
    transform: [{ translateX: x.value }, { translateY: y.value }, { scale: scale.value }],
  }));

  return (
    <GestureHandlerRootView style={[{ flex: 1 }, style]}>
      <GestureDetector gesture={gesture}>
        <Animated.View
          style={{ flex: 1, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' }}
          onLayout={(e: LayoutChangeEvent) => {
            stage.value = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
          }}
        >
          <Animated.View
            style={moved}
            onLayout={(e: LayoutChangeEvent) => {
              picture.value = { width: e.nativeEvent.layout.width, height: e.nativeEvent.layout.height };
            }}
          >
            {children}
          </Animated.View>
        </Animated.View>
      </GestureDetector>
    </GestureHandlerRootView>
  );
}
