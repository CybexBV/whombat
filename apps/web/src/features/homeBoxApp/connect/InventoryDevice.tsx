/** One device of a connector: how it is, what it reads and can do, what uses it, its technical details and its settings. */
import { Link } from '@tanstack/react-router';
import { type HomeViewOptions, homeDevicePageView } from '@whombat/client/home-box';
import { useHomeBoxStatus, useHomeDevice, useHomeOverview } from '@whombat/client/home-box/react';
import { connectorDeviceInfo, connectorDirectoryWords, deviceIssue } from '@whombat/client/home-box-app';
import { useConnectorUsage } from '@whombat/client/home-box-app/react';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  Layers,
  type LucideIcon,
  RefreshCw,
  Wrench,
} from 'lucide-react';
import { type ReactNode, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { DeviceManageCard } from '../../homeBox/HomeManage';
import { HomeControlsProvider, useHomeControls, ValueControlRow } from '../../homeBox/homeControls';
import { homePath } from '../../homeBox/homeParts';
import type { HomeBoxHere } from '../context';
import s from './Connect.module.css';
import { Busy, Button } from './frame';
import v from './Inventory.module.css';

/** Its content is only read once it is opened. */
function Fold({ title, icon, children }: { title: string; icon: LucideIcon; children: ReactNode }) {
  const [open, set] = useState(false);
  return (
    <section className={v.fold}>
      <button type="button" className={v.foldButton} aria-expanded={open} onClick={() => set(!open)}>
        <Icon icon={icon} size={18} />
        <span>{title}</span>
        <Icon icon={ChevronDown} size={16} className={open ? s.up : undefined} />
      </button>
      {open ? <div className={v.foldBody}>{children}</div> : null}
    </section>
  );
}

function Fields({ rows }: { rows: [string, string][] }) {
  return (
    <dl className={v.fields}>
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
      <Button icon={RefreshCw} onClick={() => void q.refetch()}>
        {a.failedDevices} {w.refresh}
      </Button>
    );
  if (!q.data || q.data.device.id !== id) return <Busy>{w.access.loading}</Busy>;
  const page = q.data,
    d = page.device;
  const view = homeDevicePageView(page, o, ctx);
  const info = connectorDeviceInfo(page, o);
  const controls = info.unavailable ? [] : (view.setItHere?.rows ?? []);
  const readings = info.readings.filter((v) => !controls.some((c) => c.id === v.id));
  return (
    <>
      <header className={v.head}>
        <div>
          <h1 tabIndex={-1}>{d.name}</h1>
          <p className={s.mut}>{info.subtitle(view.maker)}</p>
        </div>
        <Button icon={RefreshCw} disabled={q.isFetching} onClick={() => void q.refetch()}>
          {w.refresh}
        </Button>
      </header>
      <section className={v.list}>
        {info.summary && <div className={cx(v.item, deviceIssue(d) && s.warn)}>{info.summary}</div>}
        {info.unavailable ? (
          <p className={v.item}>{a.checkPower}</p>
        ) : ctx.paused ? (
          <p className={v.item}>{a.paused}</p>
        ) : null}
        {controls.map((row, i) => (
          <ValueControlRow key={row.id} row={row} first={i === 0} />
        ))}
        {!!readings.length && (
          <div className={v.item}>
            {info.unavailable && <b>{a.previous}</b>}
            <Fields rows={readings.slice(0, 3).map((v) => [v.name, v.value])} />
          </div>
        )}
      </section>
      <div className={v.folds}>
        {here.state.phase === 'open' && here.state.api.minor >= 13 && (
          <Fold icon={Layers} title={a.usedBy}>
            <Usage here={here} o={o} device={id} />
          </Fold>
        )}
        <Fold icon={Activity} title={a.details}>
          <Fields rows={info.facts} />
          {move && (
            <Button data-home-connector-action="address" onClick={move.run}>
              {move.label}
            </Button>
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
      <Link className={s.link} to={homePath({ kind: 'device', device: id }, here.base).to as never}>
        {a.full}
        <Icon icon={ChevronRight} size={16} />
      </Link>
    </>
  );
}

export function InventoryDevice({ here, o, id, move }: One) {
  const status = useHomeBoxStatus(here.api);
  const overview = useHomeOverview(here.api);
  const w = connectorDirectoryWords(o.locale);
  if (status.isError || overview.isError)
    return (
      <Button
        icon={RefreshCw}
        onClick={() => {
          void status.refetch();
          void overview.refetch();
        }}
      >
        {w.refresh}
      </Button>
    );
  if (!status.data?.paired || here.state.phase !== 'open' || !overview.data)
    return <Busy>{w.access.loading}</Busy>;
  return (
    <HomeControlsProvider box={status.data} pause={overview.data.pause} me={here.state.you.name} o={o}>
      <Inspect here={here} id={id} o={o} move={move} />
    </HomeControlsProvider>
  );
}
