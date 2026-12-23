/** What Home takes from a connection: which cameras or players, and for each its name, room and what it may do. */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectionSettings,
  type ConnectionsWords,
  connectionChoiceProblem,
  connectionOptionWords,
  type FoundItem,
  fillWords,
  type ItemChoice,
  isCameraFamily,
  isPlayerFamily,
  toggled,
} from '@whombat/client/home-box-app';
import { ChevronDown, ChevronUp, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Icon } from '../../../components/Icon';
import { SelectField, TextField, Tick, Ticks } from '../HomeConnectionParts';
import c from '../HomeConnections.module.css';
import s from './Connect.module.css';
import type { ConnectionChoices, ConnectionStep } from './ConnectionSetup';
import { Button, useConnectWords } from './frame';

export function ConnectionChoose({
  family,
  start,
  choices,
  addBroker,
  back,
  g,
  w,
  busy,
  settings,
  o,
}: ConnectionStep & { settings: ConnectionSettings }) {
  const [tried, setTried] = useState(false);
  const wrong = connectionChoiceProblem(family, settings, w);
  const cameras = isCameraFamily(family);
  const items = cameras || isPlayerFamily(family);
  const chosen = new Map(settings.items.map((i) => [i.item, i]));
  const words = useConnectWords();
  // Nothing is ticked by itself. With more than two, one press ticks them all.
  const all = g.found.filter((f) => f.kind !== 'devices');
  const setItem = (item: ItemChoice) =>
    g.guide.edit({ ...settings, items: settings.items.map((i) => (i.item === item.item ? item : i)) });
  return (
    <div className={c.body}>
      <TextField
        label={w.choose.name}
        maxLength={80}
        value={settings.name}
        onChange={(event) => g.guide.edit({ ...settings, name: event.currentTarget.value })}
      />
      {cameras ? <p className={c.hint}>{w.choose.nobody}</p> : null}
      {items && all.length > 2 ? (
        <div className={s.actions}>
          <Button
            disabled={busy || settings.items.length === all.length}
            onClick={() => {
              for (const f of all) if (!chosen.has(f.item)) g.guide.tick(f.item, true);
            }}
          >
            {words.found.every}
          </Button>
          <Button
            disabled={busy || !settings.items.length}
            onClick={() => {
              for (const f of all) if (chosen.has(f.item)) g.guide.tick(f.item, false);
            }}
          >
            {words.found.none}
          </Button>
        </div>
      ) : null}
      {items ? (
        <ul className={c.items} data-home-connection-items="">
          {g.found.map((f) =>
            f.kind === 'devices' ? null : (
              <Item
                key={f.item}
                found={f}
                choice={chosen.get(f.item) ?? null}
                rooms={choices.rooms}
                stream={family === 'unifi_protect'}
                w={w}
                o={o}
                tick={(on) => g.guide.tick(f.item, on)}
                change={setItem}
              />
            ),
          )}
        </ul>
      ) : null}
      {family === 'frigate' ? (
        <SelectField
          label={w.choose.broker}
          hint={settings.broker ? null : w.choose.noBroker}
          value={settings.broker ?? ''}
          onChange={(event) => {
            const { broker: _broker, ...rest } = settings;
            const value = event.currentTarget.value;
            g.guide.edit(value ? { ...rest, broker: value } : rest);
          }}
        >
          <option value="">{w.choose.none}</option>
          {settings.broker === 'box' ? <option value="box">{w.choose.boxBroker}</option> : null}
          {choices.brokers.map((b) => (
            <option key={b.connection} value={b.connection}>
              {b.name}
            </option>
          ))}
        </SelectField>
      ) : null}
      {family === 'frigate' && !choices.brokers.length && settings.broker !== 'box' ? (
        <div>
          <Button onClick={addBroker}>{w.choose.addBroker}</Button>
        </div>
      ) : null}
      {tried && wrong ? (
        <p role="alert" className={c.error}>
          {wrong}
        </p>
      ) : null}
      <div className={c.actions}>
        <Button
          primary
          disabled={busy}
          onClick={() => {
            setTried(true);
            if (!wrong) g.guide.check();
          }}
        >
          {w.check.review}
        </Button>
        {g.saved && !g.draft && family !== 'home_screen' && items ? (
          <Button icon={RefreshCw} disabled={busy} onClick={() => void g.guide.lookAgain()}>
            {w.choose.lookAgain}
          </Button>
        ) : null}
        <Button disabled={busy} onClick={back}>
          {start.kind === 'change' && !g.draft ? w.cancel : w.back}
        </Button>
      </div>
    </div>
  );
}

type Found = Exclude<FoundItem, { kind: 'devices' }>;

function Item({
  found,
  choice,
  rooms,
  stream,
  w,
  o,
  tick,
  change,
}: {
  found: Found;
  choice: ItemChoice | null;
  rooms: ConnectionChoices['rooms'];
  stream: boolean;
  w: ConnectionsWords;
  o: HomeViewOptions;
  tick: (on: boolean) => void;
  change: (item: ItemChoice) => void;
}) {
  const [open, setOpen] = useState(false);
  const homeless = choice?.kind === 'player' && !choice.room;
  // What it still needs is in sight at once.
  useEffect(() => {
    if (homeless) setOpen(true);
  }, [homeless]);
  const about = found.kind === 'camera' ? (found.connected ? null : w.choose.offline) : found.model;
  return (
    <li className={c.item} data-home-connection-item={found.kind}>
      <div className={c.itemHead}>
        <Tick
          label={<b>{choice?.name || found.name}</b>}
          hint={about}
          checked={!!choice}
          onChange={(on) => {
            tick(on);
            if (!on) setOpen(false);
          }}
        />
        {choice ? (
          <button
            type="button"
            className={c.fold}
            aria-expanded={open}
            aria-label={fillWords(w.choose.options, { name: choice.name || found.name })}
            onClick={() => setOpen(!open)}
          >
            <Icon icon={open ? ChevronUp : ChevronDown} size={20} />
          </button>
        ) : null}
      </div>
      {choice && open ? (
        <div className={c.itemBody}>
          <TextField
            label={w.choose.name}
            maxLength={80}
            value={choice.name}
            onChange={(event) => change({ ...choice, name: event.currentTarget.value })}
          />
          {choice.kind === 'camera' && found.kind === 'camera' ? (
            <CameraOptions choice={choice} found={found} stream={stream} w={w} o={o} change={change} />
          ) : null}
          {choice.kind === 'player' && found.kind === 'player' ? (
            <PlayerOptions choice={choice} found={found} rooms={rooms} w={w} change={change} />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

function CameraOptions({
  choice,
  found,
  stream,
  w,
  o,
  change,
}: {
  choice: Extract<ItemChoice, { kind: 'camera' }>;
  found: Extract<Found, { kind: 'camera' }>;
  stream: boolean;
  w: ConnectionsWords;
  o: HomeViewOptions;
  change: (item: ItemChoice) => void;
}) {
  const { events, qualities } = connectionOptionWords(o.locale);
  return (
    <>
      <div className={c.wide}>
        <Ticks
          label={w.choose.events}
          all={found.events}
          names={(e) => events[e]}
          chosen={choice.events}
          onChange={(e, on) => change({ ...choice, events: toggled(choice.events, e, on) })}
        />
      </div>
      <div>
        {found.doorbell ? (
          <Tick
            label={w.choose.doorbell}
            checked={choice.doorbell}
            onChange={(doorbell) => change({ ...choice, doorbell })}
          />
        ) : null}
        {found.snapshot ? (
          <Tick
            label={w.choose.snapshot}
            checked={choice.snapshot}
            onChange={(snapshot) => change({ ...choice, snapshot })}
            data="snapshot"
          />
        ) : null}
      </div>
      <Ticks
        label={w.choose.live}
        all={found.liveView}
        names={(q) => qualities[q]}
        chosen={choice.liveView}
        onChange={(q, on) => change({ ...choice, liveView: toggled(choice.liveView, q, on) })}
      />
      <Ticks
        label={w.choose.zones}
        all={found.zones}
        names={(z) => z}
        chosen={choice.zones}
        onChange={(z, on) => change({ ...choice, zones: toggled(choice.zones, z, on) })}
      />
      {stream && found.stream.length ? (
        <div className={c.wide}>
          <Ticks
            label={w.choose.stream}
            all={found.stream}
            names={(q) => qualities[q]}
            chosen={choice.stream}
            onChange={(q, on) => change({ ...choice, stream: toggled(choice.stream, q, on) })}
          />
          <p className={choice.stream.length ? c.warn : c.hint}>{w.choose.streamWarn}</p>
        </div>
      ) : null}
    </>
  );
}

function PlayerOptions({
  choice,
  found,
  rooms,
  w,
  change,
}: {
  choice: Extract<ItemChoice, { kind: 'player' }>;
  found: Extract<Found, { kind: 'player' }>;
  rooms: ConnectionChoices['rooms'];
  w: ConnectionsWords;
  change: (item: ItemChoice) => void;
}) {
  return (
    <>
      <SelectField
        label={w.choose.room}
        value={choice.room}
        onChange={(event) => change({ ...choice, room: event.currentTarget.value })}
      >
        {rooms.some((r) => r.id === choice.room) ? null : (
          <option value={choice.room}>{w.choose.pickRoom}</option>
        )}
        {rooms.map((r) => (
          <option key={r.id} value={r.id}>
            {r.name}
          </option>
        ))}
      </SelectField>
      {found.can.includes('volume') ? (
        <div className={c.field}>
          <label htmlFor={`${choice.item}-volume`}>
            {w.choose.maxVolume} {choice.maxVolume}%
          </label>
          <input
            id={`${choice.item}-volume`}
            type="range"
            min={0}
            max={100}
            step={5}
            value={choice.maxVolume}
            onChange={(event) => change({ ...choice, maxVolume: Number(event.currentTarget.value) })}
          />
        </div>
      ) : null}
      <SelectField
        label={w.choose.permission}
        hint={w.choose.permissionHint}
        value={choice.permission}
        onChange={(event) =>
          change({ ...choice, permission: event.currentTarget.value as typeof choice.permission })
        }
      >
        <option value="off">{w.choose.permissions.off}</option>
        <option value="ask">{w.choose.permissions.ask}</option>
        {choice.permission === 'allowed' ? (
          <option value="allowed">{w.choose.permissions.allowed}</option>
        ) : null}
      </SelectField>
      <Tick
        label={w.choose.private}
        hint={w.choose.privateHint}
        checked={choice.private}
        onChange={(on) => change({ ...choice, private: on })}
      />
      {found.inputs.length ? (
        <fieldset className={`${c.group} ${c.wide}`}>
          <legend className={c.legend}>{w.choose.inputs}</legend>
          <div className={c.ticks}>
            {found.inputs.map((input) => {
              const own = choice.inputs.find((i) => i.item === input.item);
              return (
                <Tick
                  key={input.item}
                  label={own?.name ?? input.name}
                  checked={!!own}
                  onChange={(on) =>
                    change({
                      ...choice,
                      inputs: on
                        ? [...choice.inputs, input]
                        : choice.inputs.filter((i) => i.item !== input.item),
                    })
                  }
                />
              );
            })}
          </div>
        </fieldset>
      ) : null}
    </>
  );
}
