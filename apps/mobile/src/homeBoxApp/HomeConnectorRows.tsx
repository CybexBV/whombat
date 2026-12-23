/** Bounds what a big home draws at first, without hiding rows behind a fixed cut-off. */
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import { Button } from '../ui/primitives';

export function MoreRows<T>({
  items,
  children,
  o,
  initial = 8,
  inset = false,
}: {
  initial?: number;
  items: readonly T[];
  children: (item: T, index: number) => ReactNode;
  o: HomeViewOptions;
  /** The rows go to the card's edge, so its button keeps away from it. */
  inset?: boolean;
}) {
  const [limit, setLimit] = useState(initial);
  const more =
    items.length > limit ? (
      <Button
        wrap
        variant="secondary"
        label={homeBoxWords(o.locale).devices.loadMore}
        onPress={() => setLimit((n) => n + 16)}
      />
    ) : null;
  return (
    <>
      {items.slice(0, limit).map(children)}
      {more && inset ? <View style={{ padding: 12 }}>{more}</View> : more}
    </>
  );
}
