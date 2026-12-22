/**
 * The quiet ways in to what the owner sets up (Home API 2.60), from the places that show it: an empty Cameras or
 * Players on Home, and Energy. Everyone else, and a box that doesn't have it, sees nothing.
 */
import { Link } from '@tanstack/react-router';
import { connectionsWords, weatherWords } from '@whombat/client/home-box-app';
import { useSourcesSetup } from '@whombat/client/home-box-app/react';
import { Camera, ChevronRight, Speaker, Sun } from 'lucide-react';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import settings from './HomeSettingsDirectory.module.css';

export function HomeAddMediaRow({ what }: { what: 'cameras' | 'players' }) {
  const here = useHomeBoxHere();
  return here?.role === 'owner' ? <AddMedia here={here} what={what} /> : null;
}

function AddMedia({ here, what }: { here: HomeBoxHere; what: 'cameras' | 'players' }) {
  const { tag } = useWebI18n();
  const { ready } = useSourcesSetup(here, 'connections');
  if (!ready) return null;
  return (
    <div className={settings.list}>
      <Link
        className={settings.row}
        to={`${here.base}/connectors` as never}
        state={{ addHomeDevice: true, addHomeMedia: true } as never}
        data-home-add-media={what}
      >
        <span className={settings.tile} aria-hidden="true">
          <Icon icon={what === 'cameras' ? Camera : Speaker} size={20} />
        </span>
        <span className={settings.copy}>
          <b>{connectionsWords(tag).empty[what]}</b>
        </span>
        <Icon icon={ChevronRight} size={17} className={settings.arrow} />
      </Link>
    </div>
  );
}

/** “Your panels” on Energy: the sun on the roof is set up on the Weather page. */
export function HomeWeatherRow() {
  const here = useHomeBoxHere();
  return here?.role === 'owner' ? <WeatherRow here={here} /> : null;
}

function WeatherRow({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const w = weatherWords(tag);
  const { ready } = useSourcesSetup(here, 'weather');
  if (!ready) return null;
  return (
    <div className={settings.list}>
      <Link
        className={settings.row}
        to={`${here.base}/settings` as never}
        search={{ section: 'weather' } as never}
        data-home-weather-link=""
      >
        <span className={settings.tile} aria-hidden="true">
          <Icon icon={Sun} size={20} />
        </span>
        <span className={settings.copy}>
          <b>{w.energyLink}</b>
          <small>{w.panelsLead}</small>
        </span>
        <Icon icon={ChevronRight} size={17} className={settings.arrow} />
      </Link>
    </div>
  );
}

/** The forecast card's empty state on a box where the owner can switch it on. */
export function HomeWeatherOn() {
  const here = useHomeBoxHere();
  const { tag } = useWebI18n();
  const { ready } = useSourcesSetup(here?.role === 'owner' ? here : null, 'weather');
  if (!here || !ready) return null;
  return (
    <Link to={`${here.base}/settings` as never} search={{ section: 'weather' } as never}>
      {weatherWords(tag).title}
    </Link>
  );
}
