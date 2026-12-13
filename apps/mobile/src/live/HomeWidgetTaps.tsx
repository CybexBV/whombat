/**
 * Taps on the phone's Whombat Home widget (`homeWidget.ts`): a tap opens the app with a link to the Home box's page,
 * which the app's own link handling opens as always; here the app also does what the tile says, in the person's own
 * session with that Home box (shared with its pages while they are open), and says in one line how it went.
 */

import { newControlRequest } from '@whombat/client/home-box';
import { homeBoxEntries } from '@whombat/client/home-box/v2';
import { useEffect, useRef } from 'react';
import { AppState, Linking } from 'react-native';
import { WhombatLive } from '../../modules/whombat-live';
import { showToast } from '../data/toast';
import { holdHomeBox } from '../homeBoxApp/held';
import { nativeHomeDevice } from '../homeBoxApp/native';
import { connectHomeBox } from '../homeBoxApp/scope';
import { useI18n } from '../i18n';
import { homeWidgetRunOut } from './homeWidget';
import { type HomeWidgetConnection, homeWidgetLeftBehind, runHomeWidgetTap } from './homeWidgetSync';

/** The link that started the app is read once per run of the app, so a page opening again never taps twice. */
let launchTaken = false;

/**
 * When the phone's own Home boxes have been read: on a cold start the list is empty until then, and a box looked up
 * before that would seem gone.
 */
function ownRead(own: object): Promise<void> {
  return (own as { ready?: Promise<void> }).ready ?? Promise.resolve();
}

export function HomeWidgetTaps() {
  const { rawLocale } = useI18n();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;

  // A Home box this phone no longer has takes its widget with it, however it was removed. A shared view that ran out
  // while the app was stopped loses its tiles as the app starts or comes back (the widget itself hides them too).
  useEffect(() => {
    const own = nativeHomeDevice().own;
    let read = false;
    let live = true;
    const check = () => {
      if (!read || !live) return;
      const gone = homeWidgetLeftBehind(WhombatLive.savedHomeWidget(), own.list());
      if (gone) {
        void WhombatLive.clearHomeWidget(gone).catch(() => {});
        return;
      }
      void WhombatLive.updateHomeWidget((saved) => homeWidgetRunOut(saved, Date.now())).catch(() => {});
    };
    void ownRead(own).then(() => {
      read = true;
      check();
    });
    const off = own.subscribe(check);
    const front = AppState.addEventListener('change', (next) => {
      if (next === 'active') check();
    });
    return () => {
      live = false;
      off();
      front.remove();
    };
  }, []);

  useEffect(() => {
    const run = async (url: string | null) => {
      await ownRead(nativeHomeDevice().own);
      await runHomeWidgetTap(url, {
        saved: () => WhombatLive.savedHomeWidget(),
        hold: (box) => {
          const device = nativeHomeDevice();
          const entry =
            homeBoxEntries({ own: device.own.list(), app: 'phone' }).find((e) => e.box === box) ?? null;
          const latest = { current: { entry, locale: locale.current } };
          const held = holdHomeBox(box, () => connectHomeBox(box, device, latest));
          return { connection: held.connection as unknown as HomeWidgetConnection, release: held.release };
        },
        locale: () => locale.current,
        say: (text) => showToast(text),
        request: newControlRequest,
      });
    };
    if (!launchTaken) {
      launchTaken = true;
      void Linking.getInitialURL()
        .then(run)
        .catch(() => {});
    }
    const sub = Linking.addEventListener('url', ({ url }) => void run(url).catch(() => {}));
    return () => sub.remove();
  }, []);
  return null;
}
