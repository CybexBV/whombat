/** Home's Devices tab and a device's page (docs/decisions/home.md): filters, the table, a device's values and day. */

import { keepPreviousData, useQueries } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import {
  type DevicesList,
  type History,
  type HomeBoxApi,
  HomeBoxError,
  type HomeTarget,
  type HomeViewOptions,
  homeDay,
  homeDevicePageView,
  homeHeaderView,
  homeList,
  type Maker,
  type PairedBox,
} from '@whombat/client/home-box';
import { homeBoxQueryKey, useHomeDevice, useHomeHistory } from '@whombat/client/home-box/react';
import {
  everydayDeviceHeader,
  type HistoryRange,
  homeAccessSpoken,
  homeChannelSetupOffered,
  homeChannelsWords,
  homeDevicesListView,
  homeDiscoverySpoken,
  homeDiscoveryWords,
  homePowers,
  isAccessKind,
} from '@whombat/client/home-box-app';
import { Cable, GitCompareArrows, Radar, Search, SlidersHorizontal } from 'lucide-react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { useWebI18n } from '../../i18n/provider';
import { pressWhenSeen } from '../../lib/pressWhenSeen';
import { AccessDevice, AccessPartOf } from '../homeAccess/AccessDevice';
import { DeviceGuide } from '../homeBoxApp/connect/DeviceGuide';
import { useHomeApi, useHomeBase, useHomeBoxHere } from '../homeBoxApp/context';
import { HomeAsk } from '../homeBoxApp/HomeQuestion';
import { DeviceVoiceCard, homeVoiceShown } from '../homeBoxApp/HomeVoice';
import { EverydayDeviceNow, EverydayDeviceRepair } from './EverydayDevice';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeButtonCard } from './HomeButtonCard';
import { HistoryRanges, RangeHistoryCard, useHomeEnergyHere } from './HomeEnergyPeriod';
import { HealthLine, HealthMark } from './HomeHealth';
import { DeviceManageCard } from './HomeManage';
import styles from './HomeSection.module.css';
import { useHomeControls, ValueControlRow } from './homeControls';
import {
  BackLink,
  beside,
  type ChartLine,
  chartColor,
  DayChart,
  type HomeDevicesSearch,
  HomeLink,
  headDot,
  Legend,
  Problem,
  problemText,
  Template,
  Tiles,
  useHomeGo,
  type Words,
} from './homeParts';

/* Devices ------------------------------------------------------------------------------------------------------ */

/** Combine loaded device pages into one list: the first page's counts, deduplicated rows, and the last page's next cursor. */
function mergeDevicePages(pages: readonly (DevicesList | undefined)[]): DevicesList | null {
  const first = pages[0];
  if (!first) return null;
  const read: DevicesList[] = [];
  for (const page of pages) {
    if (!page) break;
    read.push(page);
  }
  const seen = new Set<string>();
  const rows = read.flatMap((p) => p.rows).filter((r) => !seen.has(r.id) && !!seen.add(r.id));
  return { ...first, rows, next: read[read.length - 1]?.next ?? null };
}

export function DevicesTab({
  o,
  w,
  search,
  onSearch,
  values,
}: {
  o: HomeViewOptions;
  w: Words;
  search: HomeDevicesSearch;
  onSearch: (next: HomeDevicesSearch) => void;
  values: number | null;
}) {
  const { t } = useWebI18n();
  const homeBox = useHomeApi();
  const here = useHomeBoxHere();
  const base = useHomeBase();
  const canDiscover =
    here !== null &&
    homePowers(here.role ?? 'member').setUp &&
    here.state.phase === 'open' &&
    homeDiscoverySpoken(here.state.api);
  const dw = homeDiscoveryWords(o.locale);
  // The owner's channels and local MQTT and ESPHome devices (2.25): the way in even while the session is down, where
  // the page says what it last read and that choosing waits for home.
  const canSetUp = here !== null && homeChannelSetupOffered(here.version, here.role);
  const cw = homeChannelsWords(o.locale);
  const [typed, setTyped] = useState(search.find ?? '');
  const prevFindRef = useRef(search.find ?? '');
  const searchRef = useRef(search);
  searchRef.current = search;
  const onSearchRef = useRef(onSearch);
  onSearchRef.current = onSearch;
  // Sync external URL changes (Back/Forward, link navigation) into the box without letting the debounce overwrite them.
  useEffect(() => {
    const incoming = search.find ?? '';
    if (incoming !== prevFindRef.current) {
      prevFindRef.current = incoming;
      setTyped(incoming);
    }
  }, [search.find]);
  // The box is asked once typing pauses, not at every letter.
  useEffect(() => {
    const trimmed = typed.trim();
    if ((searchRef.current.find ?? '') === trimmed) return;
    const timer = setTimeout(() => {
      prevFindRef.current = trimmed;
      onSearchRef.current({ ...searchRef.current, find: trimmed || undefined });
    }, 250);
    return () => clearTimeout(timer);
  }, [typed]);
  const baseInput = {
    ...(search.maker ? { maker: search.maker } : {}),
    ...(search.differs ? { differs: true } : {}),
    ...(search.find ? { find: search.find } : {}),
    limit: 200,
  };
  // Reset cursor paging whenever the filter or search query changes.
  const asked = JSON.stringify(baseInput);
  const [paging, setPaging] = useState<{ asked: string; after: string[] }>({ asked, after: [] });
  const after = paging.asked === asked ? paging.after : [];
  const pages = useQueries({
    queries: [null, ...after].map((cursor) => {
      const input = { ...baseInput, ...(cursor ? { after: cursor } : {}) };
      return {
        queryKey: homeBoxQueryKey('devices', input as Record<string, unknown>),
        queryFn: () => (homeBox as HomeBoxApi).call('devices', input),
        enabled: homeBox !== null,
        placeholderData: keepPreviousData,
        retry: (count: number, error: unknown) => !(error instanceof HomeBoxError) && count < 1,
        staleTime: 60_000,
      };
    }),
  });
  const first = pages[0];
  const list = mergeDevicePages(pages.map((p) => p.data));
  const filter = search.differs
    ? ({ kind: 'differs' } as const)
    : search.maker
      ? ({ kind: 'maker', maker: search.maker } as const)
      : ({ kind: 'all' } as const);
  const view = list ? homeDevicesListView(list, filter, values, o) : null;
  const more = list?.next ?? null;
  const loadingMore = pages.some((p) => p.isFetching && !p.data);
  const choose = (next: (typeof filter)['kind'], maker?: Maker) =>
    onSearch({
      ...(search.find ? { find: search.find } : {}),
      ...(next === 'maker' && maker ? { maker } : {}),
      ...(next === 'differs' ? { differs: true } : {}),
    });

  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a group of filter buttons and a search box, not a fieldset of a form */}
      <div className={styles.filters} role="group" aria-label={w.devices.filters}>
        {(view?.chips ?? []).map((c) => (
          <button
            key={c.id}
            type="button"
            className={styles.filter}
            aria-pressed={c.pressed}
            onClick={() => choose(c.filter.kind, c.filter.kind === 'maker' ? c.filter.maker : undefined)}
          >
            {c.filter.kind === 'maker' ? <HomeBrandMark maker={c.filter.maker} size={14} /> : null}
            {c.label}
            <small className={c.warn ? styles.filterWarn : undefined}>{c.count}</small>
          </button>
        ))}
        {canDiscover ? (
          <Link
            to={`${base}/connectors` as never}
            state={{ addHomeDevice: true }}
            className={styles.filter}
            data-home-devices-discover=""
          >
            <Icon icon={Radar} size={14} />
            {dw.addDevices}
          </Link>
        ) : null}
        {canSetUp ? (
          <Link to={`${base}/channels` as never} className={styles.filter} data-home-devices-channels="">
            <Icon icon={Cable} size={14} />
            {cw.entry.open}
          </Link>
        ) : null}
        <label className={styles.searchbox}>
          <Icon icon={Search} size={16} />
          <input
            type="search"
            value={typed}
            placeholder={w.devices.findPlaceholder}
            aria-label={w.devices.find}
            onChange={(e) => setTyped(e.target.value)}
          />
        </label>
      </div>
      {first?.isError ? (
        <Problem w={w} text={problemText(first.error, w, o)} onRetry={() => void first.refetch()} />
      ) : view && list ? (
        <section className={styles.card}>
          {view.rows.length === 0 ? (
            <div className={styles.notice}>
              <span>{w.devices.empty}</span>
            </div>
          ) : (
            <>
              <table className={cx(styles.tbl, styles.table)}>
                <thead>
                  <tr>
                    <th>{w.devices.colDevice}</th>
                    <th>{w.devices.colRoom}</th>
                    <th>{w.devices.colKind}</th>
                    <th>{w.devices.colWhere}</th>
                    <th className={styles.num}>{w.devices.colNow}</th>
                    {view.compared ? <th>{w.devices.colHa}</th> : null}
                  </tr>
                </thead>
                <tbody>
                  {view.rows.map((row) => {
                    return (
                      <tr key={row.id}>
                        <td className={styles.nm}>
                          <HomeLink target={row.to}>{row.name}</HomeLink>
                          <HealthMark mark={row.health} />
                        </td>
                        <td>{row.room}</td>
                        <td className={styles.muted}>{row.kind}</td>
                        <td className={styles.srcc}>{row.where}</td>
                        <td className={styles.num} data-home-value={row.id}>
                          {row.now}
                        </td>
                        {view.compared ? (
                          <td>
                            <span className={cx(styles.cmp, row.compare.tone === 'warn' && styles.cmpWarn)}>
                              <span
                                className={cx(
                                  styles.st,
                                  row.compare.tone === 'ok'
                                    ? styles.stOk
                                    : row.compare.tone === 'warn'
                                      ? styles.stWarn
                                      : styles.stOff,
                                )}
                                aria-hidden="true"
                              />
                              {row.compare.label}
                            </span>
                          </td>
                        ) : null}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <div className={styles.rowsList}>
                {view.rows.map((row, i) => (
                  <HomeLink key={row.id} target={row.to} className={cx(styles.lr, i === 0 && styles.first)}>
                    <div className={styles.tx}>
                      <b>
                        {row.name} <span className={cx(styles.muted, styles.off)}>· {row.room}</span>
                      </b>
                      <small>
                        <span className={styles.mono}>{row.where}</span>
                        {view.compared ? ` · ${row.compare.label}` : null}
                      </small>
                    </div>
                    <div className={styles.val}>
                      {row.now}
                      {row.compare.tone === 'warn' ? (
                        <small className={styles.warnText}>{row.compare.label}</small>
                      ) : null}
                      <HealthMark mark={row.health} place="under" />
                    </div>
                  </HomeLink>
                ))}
              </div>
            </>
          )}
          <div className={styles.tfoot}>
            <span>{view.showing}</span>
            {view.values ? <span>{view.values}</span> : null}
          </div>
          {more ? (
            <div className={styles.tfoot}>
              <button
                ref={pressWhenSeen}
                type="button"
                className={cx(styles.btn, styles.small)}
                disabled={loadingMore}
                onClick={() => setPaging({ asked, after: [...after, more] })}
              >
                {t('common.showMore')}
              </button>
            </div>
          ) : null}
        </section>
      ) : null}
    </>
  );
}

/* A device ----------------------------------------------------------------------------------------------------- */

export function DevicePageView({
  device,
  box,
  o,
  w,
  banner,
}: {
  device: string;
  box: PairedBox;
  o: HomeViewOptions;
  w: Words;
  banner: ReactNode;
}) {
  const homeBox = useHomeApi();
  const here = useHomeBoxHere();
  const q = useHomeDevice(homeBox, device);
  const { ctx } = useHomeControls();
  const view = q.data ? homeDevicePageView(q.data, o, ctx) : null;
  const go = useHomeGo();
  // A gate, garage door or lock has a page of its own: its bare values stay out of the way.
  const door = isAccessKind(q.data?.device.kind) && homeAccessSpoken(here?.version);
  const room = q.data?.device.room ?? null;
  const roomName = q.data?.device.roomName ?? null;
  const back: { target: HomeTarget; label: string } =
    room && roomName
      ? { target: { kind: 'room', room }, label: roomName }
      : { target: { kind: 'tab', tab: 'devices' }, label: w.section.backToDevices };
  const history = useHomeHistory(
    homeBox,
    view?.chart.length ? { values: view.chart.map((c) => c.id), day: homeDay(o) } : null,
  );
  // From 2.8 a value's chart also reaches back a week, a month or a year.
  const ranged = useHomeEnergyHere();
  const [range, setRange] = useState<HistoryRange>('day');
  // The Home box's “Live”, unless the device itself isn't answering it.
  const head = everydayDeviceHeader(
    homeHeaderView(box, null, o, here?.state.phase === 'connecting'),
    q.data?.health ?? q.data?.device.health,
    o,
  );
  return (
    <>
      <BackLink target={back.target} label={back.label} />
      <div className={styles.top}>
        <h1 className={cx(styles.title, styles.titleSmall)}>{view?.name ?? ' '}</h1>
        {view ? <HomeAsk start={{ kind: 'device', device }} /> : null}
        {view?.chip ? (
          <div className={styles.acts}>
            <span className={cx(styles.chip, view.chip.tone === 'ok' ? styles.chipOk : styles.chipWarn)}>
              <span
                className={cx(styles.st, view.chip.tone === 'ok' ? styles.stOk : styles.stWarn)}
                aria-hidden="true"
              />
              {view.chip.label}
            </span>
          </div>
        ) : null}
      </div>
      <p className={styles.sub}>
        {view ? (
          <>
            {view.place ? <span>{view.place}</span> : null}
            <span className={styles.makerWord}>
              <HomeBrandMark
                brand={view.brand}
                maker={view.makerKey}
                called={`${q.data?.device.where ?? ''} ${view.name}`}
                size={14}
              />{' '}
              {view.maker}
            </span>
          </>
        ) : null}
        <span className={styles.live} data-home-device-live={head.tone}>
          <span className={cx(styles.st, headDot(head.tone))} aria-hidden="true" />
          {head.live}
        </span>
      </p>
      <div className={styles.body}>
        {banner}
        {q.isError ? (
          <Problem w={w} text={problemText(q.error, w, o)} onRetry={() => void q.refetch()} />
        ) : view && q.data ? (
          <>
            <HealthLine health={q.data.health ?? q.data.device.health} o={o} />
            <EverydayDeviceRepair
              page={q.data}
              o={o}
              onCheckAgain={() => void q.refetch()}
              checking={q.isFetching}
            />
            {door ? (
              <AccessDevice device={device} onGone={() => go({ kind: 'tab', tab: 'devices' })} />
            ) : null}
            <AccessPartOf device={q.data.device} />
            {!door && view.tiles.length > 0 && view.tiles.length <= 5 ? <Tiles tiles={view.tiles} /> : null}
            {!door && view.tiles.length > 5 ? (
              <section className={styles.card}>
                {view.tiles.map((t, i) => (
                  <div key={t.id} className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}>
                    <div className={styles.tx}>
                      <b>{t.label}</b>
                    </div>
                    <div className={styles.val} data-home-value={t.id}>
                      {t.figure.value}
                      {t.figure.unit ? ` ${t.figure.unit}` : ''}
                    </div>
                  </div>
                ))}
              </section>
            ) : null}
            <HomeButtonCard device={q.data.device.id} />
            {view.setItHere?.rows.length ? (
              <section className={styles.card} data-home-set-it-here="">
                <div className={styles.ch}>
                  <span className={styles.ic} aria-hidden="true">
                    <Icon icon={SlidersHorizontal} size={18} />
                  </span>
                  <div className={styles.chText}>
                    <h3>{view.setItHere.title}</h3>
                    <small>{view.setItHere.sub}</small>
                  </div>
                </div>
                {view.setItHere.rows.map((r, i) => (
                  <ValueControlRow key={r.id} row={r} first={i === 0} />
                ))}
              </section>
            ) : null}
            {view.columns.length ? (
              <div className={view.columns.length >= 3 ? styles.three : styles.two}>
                {view.columns.map((column, c) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: the columns are fixed
                  <div key={c} className={styles.stack}>
                    {column.map((g) => (
                      <section key={g.group} className={styles.card}>
                        <div className={styles.ch}>
                          <div className={styles.chText}>
                            <h3>{g.title}</h3>
                          </div>
                          <div className={styles.chEnd}>
                            <span>{g.count}</span>
                          </div>
                        </div>
                        {g.rows.map((r, i) => (
                          <div
                            key={r.id}
                            className={cx(styles.lr, styles.plainName, i === 0 && styles.first)}
                          >
                            <div className={styles.tx}>
                              <b>{r.name}</b>
                              {r.differs ? <small className={styles.warnText}>{r.differs}</small> : null}
                            </div>
                            <div
                              className={cx(styles.val, r.differs && styles.warnText)}
                              data-home-value={r.id}
                            >
                              {r.value}
                            </div>
                          </div>
                        ))}
                      </section>
                    ))}
                  </div>
                ))}
              </div>
            ) : null}
            {door ? null : (
              <EverydayDeviceNow
                page={q.data}
                history={history.data}
                savedAt={q.dataUpdatedAt > 1 ? q.dataUpdatedAt : null}
                o={o}
              />
            )}
            {view.chart.length && ranged && range !== 'day' ? (
              <RangeHistoryCard app={ranged.app} values={view.chart} range={range} onRange={setRange} o={o} />
            ) : view.chart.length && history.data ? (
              <section className={styles.card}>
                <div className={styles.ch}>
                  <div className={styles.chText}>
                    <h3>
                      {w.device.todayChart.replace(
                        '{name}',
                        homeList(
                          view.chart.map((c) => c.name),
                          o.locale,
                        ),
                      )}
                    </h3>
                    {beside(history.data) ? <small>{w.device.chartNote}</small> : null}
                  </div>
                  {ranged ? (
                    <div className={styles.chEnd}>
                      <HistoryRanges value={range} onChange={setRange} o={o} />
                    </div>
                  ) : null}
                  <Legend
                    items={
                      beside(history.data)
                        ? [
                            { name: w.device.chartHome, color: 'var(--chart1)' },
                            { name: w.device.chartHa, color: 'var(--mut)', dash: true },
                          ]
                        : view.chart.map((c, i) => ({ name: c.name, color: chartColor(i) }))
                    }
                  />
                </div>
                <DeviceChart history={history.data} names={view.chart} o={o} w={w} />
              </section>
            ) : null}
            <div className={styles.two}>
              <section className={styles.card}>
                <div className={styles.ch}>
                  <span className={styles.ic} aria-hidden="true">
                    <Icon icon={Cable} size={18} />
                  </span>
                  <div className={styles.chText}>
                    <h3>{w.device.whereTitle}</h3>
                    <small>{view.source.subtitle}</small>
                  </div>
                </div>
                {view.source.groups.length ? (
                  <>
                    <table className={styles.tbl}>
                      <thead>
                        <tr>
                          <th>{w.device.colValue}</th>
                          <th>{w.device.colGroupAddress}</th>
                          <th className={styles.hidePhone}>{w.device.colType}</th>
                          <th className={styles.num}>{w.device.colNow}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {view.source.groups.map((g) => (
                          <tr key={`${g.address}-${g.value}`}>
                            <td>
                              {g.value}
                              {g.sends ? <span className={styles.sends}>{view.source.sendsWord}</span> : null}
                            </td>
                            <td className={styles.srcc}>{g.address}</td>
                            <td className={cx(styles.srcc, styles.hidePhone)}>{g.type}</td>
                            <td className={styles.num}>{g.now}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                    <div className={styles.tfoot}>
                      <span>{view.source.note}</span>
                    </div>
                  </>
                ) : (
                  <div className={styles.pad}>
                    <p className={styles.txt}>{view.source.note}</p>
                  </div>
                )}
              </section>
              {view.comparison ? (
                <section className={styles.card}>
                  <div className={styles.ch}>
                    <span className={styles.ic} aria-hidden="true">
                      <Icon icon={GitCompareArrows} size={18} />
                    </span>
                    <div className={styles.chText}>
                      <h3>{w.device.comparedTitle}</h3>
                      <small>
                        <Template
                          text={w.device.comparedSubtitle}
                          name="entities"
                          value={<span className={styles.mono}>{view.comparison.entities}</span>}
                        />
                      </small>
                    </div>
                  </div>
                  <div className={cx(styles.lr, styles.first)}>
                    <div className={styles.tx}>
                      <b>{view.comparison.now.text}</b>
                    </div>
                    <span
                      className={cx(styles.st, view.comparison.now.ok ? styles.stOk : styles.stWarn)}
                      aria-hidden="true"
                    />
                  </div>
                  <div className={styles.lr}>
                    <div className={styles.tx}>
                      <b>{view.comparison.week.text}</b>
                      <small>{view.comparison.week.since}</small>
                    </div>
                  </div>
                </section>
              ) : null}
            </div>
            <DeviceManageCard
              deviceId={q.data.device.id}
              initialName={q.data.device.name}
              initialKind={q.data.device.kind}
              initialRoom={q.data.device.room}
            />
            {/* No assistant ever opens, closes or locks one. */}
            {here && !door && !q.data.device.partOf ? (
              <DeviceGuide here={here} device={q.data.device.id} locale={o.locale} />
            ) : null}
            {homeVoiceShown(here) && !door && !q.data.device.partOf ? (
              <DeviceVoiceCard here={here} device={q.data.device} o={o} />
            ) : null}
          </>
        ) : null}
      </div>
    </>
  );
}

export function DeviceChart({
  history,
  names,
  o,
  w,
}: {
  history: History;
  names: readonly { id: string; name: string }[];
  o: HomeViewOptions;
  w: Words;
}) {
  const first = history.series[0];
  if (!first) return null;
  // One value: Home's line with Home Assistant's dashed beside it. More: one line each, in the chart colours.
  const lines: ChartLine[] = beside(history)
    ? [
        { key: 'home', name: w.device.chartHome, color: 'var(--chart1)', values: first.home },
        ...(first.homeAssistant
          ? [
              {
                key: 'ha',
                name: w.device.chartHa,
                color: 'var(--mut)',
                dash: true,
                values: first.homeAssistant,
              },
            ]
          : []),
      ]
    : history.series.map((s, i) => ({
        key: s.value,
        name: names.find((n) => n.id === s.value)?.name ?? s.value,
        color: chartColor(i),
        values: s.home,
      }));
  return (
    <DayChart
      history={history}
      lines={lines}
      unit={first.unit}
      label={w.device.todayChart.replace('{name}', names.map((n) => n.name).join(', '))}
      o={o}
    />
  );
}
