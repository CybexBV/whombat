/**
 * Home's Energy tab (docs/decisions/home.md): the flows, the battery, the Victron GX, the car charger and the Shellys.
 * A Home box from 2.8 shows its Day, Week, Month and Year of any meter instead of today's flows
 * (`HomeEnergyPeriod.tsx`), or the calm page of a home without one. From 2.37 the owner at home reviews the
 * equipment whose writes wait for a pin here (`HomeEquipmentReview.tsx`).
 */

import {
  type HomeViewOptions,
  homeChargerControls,
  homeChartScale,
  homeDay,
  homeEnergyView,
  homeList,
  homeSectionNote,
} from '@whombat/client/home-box';
import { useHomeDevice, useHomeEnergy, useHomeHistory } from '@whombat/client/home-box/react';
import { homeEnergyEmpty, homeEnergyPricesSpoken } from '@whombat/client/home-box-app';
import { useHomeEnergyPeriod } from '@whombat/client/home-box-app/react';
import { Battery, Car, Info, Plug, Sun } from 'lucide-react';
import { useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useHomeApi } from '../homeBoxApp/context';
import { HomeWeatherRow } from '../homeBoxApp/HomeConnectRows';
import { ChargerMore } from '../homeCharger/ChargerMore';
import { EnergyNowCard } from '../homeEnergy/EnergyNowCard';
import { EnergyEmpty, EnergyPeriodPart, useHomeEnergyHere } from './HomeEnergyPeriod';
import { EquipmentReviewCard } from './HomeEquipmentReview';
import { useHomeSectionNoteRules } from './HomeRules';
import styles from './HomeSection.module.css';
import { useHomeControls, ValueControlRow } from './homeControls';
import {
  type ChartLine,
  DayChart,
  HomeLink,
  Legend,
  Problem,
  problemText,
  ShadowLine,
  Tiles,
  type Words,
} from './homeParts';

/* Energy ------------------------------------------------------------------------------------------------------- */

export function EnergyTab({ o, w }: { o: HomeViewOptions; w: Words }) {
  const homeBox = useHomeApi();
  const q = useHomeEnergy(homeBox);
  const [allVictron, setAllVictron] = useState(false);
  const { ctx } = useHomeControls();
  const noteRules = useHomeSectionNoteRules();
  const e = q.data;
  // From 2.8 the period's bars stand where today's flows were; the first period read also says whether the home has
  // any meter at all.
  const periods = useHomeEnergyHere();
  const firstPeriod = useHomeEnergyPeriod(
    periods?.app ?? null,
    { period: 'day', day: homeDay(o) },
    periods !== null,
  );
  // The rooms the Victron GX and the car charger hang in, from their own pages, as the design writes them.
  const victron = useHomeDevice(homeBox, e?.victron?.device ?? null);
  const charger = useHomeDevice(homeBox, e?.charger?.device ?? null);
  const ids = e ? [e.chart.using, e.chart.sun].filter((v): v is string => v !== null) : [];
  const flows = useHomeHistory(homeBox, ids.length && !periods ? { values: ids, day: homeDay(o) } : null);
  const battery = useHomeHistory(
    homeBox,
    e?.chart.battery ? { values: [e.chart.battery], day: homeDay(o) } : null,
  );
  if (q.isError) return <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />;
  if (!e) return null;
  if (periods && firstPeriod.data && homeEnergyEmpty(firstPeriod.data))
    return (
      <>
        <EnergyEmpty here={periods.here} o={o} />
        <EquipmentReviewCard o={o} />
      </>
    );
  const view = homeEnergyView(
    e,
    { victron: victron.data?.device.roomName ?? null, charger: charger.data?.device.roomName ?? null },
    o,
    ctx,
  );
  // Once Home runs every automation itself, Home Assistant no longer acts here and the note goes.
  const switchNote = ctx.switching ? homeSectionNote(true, { ...o, rules: noteRules }) : null;
  // The car charger's controls come from its own page, which says what it may be set to.
  const chargerControls = charger.data ? homeChargerControls(charger.data, ctx, o) : [];
  const victronRows = view.victron ? (allVictron ? view.victron.rows : view.victron.rows.slice(0, 5)) : [];
  const flowLines: ChartLine[] = flows.data
    ? flows.data.series.flatMap((s) => {
        const isSun = s.value === e.chart.sun;
        const kw = s.home.map((v) => (v === null ? null : s.unit === 'W' ? v / 1000 : v));
        return [
          {
            key: s.value,
            name: isSun ? w.energy.legendSun : w.energy.legendUsing,
            color: isSun ? 'var(--chart2)' : 'var(--chart1)',
            values: kw,
            ...(isSun ? { area: true } : {}),
          },
        ];
      })
    : [];
  return (
    <>
      {!periods || e.victron ? <Tiles tiles={view.tiles} icons={{ sun: Sun }} /> : null}
      <EnergyNowCard o={o} />
      <HomeWeatherRow />
      {periods ? (
        <EnergyPeriodPart
          app={periods.app}
          admin={periods.admin}
          prices={homeEnergyPricesSpoken(periods.here.version)}
          o={o}
          w={w}
        />
      ) : null}
      {periods ? null : (
        <section className={styles.card}>
          <div className={styles.ch}>
            <div className={styles.chText}>
              <h3>{w.energy.chartTitle}</h3>
              <small>{view.chartNote}</small>
            </div>
            <Legend
              items={[
                { name: w.energy.legendUsing, color: 'var(--chart1)' },
                { name: w.energy.legendSun, color: 'var(--chart2)' },
              ]}
            />
          </div>
          {flows.data && flowLines.length ? (
            <DayChart
              history={flows.data}
              lines={flowLines}
              unit="kW"
              label={`${w.energy.chartTitle}: ${homeList(
                flowLines.map((l) => l.name),
                o.locale,
              )}`}
              scale={homeChartScale(
                flowLines.flatMap((l) => l.values),
                0,
              )}
              o={o}
            />
          ) : null}
        </section>
      )}
      <div className={styles.two}>
        <div className={styles.stack}>
          {e.chart.battery ? (
            <section className={styles.card}>
              <div className={styles.ch}>
                <div className={styles.chText}>
                  <h3>{w.energy.batteryDay}</h3>
                  {view.batteryLowest ? <small>{view.batteryLowest}</small> : null}
                </div>
              </div>
              {battery.data ? (
                <DayChart
                  history={battery.data}
                  lines={[
                    {
                      key: 'battery',
                      name: w.energy.battery,
                      color: 'var(--chart3)',
                      values: battery.data.series[0]?.home ?? [],
                      area: true,
                    },
                  ]}
                  unit="%"
                  label={w.energy.batteryDay}
                  height={190}
                  scale={{ min: 0, max: 100, ticks: [0, 50, 100] }}
                  o={o}
                />
              ) : null}
            </section>
          ) : null}
          {view.victron ? (
            <section className={styles.card}>
              <div className={styles.ch}>
                <span className={styles.ic} aria-hidden="true">
                  <Icon icon={Battery} size={18} />
                </span>
                <div className={styles.chText}>
                  <h3>{w.energy.victronTitle}</h3>
                  <small>{view.victron.sub}</small>
                </div>
                {view.victron.rows.length > 5 ? (
                  <div className={styles.chEnd}>
                    <button
                      type="button"
                      className={cx(styles.btn, styles.small, styles.ghost)}
                      aria-expanded={allVictron}
                      onClick={() => setAllVictron((v) => !v)}
                    >
                      {allVictron
                        ? w.energy.fewerValues
                        : w.energy.allValues.replace('{count}', String(view.victron.rows.length))}
                    </button>
                  </div>
                ) : null}
              </div>
              {victronRows.map((r, i) => (
                <div key={r.id} className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}>
                  <div className={styles.tx}>
                    <b>{r.name}</b>
                    {r.differs ? <small className={styles.warnText}>{r.differs}</small> : null}
                  </div>
                  <div className={styles.val} data-home-value={r.id}>
                    {r.value}
                  </div>
                </div>
              ))}
              {view.victron.controls.map((r, i) => (
                <ValueControlRow key={r.id} row={r} first={i === 0 && victronRows.length === 0} />
              ))}
            </section>
          ) : null}
        </div>
        <div className={styles.stack}>
          {view.charger ? (
            <section className={styles.card}>
              <div className={styles.ch}>
                <span className={styles.ic} aria-hidden="true">
                  <Icon icon={Car} size={18} />
                </span>
                <div className={styles.chText}>
                  <h3>{w.energy.chargerTitle}</h3>
                  <small>{view.charger.sub}</small>
                </div>
                <div className={styles.chEnd}>
                  <span className={cx(styles.chip, styles.chipPlain)}>{view.charger.chip}</span>
                </div>
              </div>
              {chargerControls.length ? (
                chargerControls.map((r, i) =>
                  r.control.kind === 'switch' ? (
                    // Charging on and off says it as the card does: charging or not, the last charge, the watts.
                    <ValueControlRow
                      key={r.id}
                      row={r}
                      first={i === 0}
                      sub={view.charger?.last ?? null}
                      value={view.charger?.line ?? null}
                      valueSub={view.charger?.watts ?? null}
                    />
                  ) : (
                    <ValueControlRow key={r.id} row={r} first={i === 0} />
                  ),
                )
              ) : (
                <div className={cx(styles.lr, styles.plainName, styles.first)}>
                  <div className={styles.tx}>
                    <b>{view.charger.line}</b>
                    {view.charger.last ? <small>{view.charger.last}</small> : null}
                  </div>
                  <div className={styles.val}>{view.charger.watts}</div>
                </div>
              )}
              <ChargerMore o={o} />
            </section>
          ) : null}
          {view.shellys.rows.length ? (
            <section className={styles.card}>
              <div className={styles.ch}>
                <span className={styles.ic} aria-hidden="true">
                  <Icon icon={Plug} size={18} />
                </span>
                <div className={styles.chText}>
                  <h3>{w.energy.shellysTitle}</h3>
                  <small>{view.shellys.sub}</small>
                </div>
              </div>
              {view.shellys.rows.map((r, i) => (
                <HomeLink
                  key={r.id}
                  target={{ kind: 'device', device: r.id }}
                  className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}
                >
                  <div className={styles.tx}>
                    <b>{r.name}</b>
                    {r.room ? <small>{r.room}</small> : null}
                  </div>
                  <div className={cx(styles.val, r.off && styles.off)} data-home-value={r.id}>
                    {r.watts}
                  </div>
                </HomeLink>
              ))}
            </section>
          ) : null}
        </div>
      </div>
      <EquipmentReviewCard o={o} />
      <ShadowLine text={view.readGently} icon={Info} />
      {switchNote ? <ShadowLine text={switchNote} icon={Info} /> : null}
    </>
  );
}
