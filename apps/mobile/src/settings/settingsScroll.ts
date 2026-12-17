/**
 * A settings page's scrolling, for a part that opens something in place of what was pressed and must show where it
 * starts (`SettingsPage`'s `scroll`): the scroll view, its content, which positions are measured against, and how far
 * the page is scrolled now. A page passes it only when one of its parts asks for it.
 */
import { type RefObject, useState } from 'react';
import type { ScrollView, View } from 'react-native';

export interface SettingsScroll {
  view: RefObject<ScrollView | null>;
  content: RefObject<View | null>;
  /** How far the page is scrolled now, as its last scroll said. */
  y: RefObject<number>;
}

/** The same handle for the page's whole life. */
export function useSettingsScroll(): SettingsScroll {
  const [scroll] = useState<SettingsScroll>(() => ({
    view: { current: null },
    content: { current: null },
    y: { current: 0 },
  }));
  return scroll;
}
