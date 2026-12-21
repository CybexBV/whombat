/**
 * The pages that live inside a page of the menu (Shared links in Sign-in and security; Voice and devices, Screens, News
 * and weather, Finance and Connections in Device and network; How it’s doing in Help and about), each a row with its icon,
 * its name and its line (how it is, where the list knows), opening its page. Only the pages this Whombat has.
 */
import type { SettingsPageId } from '@whombat/client';
import { View } from 'react-native';
import { useIsOwner } from '../data/role';
import { useAppNavigation } from '../navigation/hooks';
import { PlaceCard, PlaceRow } from '../ui/place';
import { SectionLabel } from '../ui/primitives';
import { PAGE_ICONS } from './pageIcons';
import { pageRoute, settingsSubRows } from './pages';
import { useSettingsList } from './useSettingsFacts';

type SubPagesProps = {
  parent: SettingsPageId;
  /** A label over the card. */
  title?: string;
  /** Pages the parent already shows in its own way (Look and language's parts on Profile). */
  leaveOut?: readonly SettingsPageId[];
};

/** A member's pages hold only their own things: the pages inside are the owner's. */
export function SubPages(props: SubPagesProps) {
  return useIsOwner() ? <OwnerSubPages {...props} /> : null;
}

function OwnerSubPages({ parent, title, leaveOut = [] }: SubPagesProps) {
  const navigation = useAppNavigation();
  const rows = settingsSubRows(useSettingsList().rows, parent).filter((r) => !leaveOut.includes(r.page));
  if (rows.length === 0) return null;
  return (
    <View>
      {title ? <SectionLabel>{title}</SectionLabel> : null}
      <PlaceCard>
        {rows.map((row, i) => (
          <PlaceRow
            key={row.page}
            first={i === 0}
            icon={PAGE_ICONS[row.page]}
            title={row.title}
            line={row.line}
            bad={row.tone === 'bad'}
            warn={row.tone === 'warn'}
            label={row.label}
            onPress={() => (navigation.navigate as (name: string) => void)(pageRoute(row.page))}
          />
        ))}
      </PlaceCard>
    </View>
  );
}
