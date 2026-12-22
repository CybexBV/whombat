/**
 * The quiet ways in to what the owner sets up (Home API 2.60), from the places that show it: an empty Cameras or
 * Players on Home, Energy and the forecast card. Everyone else, and a box that doesn't have it, sees nothing.
 */
import { connectionsWords, weatherWords } from '@whombat/client/home-box-app';
import { useSourcesSetup } from '@whombat/client/home-box-app/react';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeLinkRow, HomeSmallButton } from '../screens/homeBox/parts';
import { Camera, Speaker, Sun } from '../ui/icons';
import { type HomeBoxHere, useHomeBoxScope } from './here';

export function HomeAddMediaRow({ what }: { what: 'cameras' | 'players' }) {
  const here = useHomeBoxScope();
  return here?.role === 'owner' ? <AddMedia here={here} what={what} /> : null;
}

function AddMedia({ here, what }: { here: HomeBoxHere; what: 'cameras' | 'players' }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const { ready } = useSourcesSetup(here, 'connections');
  if (!ready) return null;
  return (
    <HomeLinkRow
      icon={what === 'cameras' ? Camera : Speaker}
      title={connectionsWords(rawLocale).empty[what]}
      onPress={() =>
        navigation.navigate('HomeBoxSettings', {
          box: here.box,
          section: 'connectors',
          addHomeDevice: true,
          addHomeMedia: true,
          back: here.name,
        })
      }
    />
  );
}

/** “Your panels” on Energy, and the forecast card's way to Weather: both open the Weather page. */
export function HomeWeatherRow({ small = false }: { small?: boolean }) {
  const here = useHomeBoxScope();
  return here?.role === 'owner' ? <WeatherRow here={here} small={small} /> : null;
}

function WeatherRow({ here, small }: { here: HomeBoxHere; small: boolean }) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const w = weatherWords(rawLocale);
  const { ready } = useSourcesSetup(here, 'weather');
  if (!ready) return null;
  const open = () =>
    navigation.navigate('HomeBoxSettings', { box: here.box, section: 'weather', back: here.name });
  return small ? (
    <HomeSmallButton ghost label={w.title} onPress={open} />
  ) : (
    <HomeLinkRow icon={Sun} title={w.energyLink} line={w.panelsLead} onPress={open} />
  );
}
