/**
 * A shared Home box's Settings page (docs/decisions/home.md): the Home box itself (the home's name, its version when it
 * says it, its key), the person's role there, and for those who set the home up the Home box's own rows, as Settings →
 * This Whombat → Whombat Home showed them: what it reads (with Change), its updates, and for the owner its backups and
 * recovery code, and for the owner first the Control switch that pauses all control. Everything goes through the
 * person's own sealed session (`useHomeApi`).
 */
import { homeBoxSettingsRows, homeBoxWords } from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxName,
  homePowers,
  homeRoleView,
} from '@whombat/client/home-box-app';
import { House } from 'lucide-react';
import { useId, useMemo } from 'react';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { useLocaleWords } from '../../i18n/words';
import hb from '../homeBox/HomeBox.module.css';
import { ControlRow } from '../homeBox/HomeBoxPage';
import { BackupsRow, SourcesRow } from '../homeBox/HomeBoxSetup';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import s from './HomePeoplePage.module.css';

/** `NHZRP 4ZBFM 2NR2L`: the part of a key's fingerprint people compare. */
function shortKey(fingerprint: string): string {
  return fingerprint.split('-').slice(0, 3).join(' ');
}

export function HomeBoxSettingsPage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return <Settings here={here} />;
}

function Settings({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const b = useLocaleWords(homeBoxWords).box;
  const w = words.settings;
  const role = here.role;
  const powers = role ? homePowers(role) : { setUp: false, decide: false };
  // The Home box's own rows are an admin's: a member never asks for them.
  const settings = useHomeBoxSettings(here.api, powers.setUp && here.state.phase === 'open');
  const rows = settings.data ? homeBoxSettingsRows(settings.data, { locale: tag }) : null;
  const version = settings.data?.homeBox.version ?? null;
  const key = shortKey(here.entry.fingerprint);
  const titleId = useId();
  const roleView = role ? homeRoleView(role, tag) : null;

  return (
    <div className={s.scroll}>
      <div className={s.page} data-home-box-settings="">
        <header>
          <h1 className={s.title}>{w.title}</h1>
        </header>
        <section className={hb.card} aria-labelledby={titleId} data-home-box-about="">
          <div className={hb.head}>
            <span className={hb.tile} aria-hidden="true">
              <Icon icon={House} size={18} />
            </span>
            <span className={hb.headText}>
              <h2 id={titleId} className={hb.headTitle}>
                {homeBoxName(here.entry)}
              </h2>
              <small className={hb.headMeta}>
                {version ? fillWords(w.aboutLine, { version, key }) : fillWords(w.aboutNoVersion, { key })}
              </small>
            </span>
          </div>
          <dl className={hb.rows}>
            {/* The owner's Control switch pauses all control on the Home box at once, first as on a Whombat's own. */}
            {powers.decide && here.state.phase === 'open' ? (
              <ControlRow api={here.api} me={here.state.you?.name ?? null} />
            ) : null}
            {role && roleView ? (
              <div className={hb.row} data-home-box-row="you">
                <dt className={hb.rowLabel}>{words.people.you}</dt>
                <dd className={hb.rowText}>
                  {fillWords(w.you, { role: words.roles.asWord[role] })}
                  <small className={hb.rowSmall}>{roleView.line}</small>
                </dd>
              </div>
            ) : null}
            {powers.setUp && rows && settings.data ? (
              <>
                <SourcesRow reads={rows.reads} readsNote={rows.readsNote} />
                <div className={hb.row} data-home-box-row="updates">
                  <dt className={hb.rowLabel}>{b.updates}</dt>
                  <dd className={hb.rowText}>{rows.updates}</dd>
                </div>
                {/* The recovery code and restoring a backup are the owner's. */}
                {powers.decide ? (
                  <BackupsRow settings={settings.data} text={rows.backups} last={rows.backupLast} />
                ) : null}
              </>
            ) : null}
          </dl>
        </section>
      </div>
    </div>
  );
}
