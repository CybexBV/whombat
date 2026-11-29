/**
 * Settling a channel's thread from the phone (Whombat members-channels.md MC-11): for everyone, changed at once in the
 * channel's lists (`useSettleChannelThread`) and put back when refused, whose words show as a toast; settling says
 * “Thread settled.” with Undo and the success haptic, as in Chat (`useSettleThread`).
 */
import { useSettleChannelThread } from '@whombat/client/react';
import { useCallback, useRef } from 'react';
import { useI18n } from '../i18n';
import { errorText, outcomeText } from '../screens/feedback';
import { haptic } from '../ui/haptics';
import { settleCopy } from './threadSettle';
import { showToast } from './toast';
import { SETTLE_UNDO_MS } from './useThreadSettle';

/** Settle a channel's thread (`settled` true) or open it again (false). */
export function useChannelSettle(
  slug: string,
  conversationId: string | null,
): (rootId: string, settled: boolean, options?: { undo?: boolean }) => void {
  const { rawLocale: locale } = useI18n();
  const mutation = useSettleChannelThread(slug, {
    onRefused: (result) => {
      const said =
        result instanceof Error ? errorText(result, locale) : outcomeText(result as never, locale)?.body;
      if (said) showToast(said);
    },
  });
  const mutate = useRef(mutation.mutate);
  mutate.current = mutation.mutate;
  const run = useCallback(
    (rootId: string, settled: boolean, options: { undo?: boolean } = {}) => {
      if (!conversationId) return;
      mutate.current({ conversationId, rootId, settled });
      if (!settled) return;
      haptic('success');
      if (options.undo !== false)
        showToast(settleCopy(locale).settled, {
          undo: () => run(rootId, false, { undo: false }),
          ms: SETTLE_UNDO_MS,
        });
    },
    [conversationId, locale],
  );
  return run;
}
