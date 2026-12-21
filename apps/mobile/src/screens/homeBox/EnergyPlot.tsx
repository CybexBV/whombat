/** One adjustable surface for dense charts. A tap and a screen reader choose the same time slot. */
import type { ReactNode } from 'react';
import { Touchable } from '../../ui/Touchable';

export function EnergyPlot({
  label,
  value,
  index,
  count,
  onSelect,
  height,
  left,
  width,
  onWidth,
  children,
}: {
  label: string;
  value: string;
  index: number;
  count: number;
  onSelect: (index: number) => void;
  height: number;
  left: number;
  width: number;
  onWidth: (width: number) => void;
  children: ReactNode;
}) {
  const plot = width - left - 4;
  function select(next: number) {
    if (count > 0 && Number.isFinite(next)) onSelect(Math.max(0, Math.min(count - 1, next)));
  }
  return (
    <Touchable
      onLayout={(e) => onWidth(Math.round(e.nativeEvent.layout.width))}
      style={{ height }}
      feedback="none"
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: value }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => {
        if (nativeEvent.actionName === 'increment') select(index + 1);
        if (nativeEvent.actionName === 'decrement') select(index - 1);
      }}
      onPress={({ nativeEvent }) => {
        if (plot > 0) select(Math.floor(((nativeEvent.locationX - left) / plot) * count));
      }}
    >
      {children}
    </Touchable>
  );
}
