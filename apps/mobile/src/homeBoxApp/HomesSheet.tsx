/**
 * The sheet of the person's homes in Whombat Home (docs/decisions/product-apps.md), opened from a home's name button:
 * their homes, the open one ticked with its dot from its own session, each other with its line from what the phone last
 * saw of it and what it sent as a count; then Add a Whombat Home. A tap opens a home's pages once the sheet is down, in
 * Home's own navigator. Whombat Home lists no Whombat: Whombats have their own app.
 */
import { homeBoxAppWords, homeSwitchRows } from '@whombat/client/home-box-app';
import { ScrollView } from 'react-native';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { useElsewhere } from '../push/elsewhereStore';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { AddBoxChoice } from './AddBoxChoice';
import { useHomeDevice } from './device';
import { useHomeBoxes } from './entries';
import { warmHomeBox } from './held';
import { useHomeBoxScope } from './here';
import { type HomeOnlyStart, homeOnlyFirstRoute } from './homeOnly';
import { HomeBoxSwitchRows, phoneHomesSeen } from './SwitchRows';
import { connectHomeBox } from './scope';

export interface HomesSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The home whose pages are open: it is ticked. */
  home: string | null;
}

export function HomesSheet({ visible, onClose, home }: HomesSheetProps) {
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale).menu;
  const device = useHomeDevice();
  const homes = useHomeBoxes();
  const scope = useHomeBoxScope();
  const elsewhere = useElsewhere(null, home);
  const navigation = useAppNavigation();
  const { later, onDismissed } = useAfterSheet();
  const rows = homeSwitchRows(homes.entries, home, rawLocale, {
    app: 'phone',
    seen: phoneHomesSeen(scope && scope.box === home ? { box: home, state: scope.state } : null),
    waiting: (box) => elsewhere.ofHome(box)?.count ?? 0,
  });
  // What a row opens waits until the sheet is down: iOS shows nothing new under a sheet it still shows.
  const open = (start: HomeOnlyStart) => {
    onClose();
    later(() => {
      const first = homeOnlyFirstRoute(start);
      if (first.name === 'HomeBox' && !device?.demo)
        navigation.navigate('HomeBox', { ...first.params, resume: true });
      else (navigation.navigate as (name: string, params: unknown) => void)(first.name, first.params);
    });
  };
  const openHome = (box: string) => {
    if (box === home) {
      onClose();
      return;
    }
    // The home's connection starts while the sheet animates down.
    if (device && !device.demo) {
      const entry = homes.entries.find((e) => e.box === box) ?? null;
      const latest = { current: { entry, locale: rawLocale } };
      warmHomeBox(box, () => connectHomeBox(box, device, latest));
    }
    open({ screen: 'box', box });
  };
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={onDismissed}
      title={words.kicker}
      label={words.homes}
      maxHeight="80%"
      surface="sf"
    >
      <ScrollView>
        <HomeBoxSwitchRows rows={rows} onOpen={openHome} kicker={false} />
        <AddBoxChoice open={visible} onHome={() => open({ screen: 'add' })} />
      </ScrollView>
    </Sheet>
  );
}
