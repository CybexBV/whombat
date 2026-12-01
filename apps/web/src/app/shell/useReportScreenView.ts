/**
 * Tells the Whombat which conversation and thread are in front of the person (`viewing.set`), so a push for a message
 * they are reading already stays back. It counts only while the tab is shown, the window has focus and the person did
 * something there in the last two minutes; otherwise nothing is on screen.
 */
import { useRouterState } from '@tanstack/react-router';
import { useChatRooms, useReportViewing } from '@whombat/client/react';
import { useEffect, useMemo, useState } from 'react';
import { parseShellLocation } from './location';
import { IDLE_AFTER_MS, pageInFront, reportedView, screenViewOf } from './screenView';

/** What counts as the person doing something on the page. */
const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'touchstart', 'wheel', 'scroll'] as const;

/** Whether the page is in front of the person: shown, focused and used within the last two minutes. */
export function usePageInFront(): boolean {
  const [front, setFront] = useState(() => (typeof document === 'undefined' ? false : readFront(Date.now())));
  useEffect(() => {
    // Opening the page counts as doing something.
    let lastActive = Date.now();
    let focused = document.hasFocus();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const state = () => ({
      visible: document.visibilityState === 'visible',
      focused,
      lastActive,
      now: Date.now(),
    });
    // One timer, at the moment the page would go idle; activity only moves `lastActive`, so a pointer moving over the
    // page costs no render.
    const schedule = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      const s = state();
      const next = pageInFront(s);
      setFront(next);
      if (next) timer = setTimeout(schedule, Math.max(0, lastActive + IDLE_AFTER_MS - s.now));
    };
    const onActivity = () => {
      lastActive = Date.now();
      // Only a change of state needs a look now; while in front the timer looks again when it fires.
      if (!timer) schedule();
    };
    const onFocus = () => {
      focused = true;
      lastActive = Date.now();
      schedule();
    };
    // Focus moving into a frame on the page blurs the window but keeps the document focused: look again after it.
    const onBlur = () =>
      setTimeout(() => {
        focused = document.hasFocus();
        schedule();
      }, 0);
    const onVisibility = () => {
      if (document.visibilityState === 'visible') lastActive = Date.now();
      schedule();
    };
    const opts = { capture: true, passive: true } as const;
    for (const e of ACTIVITY_EVENTS) window.addEventListener(e, onActivity, opts);
    window.addEventListener('focus', onFocus);
    window.addEventListener('blur', onBlur);
    document.addEventListener('visibilitychange', onVisibility);
    schedule();
    return () => {
      if (timer) clearTimeout(timer);
      for (const e of ACTIVITY_EVENTS) window.removeEventListener(e, onActivity, opts);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('blur', onBlur);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, []);
  return front;
}

function readFront(now: number): boolean {
  return pageInFront({
    visible: document.visibilityState === 'visible',
    focused: document.hasFocus(),
    lastActive: now,
    now,
  });
}

/**
 * Report what is on screen, once, high in the signed-in app. `ownRooms`: whether the person has Chat and Feedback (the
 * owner; a member has only the channels and their session can't list the owner's rooms).
 */
export function useReportScreenView(burrow: string, ownRooms: boolean): void {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const search = useRouterState({ select: (s) => s.location.search }) as Record<string, unknown>;
  const rooms = useChatRooms(burrow, ownRooms);
  const chat = rooms.chat?.id ?? null;
  const feedback = rooms.feedback?.id ?? null;
  const view = useMemo(
    () => screenViewOf({ location: parseShellLocation(pathname, search), search, rooms: { chat, feedback } }),
    [pathname, search, chat, feedback],
  );
  const front = usePageInFront();
  useReportViewing(reportedView(view, front));
}
