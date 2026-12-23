/**
 * Adding what Home found, in the connector's card: which ones, their names and rooms, and then a result for each. One
 * device or several go the same way. Nothing is added before the press.
 */
import { formatHomeKind, type HomeViewOptions, type PlainDeviceKind } from '@whombat/client/home-box';
import {
  type DiscoveredDevice,
  fillWords,
  homeDeviceSetupWords,
  homeDiscoveryWords,
  plainDeviceKind,
} from '@whombat/client/home-box-app';
import { ChevronDown, CircleAlert, CircleCheck, Info, LoaderCircle } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { SHELLY_KINDS } from '../../homeBox/HomeDiscovery';
import type { HomeBoxHere } from '../context';
import { SelectField, TextField } from '../HomeConnectionParts';
import a from './AddFound.module.css';
import { type AddChoice, type AddResult, needText, useAddFound } from './addFound';
import s from './Connect.module.css';
import { ConnectedCard } from './Connected';
import { Busy, Button, Note, StepCard, useConnectFrame, useConnectWords } from './frame';
import { type ConnectPlace, useStepTrail } from './place';

const STEPS = ['choose', 'done'] as const;
const NAMELESS: ReadonlySet<string> = new Set(['zigbee', 'p1', 'knx']);

export function AddFound({
  here,
  place,
  items,
  rooms,
  o,
  openDevice,
  close,
}: {
  here: HomeBoxHere;
  place: ConnectPlace;
  items: readonly DiscoveredDevice[];
  rooms: readonly { id: string; name: string }[];
  o: HomeViewOptions;
  openDevice: (device: string) => void;
  close: () => void;
}) {
  // Home takes a device off its list once it is added. What the person chose from stays here until they leave.
  const all = useRef(items).current;
  const add = useAddFound(here, o.locale);
  const w = useConnectWords();
  const dw = homeDiscoveryWords(o.locale);
  const [picked, pick] = useState<ReadonlySet<string>>(() => new Set(all.map((i) => i.id)));
  const [choices, setChoices] = useState<Readonly<Record<string, AddChoice>>>({});
  const several = all.length > 1;
  // A stick, a cable or an interface has no name or room of its own, so there is nothing to choose.
  const bare = all.every((i) => NAMELESS.has(i.maker ?? ''));
  const { start } = add;
  const [begun, begin] = useState(!bare);
  useEffect(() => {
    if (begun) return;
    const timer = setTimeout(() => {
      begin(true);
      void start(all);
    });
    return () => clearTimeout(timer);
  }, [begun, all, start]);
  const settled = add.results.length > 0 && !add.busy;
  const step = settled && add.results.some((r) => r.is === 'added') ? 'done' : 'choose';
  useStepTrail(place, STEPS, step, () => {});
  const set = (id: string, patch: AddChoice) =>
    setChoices((had) => ({ ...had, [id]: { ...had[id], ...patch } }));
  const chosen = all.filter((i) => picked.has(i.id));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const going = choices;
    // A password is in its field until it goes, and nowhere after.
    setChoices((had) =>
      Object.fromEntries(Object.entries(had).map(([id, { password: _gone, ...rest }]) => [id, rest])),
    );
    void add.start(chosen, going);
  };
  if (step === 'done')
    return (
      <Added
        results={add.results}
        openDevice={openDevice}
        close={close}
        again={start}
        // The stick is only the way in: what joins it is what the person came for.
        next={
          all[0]?.maker === 'zigbee' && place.at.connector
            ? {
                text: homeDeviceSetupWords(o.locale).zigbee.open,
                run: () =>
                  place.go({ connector: place.at.connector as string, way: 'device' }, {}, { replace: true }),
              }
            : null
        }
      />
    );
  return (
    <StepCard
      id="choose"
      title={several ? w.found.choose : bare ? (all[0]?.name ?? '') : w.found.name}
      step="choose"
      // The one thing found is only to be named. A stick is a way in, not a device yet.
      lit={bare ? ['stick'] : several ? ['add', 'name'] : ['name']}
      busy={add.busy}
      data={{ 'data-home-discovery-review': '' }}
    >
      {add.problem ? (
        <Note icon={CircleAlert} tone="warn" role="alert">
          {add.problem}
        </Note>
      ) : null}
      {add.results.length ? (
        <Results results={add.results} openDevice={openDevice} />
      ) : bare ? null : (
        <form className={s.part} onSubmit={submit} autoComplete="off">
          <ul className={cx(s.lines, several && a.several)}>
            {all.map((item) => (
              <One
                key={item.id}
                item={item}
                several={several}
                picked={picked.has(item.id)}
                pick={(on) =>
                  pick((had) => {
                    const next = new Set(had);
                    if (on) next.add(item.id);
                    else next.delete(item.id);
                    return next;
                  })
                }
                choice={choices[item.id] ?? {}}
                set={(patch) => set(item.id, patch)}
                rooms={rooms}
                o={o}
              />
            ))}
          </ul>
          <div className={s.actions}>
            <button type="submit" className={cx(s.button, s.primary)} disabled={add.busy || !chosen.length}>
              {dw.addSelected(chosen.length)}
            </button>
            <Button onClick={close}>{dw.manage.cancel}</Button>
          </div>
        </form>
      )}
      {settled ? (
        <div className={s.actions}>
          <Button
            primary
            onClick={() =>
              void add.start(
                add.results.map((r) => r.item),
                choices,
              )
            }
          >
            {w.found.again}
          </Button>
          <Button onClick={close}>{dw.manage.cancel}</Button>
        </div>
      ) : null}
      {add.busy && !add.results.length ? <Busy>{dw.adding}</Busy> : null}
    </StepCard>
  );
}

function One({
  item,
  several,
  picked,
  pick,
  choice,
  set,
  rooms,
  o,
}: {
  item: DiscoveredDevice;
  several: boolean;
  picked: boolean;
  pick: (on: boolean) => void;
  choice: AddChoice;
  set: (patch: AddChoice) => void;
  rooms: readonly { id: string; name: string }[];
  o: HomeViewOptions;
}) {
  const dw = homeDiscoveryWords(o.locale);
  const { homeWizard } = homeDeviceSetupWords(o.locale);
  const w = useConnectWords();
  const locked = item.needs === 'auth_password';
  const [open, setOpen] = useState(!several || locked);
  const name = choice.name ?? item.name;
  const about = [item.model !== item.name ? item.model : null, item.address].filter(Boolean).join(' · ');
  return (
    <li className={a.one} data-home-discovered={item.id}>
      <div className={s.row}>
        {several ? (
          <label className={a.pick}>
            <input type="checkbox" checked={picked} onChange={(event) => pick(event.currentTarget.checked)} />
            <span className={s.words}>
              <b>{name}</b>
              <small>{about}</small>
            </span>
          </label>
        ) : (
          <p className={cx(s.small, s.mut)}>{about}</p>
        )}
        {several && picked ? (
          <button
            type="button"
            className={a.more}
            aria-expanded={open}
            aria-label={fillWords(w.found.options, { name })}
            onClick={() => setOpen(!open)}
          >
            <Icon icon={ChevronDown} size={18} className={open ? s.up : undefined} />
          </button>
        ) : null}
      </div>
      {item.needs && !locked ? (
        <Note icon={Info} title={item.needs === 'enable_local_api' ? homeWizard.title : undefined}>
          {item.needs === 'enable_local_api' ? homeWizard.text : needText(item.needs, o.locale)}
        </Note>
      ) : null}
      {picked && open ? (
        <div className={s.pair}>
          <TextField
            label={dw.manage.deviceName}
            maxLength={80}
            value={name}
            onChange={(event) => set({ name: event.currentTarget.value })}
          />
          {rooms.length ? (
            <SelectField
              label={dw.manage.deviceRoom}
              value={choice.room ?? ''}
              onChange={(event) => set({ room: event.currentTarget.value || null })}
            >
              <option value="">{dw.noRoomOption}</option>
              {rooms.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </SelectField>
          ) : null}
          {item.maker === 'shelly' ? (
            <SelectField
              label={w.found.kind}
              value={choice.kind ?? plainDeviceKind(item.deviceKind, 'power')}
              onChange={(event) => set({ kind: event.currentTarget.value as PlainDeviceKind })}
            >
              {SHELLY_KINDS.map((k) => (
                <option key={k} value={k}>
                  {formatHomeKind(k, o.locale)}
                </option>
              ))}
            </SelectField>
          ) : null}
          {locked ? (
            <TextField
              label={dw.passwordPlaceholder}
              hint={dw.needs.auth_password}
              type="password"
              autoComplete="off"
              data-1p-ignore=""
              data-lpignore="true"
              value={choice.password ?? ''}
              onChange={(event) => set({ password: event.currentTarget.value })}
            />
          ) : null}
        </div>
      ) : null}
    </li>
  );
}

/** A line for each device: on its way, added with the way to it, or what it still needs. */
export function Results({
  results,
  openDevice,
}: {
  results: readonly AddResult[];
  openDevice: (device: string) => void;
}) {
  const w = useConnectWords();
  return (
    <ul className={s.lines} aria-live="polite" data-connect-results="">
      {results.map((r) => (
        <li key={r.item.id} className={s.row} data-connect-result={r.is}>
          <Icon
            icon={
              r.is === 'added'
                ? CircleCheck
                : r.is === 'step' || r.is === 'failed'
                  ? CircleAlert
                  : LoaderCircle
            }
            size={19}
            className={
              r.is === 'added' ? a.good : r.is === 'step' || r.is === 'failed' ? s.warn : cx(s.mut, s.spin)
            }
          />
          <div className={s.words}>
            <b>{r.name}</b>
            <small className={r.is === 'step' || r.is === 'failed' ? s.warn : undefined}>
              {r.text ??
                (r.is === 'added'
                  ? [w.found.added, r.roomName].filter(Boolean).join(' · ')
                  : w.found[r.is as 'waiting' | 'adding'])}
            </small>
          </div>
          {r.device ? (
            <Button label={`${w.found.open} · ${r.name}`} onClick={() => openDevice(r.device as string)}>
              {w.found.open}
            </Button>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function Added({
  results,
  openDevice,
  close,
  again,
  next,
}: {
  next: { text: string; run: () => void } | null;
  results: readonly AddResult[];
  openDevice: (device: string) => void;
  close: () => void;
  again: (items: readonly DiscoveredDevice[]) => void;
}) {
  const w = useConnectWords();
  const frame = useConnectFrame();
  const added = results.filter((r) => r.is === 'added');
  const failed = results.filter((r) => r.is === 'failed');
  return (
    <ConnectedCard
      name={added[0]?.name ?? frame?.name ?? ''}
      title={added.length > 1 ? w.found.addedAll(added.length) : undefined}
      after={!next}
      close={close}
      data={{ 'data-home-discovery-added': String(added.length) }}
    >
      <div className={a.results}>
        {next ? (
          <Button primary onClick={next.run}>
            {next.text}
          </Button>
        ) : results.length === 1 && added[0]?.device ? (
          <Button onClick={() => openDevice(added[0]?.device as string)}>{w.found.open}</Button>
        ) : results.length > 1 ? (
          <Results results={results} openDevice={openDevice} />
        ) : null}
        {failed.length ? (
          <Button onClick={() => again(failed.map((r) => r.item))}>{w.found.again}</Button>
        ) : null}
      </div>
    </ConnectedCard>
  );
}
