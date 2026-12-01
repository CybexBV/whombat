/**
 * What is on screen, told to the Whombat (`viewing.set`, session minor 27; Whombat notifications.md): one call at the
 * app's root with the conversation and thread in front of the person, or null when nothing is. Without a session
 * (fixtures, tests) it does nothing.
 */
import { useEffect, useState } from 'react';
import { type ScreenView, ViewingReporter } from '../session/viewing';
import { useWhombat } from './context';

export function useReportViewing(view: ScreenView | null): void {
  const { client } = useWhombat();
  const session = client.session ?? null;
  const [reporter, setReporter] = useState<ViewingReporter | null>(null);
  useEffect(() => {
    if (!session) return;
    const next = new ViewingReporter(session);
    setReporter(next);
    return () => {
      next.close();
      setReporter(null);
    };
  }, [session]);
  const conversationId = view?.conversationId ?? null;
  const threadRootId = view?.threadRootId ?? null;
  useEffect(() => {
    reporter?.set(conversationId ? { conversationId, threadRootId } : null);
  }, [reporter, conversationId, threadRootId]);
}
