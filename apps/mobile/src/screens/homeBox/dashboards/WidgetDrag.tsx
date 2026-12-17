import type { DashboardEditor } from '@whombat/client/home-box-app/react';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import { useMemo, useRef, useState } from 'react';
import { type LayoutRectangle, PanResponder, View } from 'react-native';
import { useTheme } from '../../../theme/theme';

/** Variable-height widgets share the scroll content's coordinates. The grip drags, the cards themselves scroll. */
export function useWidgetDrag(editor: DashboardEditor) {
  const bounds = useRef(new Map<number, LayoutRectangle>());
  const [drag, setDrag] = useState<{ from: number; to: number } | null>(null);
  const count = editor.input.page.sections.length;
  function target(from: number, dy: number) {
    const start = bounds.current.get(from);
    if (!start) return from;
    // Use the moving edge so a tall widget can be dragged down without crossing its own height.
    const y = start.y + (dy > 0 ? start.height : 0) + dy;
    let to = from;
    for (let i = 0; i < count; i++) {
      const row = bounds.current.get(i);
      if (!row) continue;
      if (i < from && y < row.y + row.height) return i;
      if (i > from && y > row.y) to = i;
    }
    return to;
  }
  return {
    bounds,
    drag,
    move(from: number, dy: number) {
      setDrag({ from, to: target(from, dy) });
    },
    end(from: number, dy: number) {
      const to = target(from, dy);
      if (to !== from) editor.edit({ type: 'move', from, to, list: 'sections' });
      setDrag(null);
    },
    cancel() {
      setDrag(null);
    },
  };
}
export function WidgetGrip({ index, move }: { index: number; move: ReturnType<typeof useWidgetDrag> }) {
  const theme = useTheme();
  const handlers = useRef(move);
  handlers.current = move;
  const responder = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onPanResponderTerminationRequest: () => false,
        onPanResponderGrant: () => handlers.current.move(index, 0),
        onPanResponderMove: (_, g) => handlers.current.move(index, g.dy),
        onPanResponderRelease: (_, g) => handlers.current.end(index, g.dy),
        onPanResponderTerminate: () => handlers.current.cancel(),
      }),
    [index],
  );
  return (
    <View
      {...responder.panHandlers}
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ height: 44, width: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <GripVertical size={18} color={theme.colors.mut} />
    </View>
  );
}
