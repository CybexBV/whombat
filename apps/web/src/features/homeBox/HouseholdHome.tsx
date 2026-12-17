/**
 * Home on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=home`): what needs the person first,
 * with the one next step that helps, or that nothing does; then around the house with its cameras from 2.31, alarm rehearsal from 2.34 and its
 * players and screens from 2.35, what Home does next (never a preview or a proposal) and the last reply. Everything is
 * Home's own (`householdHomeView`); a read the Home box doesn't answer keeps the existing Rooms page in its place.
 */
import { Link } from '@tanstack/react-router';
import type { HomeViewOptions } from '@whombat/client/home-box';
import { type HouseholdNotice, householdHomeView } from '@whombat/client/home-box-app';
import { Armchair, ArrowRight, CircleAlert, CircleCheck, type LucideIcon, Zap } from 'lucide-react';
import { type ReactNode, useMemo, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeBase } from '../homeBoxApp/context';
import { EverydaySetupCard } from './EverydaySetup';
import { HomeAlarmHere } from './HomeAlarm';
import { HomeWorkflowsCardHere } from './HomeWorkflows';
import s from './Household.module.css';
import { HouseholdCamerasHere } from './HouseholdCameras';
import { HouseholdDriveway } from './HouseholdDriveway';
import { HouseholdMediaHere } from './HouseholdMedia';
import {
  Announcer,
  Banner,
  Card,
  householdHref,
  More,
  Notice,
  PlaceHead,
  Rows,
  StateNotice,
  useAnnouncer,
  useHouseholdRead,
  useHouseholdWords,
  useStamp,
} from './householdParts';

/** The next step's icon, by where it leads. */
function actionIcon(to: Exclude<HouseholdNotice['action'], null>['to']): LucideIcon {
  if (to.kind === 'room' || (to.kind === 'place' && to.place === 'rooms')) return Armchair;
  if (to.kind === 'place' && to.place === 'energy') return Zap;
  return ArrowRight;
}

export function HouseholdHome({ o, fallback }: { o: HomeViewOptions; fallback: ReactNode }) {
  const w = useHouseholdWords(o);
  const base = useHomeBase();
  const read = useHouseholdRead(o, { plans: true });
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const view = useMemo(
    () => (read.input && read.status === 'ready' ? householdHomeView(read.input) : null),
    [read.input, read.status],
  );
  const stamp = useStamp(read);
  // A Home box that doesn't answer the house's read keeps its existing Rooms page here.
  if (read.status === 'unknown') return <>{fallback}</>;

  const retry = async () => {
    const ok = await read.retry();
    titleRef.current?.focus();
    say(ok ? w.state.fresh : w.state.error);
  };
  const empty =
    view && !view.attention.length && !view.around.length && !view.upNext.length && !view.lastReply;
  const first = view?.attention[0] ?? null;

  return (
    <div className={s.root} data-household-place="home">
      <PlaceHead title={w.nav.home} stamp={stamp} cached={read.cached} titleRef={titleRef} />
      {view ? <Banner read={read} w={w} onRetry={retry} /> : null}
      <EverydaySetupCard o={o} />
      {!view || empty ? (
        <>
          <StateNotice read={read} w={w} empty={empty ? w.empty.home : null} onRetry={retry} />
          <HomeAlarmHere o={o} />
          <HouseholdCamerasHere o={o} />
          <HouseholdMediaHere o={o} rooms={read.input?.rooms} />
          <HomeWorkflowsCardHere o={o} />
        </>
      ) : (
        <>
          <section className={s.hero} data-household-hero={first ? first.id : 'calm'}>
            <div className={s.heroCopy}>
              <div className={cx(s.kicker, first && s.warnKicker)}>
                <Icon icon={first ? CircleAlert : CircleCheck} size={16} />
                {first ? w.home.needsYou : w.home.allGood}
              </div>
              <h2 className={s.heroTitle}>{first ? first.title : w.home.calm}</h2>
              <p>{first ? first.detail : w.home.calmDetail}</p>
              {first?.action ? (
                <div className={s.actions}>
                  <Link
                    to={householdHref(base, first.action.to) as never}
                    className={cx(s.button, s.primary)}
                    data-household-next=""
                  >
                    <Icon icon={actionIcon(first.action.to)} size={18} />
                    {first.action.label}
                  </Link>
                </div>
              ) : null}
            </div>
            <HouseholdDriveway className={s.drive} />
          </section>
          {view.attention.slice(1).map((n) => (
            <Notice
              key={n.id}
              icon={CircleAlert}
              data={n.id}
              action={
                n.action ? <More href={householdHref(base, n.action.to)}>{n.action.label}</More> : undefined
              }
            >
              <strong className={s.strong}>{n.title}</strong>
              <span className={s.small}>{n.detail}</span>
            </Notice>
          ))}
          <div className={s.columns}>
            <div className={s.column}>
              <Card
                title={w.home.around}
                extra={<More href={`${base}/rooms`}>{w.nav.rooms}</More>}
                data="around"
              >
                {view.around.length ? (
                  <Rows rows={view.around} base={base} />
                ) : (
                  <p className={s.quiet}>{w.empty.rooms}</p>
                )}
              </Card>
              <HouseholdCamerasHere o={o} />
              <HouseholdMediaHere o={o} rooms={read.input?.rooms} />
              <HomeWorkflowsCardHere o={o} />
            </div>
            <div className={s.column}>
              <HomeAlarmHere o={o} />
              <Card
                title={w.home.upNext}
                extra={<More href={`${base}/routines`}>{w.nav.routines}</More>}
                data="up-next"
              >
                {view.upNext.length ? (
                  <Rows rows={view.upNext} base={base} />
                ) : (
                  <p className={s.quiet}>{w.home.noNext}</p>
                )}
              </Card>
              <Card title={w.home.lastReply} data="last-reply">
                {view.lastReply ? (
                  <Rows rows={[view.lastReply]} base={base} />
                ) : (
                  <p className={s.quiet}>{w.home.noReply}</p>
                )}
              </Card>
            </div>
          </div>
        </>
      )}
      <Announcer said={said} />
    </div>
  );
}
