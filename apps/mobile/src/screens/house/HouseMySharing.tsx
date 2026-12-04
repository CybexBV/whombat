/**
 * “Your sharing” on the phone: the switch that shares Home or Away from this phone, what the box has now, and what
 * stands in the way (no circle for the house, location refused or off, only while the app is open) with the way to
 * Settings. The words are the client's, shared with the web; the switch and its states are `usePresenceSharing`'s.
 */
import { houseMyPresenceLine, houseMySharingStatus, housePeopleWords } from '@whombat/client/house';
import { Switch, View } from 'react-native';
import { useMobileT } from '../../i18n';
import { usePresenceSharing } from '../../presence/usePresenceSharing';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';

/** The viewer’s own sharing: the switch for this phone, how it stands now, and what is shared. */
export function HouseMySharingSheet({
  burrow,
  visible,
  locale,
  owner = false,
  onClose,
}: {
  burrow: string;
  visible: boolean;
  locale: string;
  /** The owner sets the house's circle; anyone else is told to ask. */
  owner?: boolean;
  onClose: () => void;
}) {
  const w = housePeopleWords(locale);
  return (
    <Sheet visible={visible} onClose={onClose} label={w.me.title}>
      {visible ? <MySharingBody burrow={burrow} locale={locale} owner={owner} /> : null}
    </Sheet>
  );
}

function MySharingBody({ burrow, locale, owner }: { burrow: string; locale: string; owner: boolean }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const w = housePeopleWords(locale);
  const sharing = usePresenceSharing(burrow, locale, owner);
  const { view, me } = sharing;
  const muted = (text: string) => (
    <Text size={13.5} lh={1.4} color={theme.colors.mut}>
      {text}
    </Text>
  );
  let body = null;
  if (!me || view.kind === 'loading') {
    body = muted(sharing.loadFailed ? w.errors.failed : t('house.loading'));
  } else if (view.kind === 'unavailable') {
    const status = houseMySharingStatus(me, locale);
    body = (
      <View style={{ gap: 4 }}>
        <Text size={15} weight={600}>
          {status.status}
        </Text>
        {muted(w.me.unavailable)}
      </View>
    );
  } else if (view.kind === 'no_spot') {
    body = muted(view.owner ? w.me.noSpotOwner : w.me.noSpot);
  } else {
    const problem = view.problem ? w.me.problem[view.problem] : null;
    body = (
      <View style={{ gap: 12 }}>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 56,
            paddingVertical: 6,
            borderBottomWidth: 1,
            borderBottomColor: theme.colors.line,
          }}
        >
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text size={15} weight={600}>
              {w.me.switch}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.on ? houseMyPresenceLine(me, locale) : view.elsewhere ? w.me.elsewhere : w.me.notSharing}
            </Text>
          </View>
          <Switch
            value={view.on}
            disabled={sharing.busy}
            onValueChange={(on) => void sharing.turn(on)}
            accessibilityLabel={w.me.switch}
            accessibilityRole="switch"
            {...switchColors(theme, view.on)}
            style={{ minHeight: 44 }}
          />
        </View>
        {problem ? (
          <View style={{ gap: 8, alignItems: 'flex-start' }}>
            <Text size={13.5} lh={1.4} color={theme.colors.warn}>
              {problem}
            </Text>
            <Button label={w.me.openSettings} variant="secondary" onPress={sharing.openSettings} />
          </View>
        ) : null}
        {sharing.failed ? muted(w.errors.failed) : null}
        {muted(w.me.how)}
      </View>
    );
  }
  return (
    <SheetScrollView contentContainerStyle={{ paddingHorizontal: 18, paddingBottom: 24, gap: 14 }}>
      <View>
        <Text size={22} weight={700}>
          {w.me.title}
        </Text>
        <Text size={13} color={theme.colors.mut}>
          {w.me.subtitle}
        </Text>
      </View>
      {body}
    </SheetScrollView>
  );
}
