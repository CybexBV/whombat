/**
 * Whombat Home's demo build (`EXPO_PUBLIC_WHOMBAT_PRODUCT=home` with `EXPO_PUBLIC_WHOMBAT_MODE=fixtures`): the app as a
 * phone with homes has it, over the demo's made-up homes, offline and in memory. It opens Linden Lane, the made-up home
 * (`fixtures/homeBoxApp.ts`), as Home opens a phone's only home, with its rooms, devices, routines and dashboards; with
 * `EXPO_PUBLIC_WHOMBAT_HOME=new` the phone also claims Birch Row, a home nobody has set up yet. The home's name at the
 * top switches between them, as in the app, and Back on a home's first page goes to Home's first screen, which lists
 * both and adds one with the made-up letters.
 *
 * A home's pages are the app's own navigator (`homeBoxApp/HomeOnlyRoot.tsx`) on the demo's device, so every page the
 * app has shows here too, and the navigator leaves out what it does with the phone itself for that device.
 *
 * None of it is the phone's own: the key, the list of homes and the circles “Use this phone's location” watches live in
 * memory, and a restart starts again. It starts none of the real app's account, Control, notification shade, app icon
 * count, widget, location or tasks, offers no hand-off to the website, and a tapped notification opens nothing.
 * `boot/home.tsx` loads this file only in a demo build, never in a release bundle.
 */
import { homeBoxAppWords, type OwnHomeBox, type OwnHomeBoxStore } from '@whombat/client/home-box-app';
import { manageHomes } from '@whombat/client/managed';
import { useCallback, useMemo, useState, useSyncExternalStore } from 'react';
import { demoHomeDevice } from '../fixtures/homeBoxApp';
import type { HomeDevice } from '../homeBoxApp/device';
import { HomeOnlyRoot } from '../homeBoxApp/HomeOnlyRoot';
import type { HomeView } from '../homeBoxApp/homeEntry';
import type { HomeOnlyStart } from '../homeBoxApp/homeOnly';
import { PhoneYourHomes } from '../homeBoxApp/PhoneYourHomes';
import { HomeMark } from '../homeBoxApp/parts';
import { useI18n } from '../i18n';
import { mobileTranslator } from '../i18n/translate';
import { Frame } from '../managed/ui';
import { Button } from '../ui/primitives';
import { homeDemoKept } from './HomeDemoHomes';

export function HomeDemoRoot({ device: given }: { device?: HomeDevice } = {}) {
  const [device] = useState(() => given ?? demoHomeDevice());
  // The made-up home opens by itself, as a phone's only home does.
  const [view, setView] = useState<HomeView>(() => {
    const box = device.demo?.app.box;
    return box ? { name: 'homes', start: { screen: 'box', box } } : { name: 'welcome' };
  });
  const open = useCallback((start: HomeOnlyStart) => setView({ name: 'homes', start }), []);
  const toWelcome = useCallback(() => setView({ name: 'welcome' }), []);
  if (view.name === 'homes')
    return (
      <HomeOnlyRoot
        // A home opened from the first screen opens its pages afresh there.
        key={JSON.stringify(view.start)}
        start={view.start}
        device={device}
        // No account: the person types their name when they join a home.
        account={null}
        name=""
        onBack={toWelcome}
      />
    );
  return (
    <HomeDemoWelcome
      device={device}
      onOpen={(box, page) => open(page ? { screen: 'box', box, page } : { screen: 'box', box })}
      onAdd={() => open({ screen: 'add' })}
    />
  );
}

const NO_HOMES: readonly OwnHomeBox[] = [];

/** The demo phone's own list (Birch Row once claimed), in step with it. */
function useOwnHomes(store: OwnHomeBoxStore): readonly OwnHomeBox[] {
  const subscribe = useCallback((listener: () => void) => store.subscribe(listener), [store]);
  const read = () => store.list() ?? NO_HOMES;
  return useSyncExternalStore(subscribe, read, read);
}

/**
 * Home's first screen in the demo, drawn as the app's own (`homeBoxApp/HomeWelcome.tsx`) is for a phone with homes:
 * the demo's homes, each one tap, and Add a Whombat Home. No account, passkey or newer app: the demo has none.
 */
export function HomeDemoWelcome({
  device,
  onOpen,
  onAdd,
}: {
  device: HomeDevice;
  /** Opens a home's pages (`page`: its Settings). */
  onOpen: (box: string, page?: 'settings') => void;
  onAdd: () => void;
}) {
  const { rawLocale } = useI18n();
  const { t } = mobileTranslator(rawLocale);
  const homeWords = homeBoxAppWords(rawLocale).standalone.phone;
  const own = useOwnHomes(device.own);
  const rows = useMemo(
    () => manageHomes({ account: null, own: homeDemoKept(device, own), locale: rawLocale }),
    [device, own, rawLocale],
  );
  const first = rows.length === 0;
  return (
    <Frame
      title={t('homeEntry.title')}
      sub={first ? t('homeEntry.sub') : t('homeEntry.subHomes')}
      hero={<HomeMark size={56} />}
    >
      <PhoneYourHomes
        homes={rows}
        labelled
        onOpenHome={onOpen}
        // Only the demo phone's homes are listed: nothing to unlock or claim from an account.
        onUnlock={() => {}}
        onClaim={() => {}}
      />
      <Button
        label={homeWords.addHome}
        variant={first ? 'primary' : 'secondary'}
        size="lg"
        onPress={onAdd}
        wrap
      />
    </Frame>
  );
}
