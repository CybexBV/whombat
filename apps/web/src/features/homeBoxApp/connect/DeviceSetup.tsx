/**
 * Adding a device straight to the Home box, in its connector's card (Home API 2.8): Zigbee (the stick, a join window with
 * its countdown, each device as it joins, named and put in a room), a Matter device (its pairing code, the steps as they
 * happen and what went wrong in plain words), and a Philips Hue Bridge on a box without the guided way.
 */

import { formatHomeKind, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type DiscoveredDevice,
  formatCountdown,
  homeAppErrorText,
  homeDeviceSetupWords,
  matterCodeCheck,
  matterProgress,
  ZIGBEE_JOIN_SECONDS,
  zigbeeSecondsLeft,
} from '@whombat/client/home-box-app';
import {
  useHomeDeviceChanges,
  useHomeHuePair,
  useHomeLiveMessages,
  useHomeMatterCommission,
  useHomeZigbee,
  useHomeZigbeePermitJoin,
} from '@whombat/client/home-box-app/react';
import { Check, Circle, CircleAlert, CircleCheck, Info, LoaderCircle, Plug } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useToast } from '../../../components/Toast';
import { EverydayMatterGuide } from '../../homeBox/EverydayMatterGuide';
import type { HomeBoxHere } from '../context';
import { SelectField, TextField } from '../HomeConnectionParts';
import { useHuePageExit } from '../HomeHueGuide';
import { AddressField } from './AddressField';
import s from './Connect.module.css';
import { ConnectedCard } from './Connected';
import { DeviceGuide } from './DeviceGuide';
import d from './DeviceSetup.module.css';
import { Busy, Button, Note, StepCard, useConnectFrame, useConnectWords } from './frame';

type Rooms = readonly { id: string; name: string }[];
interface DeviceSetupProps {
  here: HomeBoxHere;
  rooms: Rooms;
  o: HomeViewOptions;
  item: DiscoveredDevice | null;
  close: () => void;
}

/** The time now, a second at a time while `on`. */
function useTick(on: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!on) return;
    setNow(Date.now());
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [on]);
  return now;
}

/* Zigbee --------------------------------------------------------------------------------------------------------- */

interface Joined {
  device: string;
  name: string;
  model: string | null;
}

export function ZigbeeSetup({ here, rooms, o, close }: DeviceSetupProps) {
  const w = homeDeviceSetupWords(o.locale);
  const words = useConnectWords();
  const toast = useToast();
  const status = useHomeZigbee(here.app);
  const permit = useHomeZigbeePermitJoin(here.app);
  const [joined, setJoined] = useState<Joined[]>([]);
  const [left, setLeft] = useState(false);
  const [done, finish] = useState(false);
  // A name or room somebody gave and didn't save: “Done” saves it, so nothing they typed is lost.
  const given = useRef(new Map<string, Given>());
  const { update } = useHomeDeviceChanges(here.app);
  const until = status.data?.permitJoinUntil ?? null;
  const now = useTick(until !== null);
  const secondsLeft = zigbeeSecondsLeft(until, now);
  const open = secondsLeft > 0;

  useHomeLiveMessages(here.connection, (message) => {
    if (message.kind === 'zigbee_joined')
      setJoined((list) =>
        list.some((j) => j.device === message.device)
          ? list
          : [...list, { device: message.device, name: message.name, model: message.model }],
      );
    if (message.kind === 'zigbee_left') {
      setJoined((list) => list.filter((j) => j.device !== message.device));
      setLeft(true);
    }
  });
  const join = (seconds: number) =>
    permit.mutate({ seconds }, { onError: (err) => toast.show(homeAppErrorText(err, { locale: o.locale })) });

  const finishAll = async () => {
    if (open) join(0);
    try {
      for (const [device, { name, room }] of given.current) {
        if (name) await update.mutateAsync({ device, name, room: room || null });
        given.current.delete(device);
      }
      finish(true);
    } catch (err) {
      toast.show(homeAppErrorText(err, { locale: o.locale }));
    }
  };

  if (done)
    return (
      <ConnectedCard
        name={joined[0]?.name ?? w.add.zigbee}
        title={joined.length > 1 ? words.found.addedAll(joined.length) : undefined}
        close={close}
        data={{ 'data-home-zigbee': 'done' }}
      >
        {joined.map((j) => (
          <DeviceGuide
            key={j.device}
            here={here}
            device={j.device}
            name={j.name}
            locale={o.locale}
            auto={joined.length === 1}
          />
        ))}
      </ConnectedCard>
    );
  const st = status.data;
  const ready = !!st?.adapterFound && st.on;
  return (
    <StepCard
      id={ready ? 'join' : 'stick'}
      title={ready ? w.zigbee.title : words.title.missing}
      step={ready ? 'choose' : 'find'}
      lit={joined.length ? ['name'] : undefined}
      data={{ 'data-home-zigbee': ready ? 'ready' : 'waiting' }}
    >
      {status.error ? (
        <Note icon={CircleAlert} tone="warn" role="alert">
          {homeAppErrorText(status.error, { locale: o.locale })}
        </Note>
      ) : null}
      {!st && !status.error ? <Busy>{words.button.looking}</Busy> : null}
      {st ? (
        <Note
          icon={ready ? CircleCheck : Plug}
          tone={ready ? 'ok' : 'plain'}
          title={
            !st.adapterFound
              ? undefined
              : !st.on
                ? undefined
                : st.channel !== null
                  ? w.zigbee.stick.replace('{channel}', String(st.channel))
                  : w.zigbee.stickNoChannel
          }
        >
          {!st.adapterFound ? w.zigbee.noStick : !st.on ? w.zigbee.off : w.zigbee.devices(st.devices)}
        </Note>
      ) : null}
      {ready ? (
        <>
          <p className={s.soft}>{w.zigbee.hint}</p>
          {open ? (
            <div className={cx(s.row, s.box)} aria-live="polite" data-home-zigbee-open="">
              <Icon icon={LoaderCircle} size={18} className={s.spin} />
              <span className={s.words}>
                {w.zigbee.looking.replace('{time}', formatCountdown(secondsLeft))}
              </span>
              <Button disabled={permit.isPending} onClick={() => join(0)}>
                {w.zigbee.stop}
              </Button>
            </div>
          ) : (
            <div className={s.actions}>
              <Button
                primary={!joined.length}
                disabled={permit.isPending}
                onClick={() => join(ZIGBEE_JOIN_SECONDS)}
                data-home-zigbee-join=""
              >
                {w.zigbee.open}
              </Button>
            </div>
          )}
          <div className={s.part}>
            <h3 className={s.h3}>{w.zigbee.joinedTitle}</h3>
            {joined.length === 0 ? (
              <p className={cx(s.small, s.mut)}>{w.zigbee.nothingYet}</p>
            ) : (
              <ul className={s.lines}>
                {joined.map((j) => (
                  <NameRoom
                    key={j.device}
                    here={here}
                    joined={j}
                    rooms={rooms}
                    o={o}
                    changed={(to) => (to ? given.current.set(j.device, to) : given.current.delete(j.device))}
                  />
                ))}
              </ul>
            )}
            {left ? <p className={cx(s.small, s.mut)}>{w.zigbee.left}</p> : null}
            {joined.length ? (
              <div className={s.actions}>
                <Button primary disabled={update.isPending} onClick={() => void finishAll()}>
                  {words.done.button}
                </Button>
              </div>
            ) : null}
          </div>
        </>
      ) : null}
    </StepCard>
  );
}

interface Given {
  name: string;
  room: string;
}

/** A device just added: its name and room, saved with `devices.update`. `changed` hears what isn't saved yet. */
function NameRoom({
  here,
  joined: { device, name: given, model },
  rooms,
  o,
  changed,
}: {
  here: HomeBoxHere;
  joined: Joined;
  rooms: Rooms;
  o: HomeViewOptions;
  changed: (to: Given | null) => void;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const toast = useToast();
  const { update } = useHomeDeviceChanges(here.app);
  // What a save said belongs to this row. It must not follow someone to another device.
  const saved = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (saved.current !== null) toast.dismiss(saved.current);
    },
    [toast],
  );
  const [name, setName] = useState(given);
  const [room, setRoom] = useState('');
  const give = (to: Given) => {
    setName(to.name);
    setRoom(to.room);
    changed({ ...to, name: to.name.trim() });
  };
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    update.mutate(
      { device, name: name.trim(), room: room || null },
      {
        onSuccess: () => {
          changed(null);
          saved.current = toast.show(w.add.saved);
        },
        onError: (err) => toast.show(homeAppErrorText(err, { locale: o.locale })),
      },
    );
  };
  return (
    <li>
      <form className={s.part} onSubmit={save} data-home-joined={device}>
        <div className={s.pair}>
          <TextField
            label={w.add.name}
            hint={model}
            maxLength={80}
            required
            value={name}
            onChange={(e) => give({ name: e.currentTarget.value, room })}
          />
          {rooms.length ? (
            <SelectField
              label={w.add.room}
              value={room}
              onChange={(e) => give({ name, room: e.currentTarget.value })}
            >
              <option value="">{w.add.noRoom}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </SelectField>
          ) : null}
        </div>
        <div className={s.actions}>
          <button type="submit" className={s.button} disabled={update.isPending}>
            {w.add.save}
          </button>
        </div>
      </form>
    </li>
  );
}

/* Matter --------------------------------------------------------------------------------------------------------- */

export function MatterSetup({ here, rooms, o, item, close }: DeviceSetupProps) {
  const w = homeDeviceSetupWords(o.locale);
  const commission = useHomeMatterCommission(here.app, here.connection);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [invalid, setInvalid] = useState(false);
  const p = commission.progress;
  const view = p.step ? matterProgress({ ...p, error: commission.error }, o.locale) : null;
  const otherError =
    commission.isError && p.problem === null
      ? homeAppErrorText(commission.error, { locale: o.locale })
      : null;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const checked = matterCodeCheck(code);
    setCode('');
    if (!checked.ok) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    commission.mutate({
      code: checked.code,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(room ? { room } : {}),
    });
  };
  if (commission.isSuccess && commission.data)
    return (
      <ConnectedCard name={commission.data.device.name} close={close} data={{ 'data-home-matter': 'done' }}>
        <DeviceGuide here={here} device={commission.data.device.id} locale={o.locale} auto />
        <Button
          onClick={() => {
            commission.reset();
            setName('');
            setRoom('');
          }}
        >
          {w.matter.another}
        </Button>
      </ConnectedCard>
    );
  const adding = commission.isPending;
  return (
    <StepCard
      id={adding ? 'join' : 'code'}
      title={w.matter.title}
      step={adding ? 'check' : 'sign_in'}
      problem={p.problem}
      busy={adding}
      data={{ 'data-home-matter': adding ? 'adding' : 'code' }}
    >
      {item ? (
        <p className={cx(s.small, s.mut)}>
          {[item.name, item.model !== item.name ? item.model : null].filter(Boolean).join(' · ')}
        </p>
      ) : null}
      {view && (adding || view.failed) ? (
        <ol className={d.progress} aria-live="polite" data-home-matter-steps="">
          {view.steps.map((x) => (
            <li key={x.step} data-state={x.state}>
              <Icon
                icon={
                  x.state === 'done'
                    ? Check
                    : x.state === 'now'
                      ? LoaderCircle
                      : x.state === 'failed'
                        ? CircleAlert
                        : Circle
                }
                size={16}
                className={x.state === 'now' ? s.spin : undefined}
              />
              {x.label}
            </li>
          ))}
        </ol>
      ) : null}
      {view?.problem ? (
        <div data-home-matter-problem={p.problem ?? ''}>
          <Note icon={CircleAlert} tone="warn" role="alert">
            {view.problem}
          </Note>
        </div>
      ) : null}
      {otherError ? (
        <Note icon={CircleAlert} tone="warn" role="alert">
          {otherError}
        </Note>
      ) : null}
      {adding ? null : (
        <form className={s.part} onSubmit={submit} autoComplete="off">
          <TextField
            label={w.matter.code}
            hint={w.matter.codeHint}
            error={invalid ? w.matter.invalid : null}
            type="password"
            autoCapitalize="none"
            placeholder="3497-011-2332"
            required
            value={code}
            onChange={(e) => setCode(e.currentTarget.value)}
            data-home-matter-code=""
          />
          <div className={s.pair}>
            <TextField
              label={w.matter.nameOptional}
              maxLength={80}
              value={name}
              onChange={(e) => setName(e.currentTarget.value)}
            />
            {rooms.length ? (
              <SelectField label={w.add.room} value={room} onChange={(e) => setRoom(e.currentTarget.value)}>
                <option value="">{w.add.noRoom}</option>
                {rooms.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </SelectField>
            ) : null}
          </div>
          <div className={s.actions}>
            <button type="submit" className={cx(s.button, s.primary)}>
              {w.matter.start}
            </button>
          </div>
        </form>
      )}
      <EverydayMatterGuide locale={o.locale} problem={p.problem ?? null} />
    </StepCard>
  );
}

/* Hue, on a box without its guide --------------------------------------------------------------------------------- */

export function HuePair({ here, o, item, close }: DeviceSetupProps) {
  const w = homeDeviceSetupWords(o.locale);
  const frame = useConnectFrame();
  // An older box pairs for as long as it is asked, so leaving the page stops asking.
  useHuePageExit(close);
  const pair = useHomeHuePair(here.app);
  const st = pair.state;
  const [address, setAddress] = useState(item?.address ?? '');
  const id = item?.hardwareId;
  const bridge = item && id && /^[A-Fa-f0-9]{12,16}$/.test(id) ? { bridgeId: id } : {};
  const start = (at: string) => {
    setAddress(at);
    void pair.start({ address: at, ...bridge });
  };
  if (st.phase === 'paired') {
    const { out } = st;
    return (
      <ConnectedCard
        name={out.name ?? frame?.name ?? w.add.hue}
        title={out.name ? w.hue.paired.replace('{name}', out.name) : w.hue.pairedNoName}
        close={close}
        data={{ 'data-home-hue-pair': 'paired' }}
      >
        <p className={s.mut}>{out.devices.length ? w.hue.found(out.devices.length) : w.hue.noneFound}</p>
        {out.devices.length ? (
          <ul className={s.names}>
            {out.devices.map((x) => (
              <li key={x.id}>
                {[x.name, x.roomName ?? formatHomeKind(x.kind, o.locale)].filter(Boolean).join(' · ')}
                <DeviceGuide here={here} device={x.id} locale={o.locale} auto={out.devices.length === 1} />
              </li>
            ))}
          </ul>
        ) : null}
      </ConnectedCard>
    );
  }
  const pressing = st.phase === 'press_button';
  const failed = st.phase === 'failed' ? homeAppErrorText(st.error, { locale: o.locale }) : null;
  return (
    <StepCard
      id={pressing ? 'press' : 'where'}
      title={pressing ? w.hue.pressTitle : w.hue.title}
      step={pressing ? 'sign_in' : 'find'}
      address={address}
      data={{ 'data-home-hue-pair': st.phase }}
    >
      {pressing ? (
        <>
          <p className={s.soft}>{w.hue.pressText}</p>
          <Busy>{w.hue.waiting}</Busy>
        </>
      ) : (
        <>
          {failed || st.phase === 'too_long' ? (
            <Note icon={CircleAlert} tone="warn" role="alert">
              {failed ?? w.hue.tooLong}
            </Note>
          ) : null}
          {item ? (
            <>
              <Note icon={Info} title={item.name}>
                {item.address}
              </Note>
              <div className={s.actions}>
                <Button primary disabled={st.phase === 'asking'} onClick={() => start(item.address)}>
                  {failed || st.phase === 'too_long' ? w.hue.tryAgain : w.hue.pair}
                </Button>
              </div>
            </>
          ) : (
            <AddressField
              label={w.hue.address}
              initial={address}
              disabled={st.phase === 'asking'}
              onAddress={start}
            />
          )}
        </>
      )}
    </StepCard>
  );
}
