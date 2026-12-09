/**
 * A shared Home box's Settings page (docs/decisions/home.md): the Home box itself (the home's name, its version when it
 * says it, its key), the person's role there, and for those who set the home up the Home box's own rows, as Settings →
 * This Whombat → Whombat Home showed them: what it reads (with Change), its updates, and for the owner its backups and
 * recovery code, and for the owner first the Control switch that pauses all control, then the switch for the Home box's
 * own Link, with the code that adds it to their Whombat account while that waits. Everything goes through the person's
 * own sealed session (`useHomeApi`).
 */
import {
  type HomeBoxSettingsRowsView,
  homeBoxChannelChoice,
  homeBoxSettingsRows,
  homeBoxWords,
  homeRulesSpoken,
  homeUpdateChannelSpoken,
} from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import {
  fillWords,
  homeBoxAppWords,
  homeBoxName,
  homeOwnLinkView,
  homePowers,
  homeRoleView,
  ownLinkAccountLines,
} from '@whombat/client/home-box-app';
import {
  useHomeOwnLink,
  useHomeOwnLinkSet,
  useHomeUpdatesChannelSet,
} from '@whombat/client/home-box-app/react';
import { accountSiteUrl, linkPagePath } from '@whombat/client/managed';
import { ArrowUpRight, House } from 'lucide-react';
import { useEffect, useId, useMemo } from 'react';
import { ButtonLink } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { SegmentedControl } from '../../components/SegmentedControl';
import { useToast } from '../../components/Toast';
import { Toggle } from '../../components/Toggle';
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
              <ControlRow
                api={here.api}
                me={here.state.you?.name ?? null}
                rules={homeRulesSpoken(here.state.api)}
              />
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
            {/* Its own Link is the owner's: on, the Home box is reached from anywhere at its own address. */}
            {powers.decide && here.state.phase === 'open' ? <OwnLinkRows here={here} /> : null}
            {powers.setUp && rows && settings.data ? (
              <>
                <SourcesRow reads={rows.reads} readsNote={rows.readsNote} />
                {/* The owner chooses the channel (2.2); everyone else reads which it is. */}
                {powers.decide && here.state.phase === 'open' && homeUpdateChannelSpoken(here.state.api) ? (
                  <UpdatesChannelRow here={here} rows={rows} label={b.updates} />
                ) : (
                  <div className={hb.row} data-home-box-row="updates">
                    <dt className={hb.rowLabel}>{b.updates}</dt>
                    <dd className={hb.rowText}>{rows.updates}</dd>
                  </div>
                )}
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

/** How often the page asks the Home box again while its code waits to be added in the account's other tab. */
const PENDING_ASK_MS = 5_000;

/**
 * The owner's switch for the Home box's own Link: on, the Home box connects to Whombat's relay itself and gets its own
 * address, where the person's apps and their Whombats elsewhere reach it. This browser keeps what the Home box says of
 * it, so it opens the next session straight there when no Whombat carries one. While the Link waits to be added to the
 * owner's Whombat account, its code shows under it with a way to the account's Link page, which adds it there; a Home
 * box no Whombat of theirs carries gets its updates only through its own Link, so the row says so while it's off.
 */
function OwnLinkRows({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const words = useMemo(() => homeBoxAppWords(tag), [tag]);
  const toast = useToast();
  const labelId = useId();
  const read = useHomeOwnLink(here.app);
  const set = useHomeOwnLinkSet(here.app);
  const view = homeOwnLinkView(read.data, tag);
  const lines = ownLinkAccountLines(read.data, { carried: here.entry.via.length > 0, locale: tag });
  const { hub, box } = here;
  useEffect(() => {
    if (read.data) hub.heardOwnLink(box, read.data);
  }, [hub, box, read.data]);
  // The code is added in the account's own tab: ask again until the Home box says its Link no longer waits.
  const waiting = lines.pending !== null;
  const { refetch } = read;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void refetch(), PENDING_ASK_MS);
    return () => clearInterval(timer);
  }, [waiting, refetch]);
  // While the change goes, the switch stands where it was put.
  const on = set.isPending && set.variables ? set.variables.on : view.on;
  return (
    <>
      <OwnLinkSwitch
        labelId={labelId}
        view={view}
        on={on}
        getUpdates={lines.getUpdates}
        disabled={!read.data || set.isPending}
        onChange={(next) =>
          set.mutate({ on: next }, { onError: () => toast.show(words.settings.ownLinkFailed) })
        }
      />
      {lines.pending ? <PendingCode box={box} pending={lines.pending} words={words} /> : null}
    </>
  );
}

function OwnLinkSwitch({
  labelId,
  view,
  on,
  getUpdates,
  disabled,
  onChange,
}: {
  labelId: string;
  view: ReturnType<typeof homeOwnLinkView>;
  on: boolean;
  getUpdates: string | null;
  disabled: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-box-row="own-link">
      <dt id={labelId} className={hb.rowLabel}>
        {view.label}
      </dt>
      <dd className={hb.rowText} aria-live="polite">
        <b className={hb.rowLead}>{view.lead}</b> {view.text}
        {view.note ? (
          <small className={hb.rowSmall} data-home-own-link-state="">
            {view.note}
          </small>
        ) : null}
        {view.finish ? <small className={hb.rowSmall}>{view.finish}</small> : null}
        {getUpdates ? (
          <small className={cx(hb.rowSmall, s.getUpdates)} data-home-own-link-updates="">
            {getUpdates}
          </small>
        ) : null}
      </dd>
      <Toggle
        checked={on}
        disabled={disabled}
        aria-labelledby={labelId}
        onCheckedChange={onChange}
        data-home-own-link=""
      />
    </div>
  );
}

/**
 * The code that adds the Home box to the owner's Whombat account, as its screen shows it, and the account's Link page
 * with that code to add it there (in a tab of its own, so this page sees the Link connect). The page also gets the Home
 * box's key, so the account's row of it opens these pages.
 */
function PendingCode({
  box,
  pending,
  words,
}: {
  box: string;
  pending: { code: string; until: string };
  words: ReturnType<typeof homeBoxAppWords>;
}) {
  const p = words.standalone.phone;
  const hintId = useId();
  const href = accountSiteUrl(`${linkPagePath(pending.code)}&home=${encodeURIComponent(box)}`);
  return (
    <div className={hb.row} data-home-box-row="own-link-pending">
      <dt className={hb.rowLabel}>{p.pendingTitle}</dt>
      <dd className={hb.rowText} aria-live="polite">
        {p.pendingLine}
        <span className={s.linkCode} data-home-own-link-code="">
          {pending.code}
        </span>
        <small className={hb.rowSmall}>{pending.until}</small>
        <span className={s.linkCodeAdd}>
          <ButtonLink
            variant="primary"
            size="sm"
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            iconEnd={<Icon icon={ArrowUpRight} size={15} />}
            aria-describedby={hintId}
            data-home-own-link-add=""
          >
            {p.addToAccount}
          </ButtonLink>
          <small id={hintId} className={hb.rowSmall}>
            {words.standalone.web.pendingOpen}
          </small>
        </span>
      </dd>
    </div>
  );
}

/**
 * The owner's Updates row (HOM-109): how the updates stand, and the choice of channel, Production or Beta, as This
 * Whombat's own “Updates from” row offers it. Moving to Production never installs an older version.
 */
function UpdatesChannelRow({
  here,
  rows,
  label,
}: {
  here: HomeBoxHere;
  rows: HomeBoxSettingsRowsView;
  label: string;
}) {
  const { tag } = useWebI18n();
  const choice = useMemo(() => homeBoxChannelChoice({ locale: tag }), [tag]);
  const toast = useToast();
  const ids = useId();
  const set = useHomeUpdatesChannelSet(here.app);
  // While the change goes, the choice stands where it was put.
  const channel = set.isPending && set.variables ? set.variables.channel : rows.channel;
  return (
    <div className={cx(hb.row, hb.switchRow)} data-home-box-row="updates">
      <dt id={`${ids}-label`} className={hb.rowLabel}>
        {label}
      </dt>
      <dd className={hb.rowText} aria-live="polite">
        {rows.updatesState}
        <small id={`${ids}-note`} className={hb.rowSmall} data-home-channel-note="">
          {choice.note}
        </small>
      </dd>
      <SegmentedControl
        size="sm"
        role="radiogroup"
        label={choice.label}
        describedBy={`${ids}-note`}
        disabled={set.isPending}
        value={channel}
        onChange={(next) => {
          if (next === rows.channel) return;
          set.mutate(
            { channel: next },
            {
              onSuccess: (u) => toast.show(choice.switched(u.channel)),
              onError: () => toast.show(choice.failed),
            },
          );
        }}
        options={choice.options}
      />
    </div>
  );
}
