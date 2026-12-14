/** The notice that Home's AI sorted out the move, beside the Home box's pages (Home API 2.14). */

import { useNavigate, useRouterState } from '@tanstack/react-router';
import { homeMoveAiDoneNotice, homeMoveAiShown } from '@whombat/client/home-box-app';
import { useHomeMoveAiDone } from '@whombat/client/home-box-app/react';
import { useRef } from 'react';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';

/**
 * The notice that Home sorted out the move, wherever the person is in the Home box's pages, with Have a look; not on
 * Sort it out itself, which shows what it decided by then.
 */
export function HomeMoveAiDoneHere() {
  const here = useHomeBoxHere();
  if (here?.state.phase !== 'open' || !homeMoveAiShown(here.version, here.role)) return null;
  return <MoveAiDone here={here} />;
}

function MoveAiDone({ here }: { here: HomeBoxHere }) {
  const toast = useToast();
  const navigate = useNavigate();
  const { tag } = useWebI18n();
  const location = useRouterState({ select: (r) => r.location });
  const onSort =
    location.pathname === `${here.base}/migrate` && !!(location.search as { sort?: unknown }).sort;
  const where = useRef(onSort);
  where.current = onSort;
  useHomeMoveAiDone(() => {
    if (where.current) return;
    const n = homeMoveAiDoneNotice({ locale: tag });
    toast.show(n.text, {
      action: {
        label: n.open,
        onAction: () =>
          void navigate({ to: `${here.base}/migrate` as never, search: { sort: true } as never }),
      },
    });
  });
  return null;
}
