import { type RefObject, useCallback, useRef } from 'react';
import {
  type FlatList,
  Keyboard,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type View,
} from 'react-native';
import { isAtEnd, REVEAL_WAIT_MS, revealBy } from '../data/chatScroll';
import type { ChatItem } from '../data/messages';
import type { RevealInList } from '../ui/revealInList';

export function useRevealInList(
  list: RefObject<FlatList<ChatItem> | null>,
  scroll: { record(y: number | null): void },
) {
  // A field in a row: once the keyboard is up and the list has shrunk above it (the list's own following has
  // run by then), the list scrolls just enough that the field's form shows above the composer.
  const listBox = useRef<View>(null);
  // Where the list is: its scroll events are throttled with no last one, so where a scroll ends counts too.
  const scrollY = useRef(0);
  const keepScrollY = ({ nativeEvent: e }: NativeSyntheticEvent<NativeScrollEvent>) => {
    scrollY.current = e.contentOffset.y;
    scroll.record(isAtEnd(e) ? null : Math.max(0, e.contentOffset.y));
  };
  const reveal = useCallback<RevealInList>(
    (node) => {
      const show = () =>
        requestAnimationFrame(() => {
          const box = listBox.current;
          if (!box || !node) return;
          box.measureInWindow((_x, top, _width, height) =>
            node.measureInWindow((_nx, nodeTop, _nodeWidth, nodeHeight) => {
              const by = revealBy(
                { top: nodeTop, bottom: nodeTop + nodeHeight },
                { top, bottom: top + height },
              );
              if (by > 0) list.current?.scrollToOffset({ offset: scrollY.current + by, animated: true });
            }),
          );
        });
      if (Keyboard.isVisible()) {
        show();
        return;
      }
      const shown = Keyboard.addListener('keyboardDidShow', () => {
        shown.remove();
        show();
      });
      // A hardware keyboard raises nothing: stop waiting for it.
      setTimeout(() => shown.remove(), REVEAL_WAIT_MS);
    },
    [list],
  );
  return { listBox, scrollY, keepScrollY, reveal };
}
