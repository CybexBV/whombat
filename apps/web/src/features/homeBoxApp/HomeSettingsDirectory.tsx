/** The searchable index and its detail pages share one list, so an unavailable page has no deep link either. */
import { Link, useSearch } from '@tanstack/react-router';
import { WhombatLogo } from '@whombat/brand/logo';
import { BrandMark } from '@whombat/brand/react';
import { useHomePause } from '@whombat/client/home-box/react';
import {
  connectorDirectoryWords,
  type HomeNotifyDevice,
  homeBoxAppWords,
  homeBoxName,
  homeEnergyPricesSpoken,
  homeEnergySpoken,
  homeNotifySpoken,
  homeOnlineSpoken,
  homePowers,
  homeVoiceSpoken,
  weatherWords,
} from '@whombat/client/home-box-app';
import { useHomeNotifyDevices, useHomeNotifySettings } from '@whombat/client/home-box-app/react';
import {
  ArrowLeft,
  Bell,
  ChevronRight,
  HardDriveDownload,
  Headphones,
  House,
  LayoutGrid,
  type LucideIcon,
  MapPinned,
  MessagesSquare,
  Monitor,
  Network,
  Plug,
  Search,
  ShieldCheck,
  ShieldUser,
  Sun,
  ToggleRight,
  UsersRound,
  Zap,
} from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import type { HomeBoxHere } from './context';
import s from './HomeSettingsDirectory.module.css';

const groups = {
  home: ['details', 'rooms', 'connectors', 'energy', 'weather', 'people', 'security'],
  box: ['control', 'connections', 'updates', 'help'],
  personal: ['alerts', 'sharing', 'privacy', 'assistant'],
  devices: ['web', 'android', 'ios'],
} as const;
type Page = (typeof groups)[keyof typeof groups][number];
type Panels = Record<Exclude<Page, 'people' | 'connectors' | 'energy'>, ReactNode>;
const icons: Record<Exclude<Page, 'android' | 'ios'>, LucideIcon> = {
  details: House,
  rooms: LayoutGrid,
  connectors: Plug,
  energy: Zap,
  weather: Sun,
  people: UsersRound,
  security: ShieldCheck,
  control: ToggleRight,
  connections: Network,
  updates: HardDriveDownload,
  help: Headphones,
  alerts: Bell,
  sharing: MapPinned,
  privacy: ShieldUser,
  assistant: MessagesSquare,
  web: Monitor,
};

function Tile({ page }: { page: Page }) {
  return (
    <span aria-hidden="true" className={s.tile}>
      {page === 'android' || page === 'ios' ? (
        <BrandMark mark={page === 'ios' ? 'iphone' : 'android'} size={21} />
      ) : (
        <Icon icon={icons[page]} size={20} />
      )}
    </span>
  );
}
export function HomeSettingsDirectory({
  here,
  panels,
  updateHint,
}: {
  here: HomeBoxHere;
  panels: Panels;
  updateHint?: string | undefined;
}) {
  const { t, tag } = useWebI18n();
  const w = homeBoxAppWords(tag);
  const directory = connectorDirectoryWords(tag);
  const weather = weatherWords(tag);
  const [query, setQuery] = useState('');
  const search = useSearch({ strict: false }) as { section?: unknown };
  const active =
    typeof search.section === 'string' &&
    Object.hasOwn(panels, search.section) &&
    panels[search.section as keyof Panels]
      ? (search.section as keyof Panels)
      : null;
  const heading = useRef<HTMLHeadingElement>(null);
  const previous = useRef(active);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active === previous.current) return;
    if (active) {
      heading.current?.focus({ preventScroll: true });
      list.current?.scrollIntoView?.({ block: 'start' });
    } else list.current?.querySelector<HTMLElement>(`[data-setting="${previous.current}"]`)?.focus();
    previous.current = active;
  }, [active]);
  const { state } = here;
  const online = state.phase === 'open';
  const notify = online && homeNotifySpoken(state.api);
  const devices = useHomeNotifyDevices(here.app, notify).data?.devices;
  const quiet = useHomeNotifySettings(here.app, notify).data?.quiet;
  const pause = useHomePause(here.api, online && here.role === 'owner').data;
  const deviceName = (platform: HomeNotifyDevice['platform']) =>
    devices
      ?.filter((d) => d.platform === platform)
      .map((d) => d.name)
      .join(' · ');
  const labels: Partial<Record<Page, string>> =
    here.role === 'member'
      ? { updates: t('homeSettings.news') }
      : here.role === 'admin'
        ? { updates: t('homeSettings.software') }
        : {};
  const prices = homeEnergyPricesSpoken(here.version);
  const subtitles: Partial<Record<Page, string | undefined>> = {
    energy: prices ? undefined : t('homeSettings.energyMeters'),
    rooms: here.role === 'member' ? t('homeSettings.roomsBasic') : undefined,
    details: here.role === 'member' ? t('homeSettings.aboutHint') : undefined,
    control: pause ? t(pause.paused ? 'homeSettings.paused' : 'homeSettings.active') : undefined,
    connections: !homeVoiceSpoken(here.version)
      ? t(here.role === 'owner' ? 'homeSettings.linkMove' : 'homeSettings.move')
      : here.role !== 'owner'
        ? t('homeSettings.connectionsAdmin')
        : homeOnlineSpoken(here.version)
          ? undefined
          : t('homeSettings.linkVoiceMove'),
    alerts: quiet ? t('homeSettings.quiet', { from: quiet.from, to: quiet.to }) : undefined,
    updates: here.role === 'member' ? t('homeSettings.newsHint') : updateHint,
    android: deviceName('fcm'),
    ios: deviceName('apns'),
  };
  const title = (key: Page) =>
    key === 'connectors'
      ? directory.title
      : key === 'weather'
        ? weather.title
        : (labels[key] ?? t(`homeSettings.${key}`));
  const hint = (key: Page) =>
    key === 'connectors'
      ? directory.subtitle
      : key === 'weather'
        ? weather.settingsHint
        : subtitles[key] || t(`homeSettings.${key}Hint`);
  const extra: Partial<Record<Page, string>> = {
    details: t('homeSettings.detailsFind'),
    rooms: t('homeSettings.roomsFind'),
    ...(prices && { energy: t('homeSettings.energyFind') }),
    connectors: t('homeSettings.connectorsFind'),
    weather: weather.settingsFind,
    connections: t('homeSettings.connectionsFind'),
    updates: t('homeSettings.updatesFind'),
    alerts: t('homeSettings.alertsFind'),
    privacy: t('homeSettings.privacyFind'),
    android: t('homeSettings.androidFind'),
    ios: t('homeSettings.iosFind'),
  };
  const terms = query.trim().toLocaleLowerCase().split(/\s+/);
  const parts = Object.entries(groups).map(([group, pages]) => {
    const label = t(`homeSettings.${group as keyof typeof groups}`);
    const matches = pages.filter((key) => {
      if (key === 'connectors') {
        if (!online || !homePowers(here.role ?? 'member').setUp) return false;
      } else if (key === 'energy') {
        if (!homeEnergySpoken(here.version)) return false;
      } else if (key !== 'people' && !panels[key]) return false;
      const text = [
        label,
        title(key),
        hint(key),
        key === 'connectors' || key === 'energy' || key === 'weather' ? '' : t(`homeSettings.${key}Hint`),
        extra[key],
      ]
        .join(' ')
        .toLocaleLowerCase();
      return terms.every((term) => text.includes(term));
    });
    if (!matches.length) return null;
    return (
      <section key={group} data-group={group}>
        <h2 className={s.groupTitle}>{label}</h2>
        <div className={s.list}>
          {matches.map((key) => (
            <Link
              key={key}
              className={s.row}
              data-setting={key}
              {...(key === 'people' || key === 'connectors' || key === 'energy'
                ? { to: `${here.base}/${key}` as never }
                : { to: '.' as const, search: { section: key } as never })}
            >
              <Tile page={key} />
              <span className={s.copy}>
                <b>{title(key)}</b>
                <small>{hint(key)}</small>
              </span>
              <Icon icon={ChevronRight} size={17} className={s.arrow} />
            </Link>
          ))}
        </div>
      </section>
    );
  });
  const status = online
    ? t('homeSettings.online')
    : here.state.phase === 'connecting'
      ? t('homeSettings.connecting')
      : t('homeSettings.offline');
  return (
    <div className={s.directory} ref={list}>
      <header className={s.header}>
        <h1>{w.settings.title}</h1>
        {!active && (
          <label className={s.search}>
            <Icon icon={Search} size={17} />
            <input
              type="search"
              aria-label={t('homeSettings.search')}
              placeholder={t('homeSettings.search')}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </label>
        )}
      </header>
      {active ? (
        <div
          className={s.detail}
          key={active}
          data-group={Object.entries(groups).find(([, pages]) => pages.some((p) => p === active))?.[0]}
        >
          <Link to="." className={s.back} search={{} as never} data-settings-back="">
            <Icon icon={ArrowLeft} size={17} />
            {t('homeSettings.back')}
          </Link>
          <h2 ref={heading} tabIndex={-1} className={s.title}>
            <Tile page={active} />
            {title(active)}
          </h2>
          {panels[active]}
        </div>
      ) : (
        <>
          {!query.trim() && (
            <div className={s.hero} data-theme="dark">
              <WhombatLogo product="home" variant="lockup" height={19} />
              <h2>{homeBoxName(here.entry)}</h2>
              <div className={s.status}>
                <span data-online={online} />
                {status}
                {here.role && <> · {w.roles[here.role]}</>}
              </div>
            </div>
          )}
          <div className={s.grid}>
            {parts.some(Boolean) ? parts : <p role="status">{t('homeSettings.none')}</p>}
          </div>
        </>
      )}
    </div>
  );
}
