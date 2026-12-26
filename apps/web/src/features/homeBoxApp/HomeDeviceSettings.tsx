import { Link } from '@tanstack/react-router';
import { homeBoxName, homeDashboardsSpoken, homeHouseholdWords } from '@whombat/client/home-box-app';
import { type ReactNode, useState } from 'react';
import { useWebI18n } from '../../i18n/provider';
import { browserStart, startKey, startPages } from './browserStart';
import type { HomeBoxHere } from './context';
import { HomeLanButton } from './HomeLanConnect';
import { HomeNotifySection } from './HomeNotifyParts';
import s from './HomeSettingsDirectory.module.css';
import { HOME_MOBILE_PATH } from './homeOnlyPath';

export function BrowserStart({ here }: { here: HomeBoxHere }) {
  const { t, tag } = useWebI18n();
  const w = homeHouseholdWords(tag);
  const key = here.state.phase === 'open' ? startKey(here.box, here.state.you.person) : null;
  const [error, setError] = useState(false);
  const labels = {
    home: t('homeSettings.default'),
    rooms: w.nav.rooms,
    energy: w.nav.energy,
    devices: t('homeSettings.startDevices'),
  };
  if (!key) return null;
  return (
    <>
      <label className={s.preference}>
        <span className={s.copy}>
          <b>{t('homeSettings.start')}</b>
          <small>{t('homeSettings.startHint')}</small>
        </span>
        <select
          defaultValue={browserStart(key)}
          onChange={(event) => {
            try {
              localStorage.setItem(key, event.target.value);
              setError(false);
            } catch {
              setError(true);
              event.target.value = browserStart(key);
            }
          }}
        >
          {startPages.map((p) => (
            <option key={p} value={p}>
              {labels[p]}
            </option>
          ))}
        </select>
      </label>
      {here.hub.connectLocal ? (
        <div className={s.preference}>
          <div className={s.copy}>
            <b>{t('homeLan.network')}</b>
            <small>{t('homeLan.setting')}</small>
          </div>
          <HomeLanButton here={here} />
        </div>
      ) : null}
      {error ? <p role="alert">{t('homeSettings.saveError')}</p> : null}
      {homeDashboardsSpoken(here.version) ? (
        <Link className={s.back} to={`${here.base}/dashboards` as never}>
          {t('homeSettings.manageDashboards')}
        </Link>
      ) : null}
    </>
  );
}

export function PhoneSettings({
  here,
  platform,
  children,
}: {
  here: HomeBoxHere;
  platform: 'android' | 'ios';
  children?: ReactNode;
}) {
  const { t } = useWebI18n();
  const android = platform === 'android';
  const steps = android
    ? (['channels', 'widget', 'battery'] as const)
    : (['install', 'allow', 'focus'] as const);
  return (
    <>
      <h3 className={s.groupTitle}>{t('homeSettings.mobileSettings')}</h3>
      <HomeNotifySection here={here} home={homeBoxName(here.entry)} scope={platform} />
      {children}
      <div className={s.list}>
        {android ? (
          <a className={s.row} href={HOME_MOBILE_PATH}>
            <b>{t('homeSettings.app')}</b>
          </a>
        ) : null}
        {!android ? (
          <Link to="." className={s.row} search={{ section: 'web' } as never}>
            <span className={s.copy}>
              <b>{t('homeSettings.browserList')}</b>
              <small>{t('homeSettings.safari')}</small>
            </span>
          </Link>
        ) : null}
        <Link to="." className={s.row} search={{ section: 'alerts' } as never}>
          <span className={s.copy}>
            <b>{t('homeSettings.alerts')}</b>
            <small>{t('homeSettings.alertsHint')}</small>
          </span>
        </Link>
      </div>
      <section className={s.guide}>
        <h3>{t(android ? 'homeSettings.androidOn' : 'homeSettings.iosOn')}</h3>
        <div className={s.list}>
          {steps.map((key) => (
            <details key={key}>
              <summary>{t(`homeSettings.${key}`)}</summary>
              <p>{t(`homeSettings.${key}Info`)}</p>
            </details>
          ))}
        </div>
      </section>
    </>
  );
}
