import { Link } from '@tanstack/react-router';
import { type DeviceRow, type HomeViewOptions, homeDevicePageView } from '@whombat/client/home-box';
import { useHomeBoxStatus, useHomeDevice, useHomeOverview } from '@whombat/client/home-box/react';
import {
  type ConnectorDirectoryAction,
  type ConnectorDirectoryFamily,
  connectorDeviceInfo,
  connectorDirectoryWords,
  connectorGroupings,
  deviceIssue,
} from '@whombat/client/home-box-app';
import { type ConnectorInventory, useConnectorUsage } from '@whombat/client/home-box-app/react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Layers,
  type LucideIcon,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { HomeBrandMark } from '../homeBox/HomeBrandMark';
import { DeviceManageCard } from '../homeBox/HomeManage';
import hs from '../homeBox/Household.module.css';
import { HomeControlsProvider, useHomeControls, ValueControlRow } from '../homeBox/homeControls';
import { homePath } from '../homeBox/homeParts';
import type { HomeBoxHere } from './context';
import s from './HomeConnectors.module.css';
import frame from './HomePeoplePage.module.css';
import settings from './HomeSettingsDirectory.module.css';

type Props = {
  pending: ReactNode;
  choose: (action: ConnectorDirectoryAction, f: ConnectorDirectoryFamily) => void;
  inventory: ConnectorInventory;
  here: HomeBoxHere;
  o: HomeViewOptions;
  open: (f: ConnectorDirectoryFamily) => void;
};
function Fold({
  title,
  icon,
  children,
  open,
  toggle,
  alert = false,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
  open?: boolean;
  toggle?: (value: boolean) => void;
  alert?: boolean;
}) {
  const [local, set] = useState(false);
  const expanded = open ?? local;
  return (
    <section className={cx(settings.list, alert && s.issue)}>
      <button
        type="button"
        className={s.fold}
        aria-expanded={expanded}
        onClick={() => (toggle ?? set)(!expanded)}
      >
        <Icon icon={icon} size={18} />
        <span>{title}</span>
        <Icon icon={expanded ? ChevronDown : ChevronRight} size={16} />
      </button>
      {expanded && <div className={s.foldBody}>{children}</div>}
    </section>
  );
}

function Fields({ rows }: { rows: [string, string][] }) {
  return (
    <dl className={s.fields}>
      {rows.map(([label, value], index) => (
        <div key={label + String(index)}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}
function Usage({ here, o, device }: { here: HomeBoxHere; o: HomeViewOptions; device: string }) {
  const w = connectorDirectoryWords(o.locale);
  const q = useConnectorUsage(here, device, o.locale);
  return (
    <>
      {!!q.data.length && <Fields rows={q.data.map((l) => [l.name, l.type])} />}
      {q.isError ? (
        <p role="alert">{w.inventory.usageFailed}</p>
      ) : q.loading ? (
        <p role="status">{w.access.loading}</p>
      ) : !q.data.length ? (
        <p>{w.inventory.usageEmpty}</p>
      ) : null}
    </>
  );
}
interface One {
  here: HomeBoxHere;
  o: HomeViewOptions;
  id: string;
  /** "Change address", where the box can move this device. */
  move: { label: string; run: () => void } | null;
}
function Inspect({ here, o, id, move }: One) {
  const w = connectorDirectoryWords(o.locale),
    a = w.inventory;
  const q = useHomeDevice(here.api, id);
  const { ctx } = useHomeControls();
  if (q.isError)
    return (
      <button type="button" className={hs.button} onClick={() => void q.refetch()}>
        {a.failedDevices} {w.refresh}
      </button>
    );
  if (!q.data || q.data.device.id !== id) return <p role="status">{w.access.loading}</p>;
  const page = q.data,
    d = page.device;
  const view = homeDevicePageView(page, o, ctx);
  const info = connectorDeviceInfo(page, o);
  const controls = info.unavailable ? [] : (view.setItHere?.rows ?? []);
  const readings = info.readings.filter((v) => !controls.some((c) => c.id === v.id));
  return (
    <>
      <header className={s.header}>
        <div>
          <h1 tabIndex={-1} className={frame.title}>
            {d.name}
          </h1>
          <p className={frame.lead}>{info.subtitle(view.maker)}</p>
        </div>
        <button
          type="button"
          className={cx(hs.button, s.action)}
          disabled={q.isFetching}
          onClick={() => void q.refetch()}
        >
          <Icon icon={RefreshCw} size={16} />
          {w.refresh}
        </button>
      </header>
      <section className={settings.list}>
        {info.summary && <div className={cx(s.item, deviceIssue(d) && s.warn)}>{info.summary}</div>}
        {info.unavailable ? (
          <p className={s.item}>{a.checkPower}</p>
        ) : ctx.paused ? (
          <p className={s.item}>{a.paused}</p>
        ) : null}
        {controls.map((row, i) => (
          <ValueControlRow key={row.id} row={row} first={i === 0} />
        ))}
        {!!readings.length && (
          <div className={s.item}>
            {info.unavailable && <b>{a.previous}</b>}
            <Fields rows={readings.slice(0, 3).map((v) => [v.name, v.value])} />
          </div>
        )}
      </section>
      <div className={s.disclosures}>
        {here.state.phase === 'open' && here.state.api.minor >= 13 && (
          <Fold icon={Layers} title={a.usedBy}>
            <Usage here={here} o={o} device={id} />
          </Fold>
        )}
        <Fold icon={Activity} title={a.details}>
          <Fields rows={info.facts} />
          {move && (
            <button
              type="button"
              className={cx(hs.button, s.action)}
              data-home-connector-action="address"
              onClick={move.run}
            >
              {move.label}
            </button>
          )}
          {info.history.length > 1 && (
            <details>
              <summary>{a.history}</summary>
              <Fields rows={info.history} />
            </details>
          )}
          {info.showSource && <p>{view.source.subtitle}</p>}
          <p>{view.source.note}</p>
          {readings.length > 3 && (
            <>
              <b>{a.readings}</b>
              <Fields rows={readings.slice(3).map((v) => [v.name, v.value])} />
            </>
          )}
        </Fold>
        <Fold icon={Wrench} title={a.manageDevice}>
          <DeviceManageCard deviceId={id} initialName={d.name} initialRoom={d.room} initialKind={d.kind} />
        </Fold>
      </div>
      <Link className={s.device} to={homePath({ kind: 'device', device: id }, here.base).to as never}>
        {a.full}
        <Icon icon={ChevronRight} size={16} />
      </Link>
    </>
  );
}

function Device({ here, o, id, move }: One) {
  const status = useHomeBoxStatus(here.api);
  const overview = useHomeOverview(here.api);
  const w = connectorDirectoryWords(o.locale);
  if (status.isError || overview.isError)
    return (
      <button
        type="button"
        className={hs.button}
        onClick={() => {
          void status.refetch();
          void overview.refetch();
        }}
      >
        {w.refresh}
      </button>
    );
  if (!status.data?.paired || here.state.phase !== 'open' || !overview.data)
    return <p role="status">{w.access.loading}</p>;
  return (
    <HomeControlsProvider box={status.data} pause={overview.data.pause} me={here.state.you.name} o={o}>
      <Inspect here={here} id={id} o={o} move={move} />
    </HomeControlsProvider>
  );
}
export function HomeConnectorInventory({ here, inventory: v, o, open, pending, choose }: Props) {
  const w = connectorDirectoryWords(o.locale),
    a = w.inventory;
  const g = v.group;
  const { move } = v;
  const device = (d: DeviceRow) => {
    const issue = deviceIssue(d);
    return (
      <button
        type="button"
        key={d.id}
        data-connector-device=""
        className={cx(settings.row, s.browse)}
        onClick={() => v.inspect(d.id)}
      >
        <HomeBrandMark kind={d.kind} tile size={19} />
        <span className={settings.copy}>
          <b>{d.name}</b>
          <small>{d.roomName ?? a.noRoom}</small>
        </span>
        {issue && <span className={s.warn}>{a[issue]}</span>}
        <Icon icon={ChevronRight} size={17} className={settings.arrow} />
      </button>
    );
  };

  const error = v.failed ? (
    <button type="button" className={hs.button} onClick={v.refresh}>
      {a.failedDevices} {w.refresh}
    </button>
  ) : null;
  return (
    <div className={s.inventory} data-connector-inventory="">
      {v.inspected ? (
        <Device
          here={here}
          o={o}
          id={v.inspected.id}
          move={move && { label: move.action.label, run: () => choose(move.action, move.family) }}
        />
      ) : (
        <>
          <header className={s.header}>
            <div>
              <h1 className={frame.title} tabIndex={-1}>
                {g?.title ?? w.title}
              </h1>
              {g && <p className={frame.lead}>{w.devices(g.count)}</p>}
            </div>
            <button
              type="button"
              className={cx(hs.button, hs.primary, s.action)}
              onClick={() => v.startSetup(open, choose)}
            >
              <Icon icon={Plus} size={17} />
              {g ? a.addDevice : a.addConnector}
            </button>
          </header>
          {error}
          {g ? (
            <>
              <div className={s.tools}>
                <label className={settings.search}>
                  <Icon icon={Search} size={17} />
                  <input
                    type="search"
                    aria-label={a.searchDevices}
                    placeholder={a.searchDevices}
                    value={v.search}
                    onChange={(e) => v.setSearch(e.target.value)}
                  />
                </label>
                <select
                  aria-label={a.allDevices}
                  value={v.by}
                  onChange={(e) => v.setBy(e.target.value as typeof v.by)}
                >
                  {connectorGroupings.map((k) => (
                    <option key={k} value={k}>
                      {a[k]}
                    </option>
                  ))}
                </select>
              </div>
              {v.loading ? (
                <p role="status">{w.access.loading}</p>
              ) : !v.rows.length && !error ? (
                <p role="status">{a.emptyDevices}</p>
              ) : null}
              {v.rows.map(([heading, rows]) => (
                <section key={heading}>
                  {heading && <h2 className={settings.groupTitle}>{heading}</h2>}
                  <div className={cx(settings.list, s.list)}>{rows.map(device)}</div>
                </section>
              ))}
              {g.families.map((f) => (
                <button
                  type="button"
                  key={f.id}
                  className={cx(settings.list, s.fold)}
                  onClick={() => open(f)}
                >
                  <Icon icon={Settings2} size={18} />
                  <span>
                    {g.families.length > 1 ? `${f.title} · ` : ''}
                    {a.settings}
                  </span>
                  <Icon icon={ChevronRight} size={17} />
                </button>
              ))}
            </>
          ) : (
            <>
              {pending}
              {v.attentionCount > 0 && (
                <Fold
                  icon={CircleAlert}
                  title={`${a.attention} · ${v.connections.length ? String(v.attentionCount) : w.devices(v.issues.length)}`}
                  open={v.expanded}
                  toggle={v.setExpanded}
                  alert
                >
                  <div className={s.list}>
                    {v.connections.map(({ c, f }) => (
                      <button
                        type="button"
                        className={cx(settings.row, s.browse)}
                        key={c.id}
                        onClick={() => open(f)}
                      >
                        <span className={settings.copy}>
                          <b>{c.name}</b>
                          <small>{c.status}</small>
                        </span>
                        <Icon icon={ChevronRight} size={17} className={settings.arrow} />
                      </button>
                    ))}
                    {v.issues.map(device)}
                  </div>
                </Fold>
              )}
              <div className={cx(settings.list, s.list)}>
                {v.groups.map((group) => {
                  const f = group.families[0];
                  return f ? (
                    <button
                      type="button"
                      key={group.key}
                      data-connector-group={group.key}
                      className={cx(settings.row, s.browse)}
                      onClick={() => v.open(group.key)}
                    >
                      <HomeBrandMark brand={f.brand} maker={f.maker} tile size={24} />
                      <span className={settings.copy}>
                        <b>{group.title}</b>
                        <small>{w.devices(group.count)}</small>
                      </span>
                      <Icon icon={ChevronRight} size={17} className={settings.arrow} />
                    </button>
                  ) : null;
                })}
              </div>
            </>
          )}
        </>
      )}
    </div>
  );
}
