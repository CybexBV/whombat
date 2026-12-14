/**
 * The notice that Home's AI sorted out the move (Home API 2.14), wherever the person is in the Home box's pages, with
 * Have a look; not while Sort it out itself shows, which has what it decided by then.
 */
import { homeMoveAiDoneNotice, homeMoveAiShown } from '@whombat/client/home-box-app';
import { useHomeMoveAiDone } from '@whombat/client/home-box-app/react';
import { useEffect } from 'react';
import { toasts } from '../data/toast';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/hooks';
import type { HomeBoxHere } from './here';

/** How many Sort it out screens show, by Home box. */
const showing = new Map<string, number>();

/** Sort it out shows for this Home box while the calling screen is mounted. */
export function useMoveAiSortShowing(box: string) {
  useEffect(() => {
    showing.set(box, (showing.get(box) ?? 0) + 1);
    return () => {
      const left = (showing.get(box) ?? 1) - 1;
      if (left > 0) showing.set(box, left);
      else showing.delete(box);
    };
  }, [box]);
}

export function HomeMoveAiDoneHere({ here }: { here: HomeBoxHere }) {
  const state = here.state;
  if (state.phase !== 'open' || !homeMoveAiShown(state.api, here.role)) return null;
  return <MoveAiDone box={here.box} />;
}

function MoveAiDone({ box }: { box: string }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  useHomeMoveAiDone(() => {
    if (showing.has(box)) return;
    const n = homeMoveAiDoneNotice({ locale: rawLocale });
    toasts.show(n.text, {
      action: {
        label: n.open,
        undo: false,
        onPress: () => navigation.navigate('HomeBoxMigrate', { box, sort: true }),
      },
    });
  });
  return null;
}
