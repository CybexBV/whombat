/**
 * The views stacked under a conversation's message list inside `KeyboardAvoidingView` (outbox, active handoff bar,
 * waiting question card, composer header, and the composer itself).
 *
 * Kept as a child of `KeyboardAvoidingView` so it reads `useKeyboardRoom()` directly without re-rendering the message
 * list, folds a waiting question card's quick-reply chips while the person types their own answer with the keyboard
 * up, and hands the composer the exact height taken above it so a long message never overflows behind the keyboard.
 */

import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { type LayoutChangeEvent, View } from 'react-native';
import { questionCardCompact } from '../data/chatInbox';
import { useKeyboardRoom } from '../ui/keyboard';

export interface ChatDockComposerProps {
  occupiedAbove: number;
  onChromeHeight: (height: number) => void;
  onHasDraft: (hasDraft: boolean) => void;
}

export function ChatDock({
  above,
  question,
  top,
  initialHasDraft,
  children,
}: {
  /** Outbox rows and active handoff bar above any waiting question card. */
  above: ReactNode;
  /** Waiting question card above the composer; folds its answer chips when `compact` is true. */
  question: { id: string; render: (compact: boolean) => ReactNode } | null;
  /** Optional header right above the composer (e.g. which Whombat answers in All Whombats). */
  top: ReactNode;
  /** Whether the composer starts with a kept draft. */
  initialHasDraft: boolean;
  /** The composer itself (or null on an inbox list without a reply box). */
  children: ((props: ChatDockComposerProps) => ReactNode) | null;
}) {
  const room = useKeyboardRoom();
  const [hasDraft, setHasDraft] = useState(initialHasDraft);
  const [aboveHeight, setAboveHeight] = useState(0);
  const [questionHeight, setQuestionHeight] = useState(0);
  const [fullQuestionHeight, setFullQuestionHeight] = useState(0);
  const [topHeight, setTopHeight] = useState(0);
  const [composerChrome, setComposerChrome] = useState(0);

  const questionId = question?.id ?? null;
  const prevQuestionId = useRef<string | null>(questionId);
  // Reset cached question measurements whenever the waiting question changes or goes away.
  useEffect(() => {
    if (prevQuestionId.current === questionId) return;
    prevQuestionId.current = questionId;
    setQuestionHeight(0);
    setFullQuestionHeight(0);
  }, [questionId]);

  const onAboveLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    setAboveHeight((prev) => (prev === h ? prev : h));
  }, []);
  const onTopLayout = useCallback((e: LayoutChangeEvent) => {
    const h = Math.round(e.nativeEvent.layout.height);
    setTopHeight((prev) => (prev === h ? prev : h));
  }, []);
  const onChromeHeight = useCallback((h: number) => {
    const rounded = Math.round(h);
    setComposerChrome((prev) => (prev === rounded ? prev : rounded));
  }, []);
  const onHasDraft = useCallback((next: boolean) => {
    setHasDraft((prev) => (prev === next ? prev : next));
  }, []);

  const activeTopHeight = top ? topHeight : 0;
  const activeQuestionHeight = question ? questionHeight : 0;
  const compact =
    !!question &&
    questionCardCompact({
      keyboardOpen: room.keyboardOpen,
      hasDraft,
      available: room.available,
      fullCardHeight: fullQuestionHeight,
      otherOccupied: aboveHeight + activeTopHeight + composerChrome,
    });

  const onQuestionLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = Math.round(e.nativeEvent.layout.height);
      setQuestionHeight((prev) => (prev === h ? prev : h));
      // Only update the full-card height while expanded so compacting cannot oscillate with the threshold check.
      if (!compact && h > 0) setFullQuestionHeight((prev) => (prev === h ? prev : h));
    },
    [compact],
  );

  const occupiedAbove = aboveHeight + activeQuestionHeight + activeTopHeight;

  return (
    <>
      <View onLayout={onAboveLayout}>{above}</View>
      {question ? <View onLayout={onQuestionLayout}>{question.render(compact)}</View> : null}
      {top ? <View onLayout={onTopLayout}>{top}</View> : null}
      {children ? children({ occupiedAbove, onChromeHeight, onHasDraft }) : null}
    </>
  );
}
