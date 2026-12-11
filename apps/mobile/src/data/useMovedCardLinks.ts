import type { Message } from '@whombat/core';
import { useMemo, useRef } from 'react';
import { keepSameLinks, type MovedCardLink, movedCardLinks } from './threadPages';

/** A thread's moved-card links (`movedCardLinks`), the same objects while they say the same. */
export function useMovedCardLinks(
  messages: readonly Message[],
  locale: string | undefined,
): ReadonlyMap<string, MovedCardLink> {
  const last = useRef<ReadonlyMap<string, MovedCardLink>>(new Map());
  return useMemo(() => {
    last.current = keepSameLinks(last.current, movedCardLinks(messages, locale));
    return last.current;
  }, [messages, locale]);
}
