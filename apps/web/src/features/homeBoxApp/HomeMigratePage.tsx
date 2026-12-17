/**
 * Migrate from Home Assistant on a Home box (`/homebox/<key>/migrate`; Home API 2.23, its design reference
 * `docs/design-handoff/home-migrate/`): Connect, Bring in and Take over, then What still needs Home Assistant. Where it
 * stands lives on the Home box, so any owner or admin leaves it with Later and finds it there again. A member reads that
 * the move isn't theirs; a Home box below 2.23 updates itself first.
 */

import { useNavigate, useSearch } from '@tanstack/react-router';
import { type HomeViewOptions, homeBoxWords } from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import {
  homeBoxName,
  homeDiscoverySpoken,
  homeMoveMayRun,
  homeMoveMemberLine,
  homeMoveOldView,
  homeMoveScreen,
  homeMoveSpoken,
  homeMoveWords,
  type Migration,
} from '@whombat/client/home-box-app';
import { useHomeMigration, useHomePeople, useHomePlace } from '@whombat/client/home-box-app/react';
import { Home as HomeIcon, Info } from 'lucide-react';
import { useMemo } from 'react';
import { Icon } from '../../components/Icon';
import { useToast } from '../../components/Toast';
import { useWebI18n } from '../../i18n/provider';
import { type HomeBoxHere, useHomeBoxHere } from './context';
import m from './HomeMigrate.module.css';
import { Foot, Frame, Kick, type MoveCtx, type MoveSearch, Quiet, Spin } from './HomeMigrateBits';
import { BringInScreen, BroughtInScreen } from './HomeMigrateBringIn';
import { ConnectScreen } from './HomeMigrateConnect';
import old from './HomeMigrateOld.module.css';
import { StatusScreen } from './HomeMigrateStatus';
import { TakeOverScreen } from './HomeMigrateTakeOver';

export function HomeMigratePage() {
  const here = useHomeBoxHere();
  if (!here) return null;
  return <Migrate here={here} />;
}

function Migrate({ here }: { here: HomeBoxHere }) {
  const { tag } = useWebI18n();
  const toast = useToast();
  const w = useMemo(() => homeMoveWords(tag), [tag]);
  const placeSpoken = here.state.phase === 'open' && homeDiscoverySpoken(here.state.api);
  const timeZone = useHomePlace(here.app, placeSpoken).data?.timeZone;
  const o = useMemo<HomeViewOptions>(
    () => (timeZone ? { locale: tag, timeZone } : { locale: tag }),
    [tag, timeZone],
  );
  const navigate = useNavigate();
  const search = useSearch({ strict: false }) as MoveSearch;
  const home = homeBoxName(here.entry);
  const can = homeMoveMayRun(here.role);
  const spoken = homeMoveSpoken(here.version);
  const migration = useHomeMigration(here.app, can && spoken);
  const people = useHomePeople(here.app, can && spoken);
  const owner = people.data?.people.find((p) => p.role === 'owner')?.name ?? null;
  const later = () => void navigate({ to: here.base as never });
  const reading = (
    <Frame page="reading">
      <Kick text={w.kick} />
      {migration.isError ? (
        <Quiet icon={Info}>{w.failed}</Quiet>
      ) : (
        <p className={m.quiet} role="status">
          <Spin />
        </p>
      )}
    </Frame>
  );

  // Who the person is and which Home API the box speaks come with the session: until then, nothing but reading.
  if (!here.role || !here.version) return reading;
  if (!can)
    return (
      <Frame page="member">
        <Kick text={w.kick} />
        <p className={m.lead} data-home-migrate="member">
          {homeMoveMemberLine(home, o)}
        </p>
      </Frame>
    );
  if (!spoken) return <OldBox here={here} home={home} o={o} back={later} />;
  if (!migration.data) return reading;

  const mig = migration.data;
  const ctx: MoveCtx = {
    here,
    home,
    o,
    w,
    m: mig,
    owner,
    role: here.role === 'owner' ? 'owner' : 'admin',
    go: (next, replace = false) =>
      void navigate({ to: `${here.base}/migrate` as never, search: next as never, replace }),
    later,
    fail: () => toast.show(w.failed),
  };
  const screen = screenOf(mig, search);
  return (
    <Frame page={screen}>
      {screen === 'connect' ? (
        <ConnectScreen key={search.manual ? 'manual' : 'list'} ctx={ctx} manual={!!search.manual} />
      ) : screen === 'bring_in' ? (
        <BringInScreen ctx={ctx} />
      ) : screen === 'brought_in' ? (
        <BroughtInScreen ctx={ctx} />
      ) : screen === 'status' ? (
        <StatusScreen ctx={ctx} />
      ) : (
        <TakeOverScreen ctx={ctx} />
      )}
    </Frame>
  );
}

/**
 * The page the move opens on: where it stands on the Home box, or a step opened from the page itself (Back, Bring in
 * again, Open on What still needs Home Assistant). A step the move hasn't reached yet opens where it stands instead.
 */
function screenOf(mig: Migration, search: MoveSearch): ReturnType<typeof homeMoveScreen> | 'status' {
  const broughtIn = mig.takeOver !== null;
  if (search.status && broughtIn) return 'status';
  if (search.step === 'connect' || search.manual) return 'connect';
  if (search.step === 'bring_in' && mig.homeAssistant) return 'bring_in';
  if (search.step === 'brought_in' && broughtIn) return 'brought_in';
  return homeMoveScreen(mig);
}

/**
 * A Home box below 2.23: it updates itself first, and nothing needs doing. Its settings (owners and admins) add the
 * Whombat Home it runs and the update it takes.
 */
function OldBox({
  here,
  home,
  o,
  back,
}: {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  back: () => void;
}) {
  const settings = useHomeBoxSettings(here.api, here.state.phase === 'open').data;
  const u = settings?.updates;
  const v = homeMoveOldView(
    home,
    settings
      ? {
          version: settings.homeBox.version ?? null,
          key: here.entry.fingerprint.split('-').slice(0, 3).join(' '),
          ready: u?.state === 'available' && u.available ? u.available : null,
        }
      : null,
    o,
  );
  const b = homeBoxWords(o.locale).box;
  const w = homeMoveWords(o.locale);
  return (
    <Frame page="old">
      <Kick text={v.kick} />
      <div className={m.ptop}>
        <h1>{v.title}</h1>
      </div>
      <p className={m.lead}>{v.line}</p>
      <div className={m.body}>
        <section className={m.card} data-home-migrate="old">
          <div className={old.shead}>
            <span className={m.ic}>
              <Icon icon={HomeIcon} size={18} />
            </span>
            <span>
              <b>{home}</b>
              <small>{v.about}</small>
            </span>
          </div>
          {v.updates ? (
            <div className={old.srow} data-home-migrate-old-updates="">
              <b>{v.updates.label}</b>
              <div className={old.t}>
                {v.updates.line}
                <small>{u?.channel === 'beta' ? b.updatesFromBeta : b.updatesFromStable}</small>
              </div>
            </div>
          ) : null}
        </section>
        <Quiet icon={Info}>{v.nothing}</Quiet>
      </div>
      <Foot ctx={{ w, later: back }} back={back} later={false} />
    </Frame>
  );
}
