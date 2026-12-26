/**
 * Energy on a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/, `?view=energy`): the car's charging goal
 * and why Home can or can't reach it, comfort at home with the room left for heating and cooling, the battery reserve,
 * the price and what happened; then the existing Energy tab below it. Only what Home supplied shows: no reading, price
 * or battery is guessed, and an unknown one says so (`householdEnergyView`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import { useHomeEnergy } from '@whombat/client/home-box/react';
import { homeEnergyPricesSpoken, homeEnergySpoken, householdEnergyView } from '@whombat/client/home-box-app';
import { useHomeEnergyTariff } from '@whombat/client/home-box-app/react';
import { Car, History, RefreshCw } from 'lucide-react';
import { type ReactNode, useMemo, useRef, useState } from 'react';
import { Icon } from '../../components/Icon';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeEnergyPlan } from './HomeEnergyPlan';
import { HomeEnergyPrices } from './HomeEnergyPrices';
import s from './Household.module.css';
import {
  Announcer,
  Banner,
  Button,
  Card,
  More,
  MoreButton,
  PlaceHead,
  Row,
  Rows,
  Sheet,
  StateNotice,
  useAnnouncer,
  useHouseholdRead,
  useHouseholdWords,
  useStamp,
} from './householdParts';

export function HouseholdEnergy({
  o,
  existing,
  fallback,
}: {
  o: HomeViewOptions;
  /** The existing Energy tab, below the household's part. */
  existing: ReactNode;
  /** What shows instead on a Home box that doesn't answer the house's read. */
  fallback: ReactNode;
}) {
  const w = useHouseholdWords(o);
  const base = useHomeBase();
  const here = useHomeBoxHere();
  const homeBox = useHomeApi();
  const read = useHouseholdRead(o, { plans: true });
  const energy = useHomeEnergy(homeBox);
  const dynamic = homeEnergyPricesSpoken(here?.version);
  // A fixed tariff cannot tell us what this quarter costs.
  const tariff = useHomeEnergyTariff(here?.app ?? null, !dynamic && homeEnergySpoken(here?.version));
  const stamp = useStamp(read);
  const { said, say } = useAnnouncer();
  const titleRef = useRef<HTMLHeadingElement>(null);
  const reachRef = useRef<HTMLButtonElement>(null);
  const [facts, setFacts] = useState(false);
  // The battery only when Home reported its charge.
  const percent = energy.data?.now.battery?.percent;
  const price = dynamic ? undefined : tariff.data?.tariff;
  const asking = tariff.data === undefined && tariff.fetchStatus === 'fetching';
  const view = useMemo(() => {
    if (!read.input || read.status !== 'ready') return null;
    return householdEnergyView({
      ...read.input,
      ...(typeof percent === 'number' ? { battery: { percent } } : {}),
      ...(price !== undefined ? { tariff: price } : {}),
      tariffAsking: asking,
    });
  }, [read.input, read.status, percent, price, asking]);
  // The forecast and prices are independent of the household's goals and meter history.
  const plan =
    here && read.status !== 'lost' ? (
      <HomeEnergyPlan key={`plan-${here.box}`} here={here} locale={o.locale} />
    ) : null;
  const prices =
    here && dynamic && read.status !== 'lost' ? <HomeEnergyPrices key={here.box} here={here} o={o} /> : null;
  if (read.status === 'unknown')
    return (
      <>
        {plan}
        {prices}
        {fallback}
      </>
    );

  const retry = async () => {
    const ok = await read.retry();
    titleRef.current?.focus();
    say(ok ? w.state.fresh : w.state.error);
  };
  const reserve = view ? (
    <Card title={w.energy.reserve} data="reserve">
      <Rows rows={[view.reserve]} base={base} links={false} />
    </Card>
  ) : null;
  const charging = view?.charging ?? null;
  const empty =
    view && charging?.state === 'none' && !charging.facts.length && !view.comfort.length && !view.comfortRest;
  const blocked = charging?.state === 'blocked';
  const side =
    charging && (blocked || charging.facts.length > 0 || (charging.state === 'unknown' && read.active));

  return (
    <div className={s.root} data-household-place="energy">
      <PlaceHead title={w.nav.energy} stamp={stamp} cached={read.cached} titleRef={titleRef} />
      {view ? <Banner read={read} w={w} onRetry={retry} /> : null}
      {plan}
      {prices}
      {!view || !charging || empty ? (
        <StateNotice read={read} w={w} empty={empty ? w.empty.energy : null} onRetry={retry} />
      ) : (
        <>
          <section className={s.energy} data-household-charging={charging.state}>
            <div>
              <div className={s.kicker}>
                <Icon icon={Car} size={16} />
                {w.energy.charging}
              </div>
              <h2>{charging.headline}</h2>
              {blocked ? null : <p>{charging.detail}</p>}
            </div>
            {side ? (
              <div>
                {blocked ? (
                  <>
                    <h3>{charging.detail}</h3>
                    {charging.reasons.map((r) => (
                      <p key={r}>{r}</p>
                    ))}
                    <MoreButton buttonRef={reachRef} onClick={() => setFacts(true)}>
                      {w.act.reachGoal}
                    </MoreButton>
                  </>
                ) : (
                  <Rows rows={charging.facts} base={base} links={false} />
                )}
                {charging.state === 'unknown' && read.active ? (
                  <Button icon={RefreshCw} onClick={retry}>
                    {w.act.check}
                  </Button>
                ) : null}
              </div>
            ) : null}
          </section>
          <div className={s.columns}>
            <div className={s.column}>
              <Card title={w.energy.comfort} data="comfort">
                {view.comfort.length ? (
                  <Rows rows={view.comfort} base={base} links={false} />
                ) : view.comfortRest ? null : (
                  <p className={s.quiet}>{w.energy.noClimate}</p>
                )}
                {view.comfortRest ? (
                  <p className={s.quiet} data-household-comfort-rest="">
                    {view.comfortRest}
                  </p>
                ) : null}
                <Rows rows={[view.headroom]} base={base} links={false} />
                <More href={`${base}/routines`}>{w.act.seeGoals}</More>
              </Card>
              {dynamic ? null : reserve}
            </div>
            <div className={s.column}>
              {dynamic ? (
                reserve
              ) : (
                <Card title={w.energy.cost} data="price">
                  <h3 className={s.big} data-household-price="">
                    {view.cost.headline}
                  </h3>
                  <p>{view.cost.detail}</p>
                </Card>
              )}
              <Card title={w.energy.happened} data="happened">
                <Row
                  icon={History}
                  title={w.energy.happenedRow}
                  detail={w.energy.happenedDetail}
                  href={`${base}/activity`}
                />
              </Card>
            </div>
          </div>
        </>
      )}
      <div className={s.existing}>{existing}</div>
      <Announcer said={said} />
      {facts && charging ? (
        <Sheet
          open
          onClose={() => setFacts(false)}
          returnTo={reachRef}
          title={w.act.reachGoal}
          data="reach"
          actions={
            <Button primary onClick={() => setFacts(false)}>
              {w.act.done}
            </Button>
          }
        >
          <Rows rows={charging.facts} base={base} links={false} />
        </Sheet>
      ) : null}
    </div>
  );
}
