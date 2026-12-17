/** The notice that Home's AI is done looking at what still needs Home Assistant, beside the Home box's pages. */

import { useNavigate, useRouterState } from '@tanstack/react-router';
import { homeMoveAiReadyNotice, homeMoveMayRun, homeMoveSpoken } from '@whombat/client/home-box-app';
import { useHomeMoveAiDone } from '@whombat/client/home-box-app/react';
import { useRef } from 'react';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';

/**
 * The notice that Home's AI is done, wherever the person is in the Home box's pages, with Have a look; not on What
 * still needs Home Assistant itself, which shows its suggestions by then.
 */
export function HomeMoveAiDoneHere() {
  const here = useHomeBoxHere();
  if (here?.state.phase !== 'open' || !homeMoveSpoken(here.version) || !homeMoveMayRun(here.role))
    return null;
  return <MoveAiDone here={here} />;
}

function MoveAiDone({ here }: { here: HomeBoxHere }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { tag } = useWebI18n();
  const location = useRouterState({ select: (r) => r.location });
  const onStatus =
    location.pathname === `${here.base}/migrate` && !!(location.search as { status?: unknown }).status;
  const where = useRef(onStatus);
  where.current = onStatus;
  useHomeMoveAiDone(() => {
    if (where.current) return;
    const n = homeMoveAiReadyNotice({ locale: tag });
    toast.show(n.text, {
      action: {
        label: n.open,
        onAction: () =>
          void navigate({ to: `${here.base}/migrate` as never, search: { status: true } as never }),
      },
    });
  });
  return null;
}
