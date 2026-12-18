/**
 * The notice that Home's AI is done looking at what still needs Home Assistant, wherever the person is in the Home
 * box's pages, with Have a look; not on What still needs Home Assistant itself, which shows its suggestions by then.
 */
import { homeMoveAiReadyNotice, homeMoveMayRun, homeMoveSpoken } from '@whombat/client/home-box-app';
import { useHomeMoveAiDone } from '@whombat/client/home-box-app/react';
import { useEffect } from 'react';
import { toasts } from '../data/toast';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import type { HomeBoxHere } from './here';

/** How many What still needs Home Assistant pages show, by Home box. */
const showing = new Map<string, number>();

/** What still needs Home Assistant shows for this Home box while the calling screen is mounted. */
export function useMoveStatusShowing(box: string) {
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
  if (state.phase !== 'open' || !homeMoveSpoken(state.api) || !homeMoveMayRun(here.role)) return null;
  return <MoveAiDone box={here.box} />;
}

function MoveAiDone({ box }: { box: string }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  useHomeMoveAiDone(() => {
    if (showing.has(box)) return;
    const n = homeMoveAiReadyNotice({ locale: rawLocale });
    toasts.show(n.text, {
      action: {
        label: n.open,
        undo: false,
        onPress: () => navigation.navigate('HomeBoxMigrate', { box, status: true }),
      },
    });
  });
  return null;
}
