/** Every KNX device of a home (Home API 2.53): the list, what each still needs, and the way to its form and reviews. */
import {
  fillWords,
  type KnxButtonStart,
  type KnxMappedDevice,
  type KnxPoint,
  knxDeviceGroups,
  knxDeviceState,
  knxDevicesWords,
  knxPointNames,
  knxPointsIn,
  knxPointsToStop,
  knxReadingText,
  knxSetupWords,
  knxTakenLines,
  knxTakenPoints,
} from '@whombat/client/home-box-app';
import { useKnxButtonStart, useKnxDevices } from '@whombat/client/home-box-app/react';
import { ChevronDown, CircleAlert, CircleCheck, Info, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import hs from '../homeBox/Household.module.css';
import { Button, Card, Mark, MoreButton, Notice, Tag } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import s from './HomeKnxSetup.module.css';
import { DeviceForm } from './HomeKnxSetupDeviceForm';
import d from './HomeKnxSetupDevices.module.css';
import { KnxInterfaceCard } from './HomeKnxSetupInterface';
import { Facts, KIND_ICONS, type KnxForm, ProjectLine } from './HomeKnxSetupParts';
import { DevicesReview } from './HomeKnxSetupReview';

const GOOD: ReadonlySet<string> = new Set(['saved', 'added', 'changed', 'enabled', 'disabled', 'removed']);
/** A short list needs no search of its own. */
const SEARCH_FROM = 7;

export function HomeKnxDevices({
  here,
  discovery,
  button,
  openDevice,
}: {
  here: HomeBoxHere;
  discovery?: string | null | undefined;
  button?: KnxButtonStart | null | undefined;
  openDevice: (device: string) => void;
}) {
  const k = useKnxDevices(here);
  const { tag } = useWebI18n();
  const w = useMemo(() => knxDevicesWords(tag), [tag]);
  const sw = useMemo(() => knxSetupWords(tag), [tag]);
  useKnxButtonStart(k, button, w);
  const id = useId();
  const heading = useRef<HTMLHeadingElement>(null);
  const message = useRef<HTMLDivElement>(null);
  const stage = k.review ? 'review' : k.draft ? 'edit' : 'setup';
  const previous = useRef(stage);
  useEffect(() => {
    // New details take the focus, never the button that saves them. The form looks after its own.
    if (previous.current !== stage && stage !== 'edit') heading.current?.focus();
    previous.current = stage;
  }, [stage]);
  useEffect(() => {
    if (k.notice && !k.issues.length) message.current?.scrollIntoView({ block: 'nearest' });
  }, [k.notice, k.issues.length]);

  const good = !!k.notice && GOOD.has(k.notice);
  const form = { k, w };
  // Someone who came for a new interface sees that first; once it is in use, the devices are the task.
  const asked = k.found.find((item) => item.id === discovery);
  const first = k.canMap && (!asked || asked.address === k.status?.interface);
  const interfaceCard = k.status && <KnxInterfaceCard k={k} w={sw} status={k.status} discovery={discovery} />;
  return (
    <section aria-labelledby={id} className={cx(hs.root, s.setup)} data-home-knx="devices">
      <h2 id={id} className={s.title} ref={heading} tabIndex={-1}>
        {sw.title}
      </h2>
      <div ref={message} role="status" aria-atomic="true" className={s.status}>
        {k.access !== 'ready' && (
          <Notice
            icon={Info}
            action={
              k.access === 'failed' && (
                <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refresh()}>
                  {sw.refresh}
                </Button>
              )
            }
          >
            {sw.access[k.access]}
          </Notice>
        )}
        {k.notice && (
          <Notice icon={good ? CircleCheck : CircleAlert} tone={good ? 'plain' : 'warn'}>
            {w.notice[k.notice]}
          </Notice>
        )}
        {k.busy && <span className={s.hint}>{w.busy[k.busy]}</span>}
      </div>
      {k.access === 'ready' &&
        k.status &&
        (k.review ? (
          <DevicesReview {...form} review={k.review} />
        ) : k.draft ? (
          <DeviceForm {...form} draft={k.draft} />
        ) : (
          <>
            {!first && interfaceCard}
            <DeviceList {...form} openDevice={openDevice} />
            {first && interfaceCard}
          </>
        ))}
    </section>
  );
}

function DeviceList({ k, w, openDevice }: KnxForm & { openDevice: (device: string) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { latest, status } = k;
  // After a save the person's next step is on that device: show it opened, and above the rest.
  useEffect(() => {
    if (latest) setOpen(latest);
  }, [latest]);
  const devices = status?.devices ?? [];
  const next = devices.find((device) => device.device === latest);
  const groups = knxDeviceGroups(k, query, w);
  const row = (device: KnxMappedDevice) => (
    <DeviceRow
      key={device.device}
      k={k}
      w={w}
      device={device}
      open={open === device.device}
      toggle={() => setOpen(open === device.device ? null : device.device)}
      openDevice={openDevice}
    />
  );
  return (
    <Card
      title={w.devices}
      level={3}
      extra={devices.length > 0 && <Tag>{String(devices.length)}</Tag>}
      data="knx-devices"
    >
      {next && <div className={d.next}>{row(next)}</div>}
      {k.canMap && (
        <div className={d.start}>
          <Button primary icon={Plus} disabled={!!k.busy} onClick={() => k.startAdd()}>
            {w.add}
          </Button>
          <ProjectLine k={k} w={w} />
        </div>
      )}
      {!devices.length && <p className={s.hint}>{w.empty}</p>}
      {devices.length >= SEARCH_FROM && (
        <Input
          type="search"
          className={d.search}
          autoComplete="off"
          aria-label={w.search}
          placeholder={w.search}
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
        />
      )}
      {devices.length > 0 && !groups.length && (
        <p role="status" className={s.hint}>
          {w.noneFound}
        </p>
      )}
      {groups.map((group) => {
        const rest = group.devices.filter((device) => device !== next);
        return rest.length ? (
          <section key={group.room ?? ''} aria-label={group.title} className={d.group}>
            <h4 className={d.room}>{group.title}</h4>
            {rest.map(row)}
          </section>
        ) : null;
      })}
    </Card>
  );
}

function DeviceRow({
  k,
  w,
  device,
  open,
  toggle,
  openDevice,
}: KnxForm & {
  device: KnxMappedDevice;
  open: boolean;
  toggle: () => void;
  openDevice: (device: string) => void;
}) {
  const id = useId();
  const taken = knxTakenPoints(k.status, device);
  const state = knxDeviceState(device, taken);
  return (
    <article className={d.device} aria-label={device.name} data-knx-device={device.device}>
      <button type="button" className={d.head} aria-expanded={open} aria-controls={id} onClick={toggle}>
        <Mark icon={KIND_ICONS[device.kind]} />
        <span className={d.words}>
          <strong>{device.name}</strong>
          <small className={s.hint}>{w.kind[device.kind]}</small>
        </span>
        <span className={d.state} data-state={state}>
          {w.state[state]}
        </span>
        <Icon icon={ChevronDown} size={18} className={cx(d.fold, open && d.unfold)} />
      </button>
      {open && (
        <div id={id} className={d.body}>
          {state === 'blocked' && (
            <Notice icon={CircleAlert} tone="warn">
              {w.blockedHint}
            </Notice>
          )}
          {knxTakenLines(taken, k.status, w).map((line) => (
            <Notice key={line} icon={Info}>
              {line}
            </Notice>
          ))}
          <Prove k={k} w={w} device={device} />
          <Facts w={w} device={device} />
          <div className={d.actions}>
            {device.editable && (
              <Button
                icon={Pencil}
                disabled={!!k.busy || !k.canMap}
                onClick={() => k.startChange(device.device)}
              >
                {w.change}
              </Button>
            )}
            {knxPointsToStop(device).length > 0 && (
              <Button disabled={!!k.busy || !k.canMap} onClick={() => void k.previewDisable(device.device)}>
                {w.disable}
              </Button>
            )}
            <Button icon={Trash2} disabled={!!k.busy} onClick={() => void k.previewRemove(device.device)}>
              {w.remove}
            </Button>
            <MoreButton onClick={() => openDevice(device.device)}>{w.openDevice}</MoreButton>
          </div>
          <p className={s.hint}>
            {w.source[device.source]}
            {!device.editable && ` · ${w.notEditable}`}
          </p>
        </div>
      )}
    </article>
  );
}

/** The one thing to do next, in the order a person does it: use the device, see Home notice, turn on control. */
function Prove({ k, w, device }: KnxForm & { device: KnxMappedDevice }) {
  const { tag } = useWebI18n();
  const taken = new Set(knxTakenPoints(k.status, device).map((t) => t.point));
  const free = (control: 'waiting' | 'verified') =>
    knxPointsIn(device, control).filter((p) => !taken.has(p.point));
  const waiting = free('waiting');
  const verified = free('verified');
  if (!waiting.length && !verified.length) return null;
  const all = [...waiting, ...verified];
  // Each way to prove something once, for what still waits.
  const ways = [...new Set(waiting.map((p) => p.proof ?? 'feedback'))].filter(
    (way, _, every) => !(way === 'feedback' && every.includes('position')),
  );
  const seen = [...new Map(all.map((p) => [p.point === 'stop' ? 'move' : p.point, p])).entries()];
  return (
    <div className={d.prove}>
      <strong>
        {!waiting.length ? w.prove.titleDone : device.kind === 'blind' ? w.prove.title : w.prove.titleOther}
      </strong>
      {ways.map((way) => (
        <p key={way}>{w.prove[way]}</p>
      ))}
      <dl className={d.readings} aria-live="polite">
        {seen
          // A wall button's last push says nothing about where the blind is.
          .filter(([, p]) => p.proof !== 'position' && p.feedback)
          .map(([point, p]) => (
            <div key={point}>
              <dt>{w.point[point as KnxPoint]}</dt>
              <dd>
                {knxReadingText(p, tag)}
                {p.control === 'verified' && <Icon icon={CircleCheck} size={16} className={d.ok} />}
              </dd>
            </div>
          ))}
      </dl>
      <p className={s.hint} role="status">
        {waiting.length
          ? fillWords(w.prove.waiting, {
              points: knxPointNames(
                waiting.map((p) => p.point),
                w,
              ).toLowerCase(),
            })
          : w.prove.done}
      </p>
      <div className={d.actions}>
        {verified.length > 0 && (
          <Button
            primary
            disabled={!!k.busy || !k.canMap}
            onClick={() => void k.previewEnable(device.device)}
          >
            {w.prove.review}
          </Button>
        )}
        <Button icon={RefreshCw} disabled={!!k.busy} onClick={() => void k.refresh()}>
          {w.prove.refresh}
        </Button>
      </div>
    </div>
  );
}
