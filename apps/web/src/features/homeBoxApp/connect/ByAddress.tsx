/**
 * Adding a device by its address, in the connector's card, and moving one to a new address (Home API 2.61): whether what
 * answers is theirs, its name and room, and the save. The steps are `useAddressGuide`'s; this draws the one it is at.
 */
import {
  type AddressSetup,
  type AddressTarget,
  type AddressWhere,
  addressFoundView,
  addressProblemDevice,
  addressProblemText,
  addressTries,
  type ConnectorAddressWords,
  connectorAddressWords,
  connectorManageWords,
  fillWords,
} from '@whombat/client/home-box-app';
import { type AddressGuideHook, useAddressGuide } from '@whombat/client/home-box-app/react';
import { ChevronDown, CircleAlert, CircleHelp } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { cx } from '../../../components/cx';
import { Icon } from '../../../components/Icon';
import { useHouseholdOptions } from '../../homeBox/householdParts';
import type { HomeBoxHere } from '../context';
import { SelectField, TextField } from '../HomeConnectionParts';
import { AddressField } from './AddressField';
import s from './Connect.module.css';
import { ConnectedCard } from './Connected';
import { Busy, Button, LinkButton, Note, StepCard } from './frame';
import { type ConnectPlace, useStepTrail } from './place';

export interface AddressNext {
  openDevice(device: string): void;
  /** What Home may send the connector's devices. */
  actions(connector: string): void;
  /** Where the owner turns Link on. */
  settings(): void;
  /** That device's own "Change address", filled in; null when the box can't move it. */
  move(device: { id: string; name: string }): ((typed: AddressWhere) => void) | null;
  /** The connector asks more, such as a key. */
  setup(setup: AddressSetup, name: string, where: AddressWhere): void;
}
interface Props {
  here: HomeBoxHere;
  place: ConnectPlace;
  target: AddressTarget;
  /** Said already, so Home looks there at once. */
  where?: AddressWhere | undefined;
  rooms: readonly { id: string; name: string }[];
  next: AddressNext;
  close: () => void;
}
interface StepProps extends Props {
  g: AddressGuideHook;
  w: ConnectorAddressWords;
}
const STEPS = ['where', 'confirm', 'done'] as const;

export function ByAddress(props: Props) {
  const { here, place, target, next, where } = props;
  const o = useHouseholdOptions();
  const w = connectorAddressWords(o.locale);
  const manage = connectorManageWords(o.locale);
  // What to do first is on the connector's page already.
  const start = where ?? target.device?.at ?? BLANK;
  const g = useAddressGuide(here.app, target, { where: start, onSetup: next.setup });
  const { guide, step } = g;
  const shown = step === 'confirm' || step === 'done' ? step : 'where';
  const ready = useStepTrail(place, STEPS, shown, () => guide.reject());
  const begun = useRef<typeof guide | null>(null);
  const moved = useRef(false);
  if (step !== 'where' || g.problem) moved.current = true;
  useEffect(() => {
    if (!where || !ready || moved.current || begun.current === guide || !here.app) return;
    // A moment later, so a page that opens twice in development doesn't ask twice.
    const timer = setTimeout(() => {
      begun.current = guide;
      guide.look();
    });
    return () => clearTimeout(timer);
  }, [where, ready, guide, here.app]);

  // The look the person already asked for starts in a moment. A form in between would only flash.
  const starting = !!where && !moved.current && !g.busy && !!here.app;
  const looking = starting || g.busy === 'look';
  const view = g.found ? addressFoundView(g.found, target, o) : null;
  const problem = addressProblemText(g.problem, target, here.role, o.locale);
  const named = target.device ? w.change : w.add;
  const all = { ...props, g, w };
  const data = { 'data-home-connector-address': target.family, 'data-step': step };
  if (step === 'done') return <Done {...all} data={data} />;
  const title =
    step === 'confirm' ? (view?.title ?? named) : step === 'stopped' && !g.busy ? manage.stopped : named;
  return (
    <StepCard
      id={step}
      title={title}
      step={target.device ? 'repair' : step === 'confirm' ? 'check' : 'find'}
      // One without a check of its own is still being found: its key or its name comes after the yes.
      lit={step === 'confirm' ? ['check', 'find'] : undefined}
      steps={!target.device}
      problem={g.problem?.is === 'refused' ? g.problem.problem : null}
      address={g.where.address}
      busy={!!g.busy}
      data={data}
    >
      {problem ? <Problem {...all} text={problem} /> : null}
      {g.busy || starting ? (
        <div data-home-address-busy={g.busy ?? 'look'}>
          <Busy>
            {looking
              ? `${fillWords(w.busy.look, { address: g.where.address.trim() })} ${w.busy.patience}`
              : target.device
                ? w.busy.move
                : w.busy.add}
          </Busy>
        </div>
      ) : null}
      {step === 'where' && !looking ? <Where {...all} /> : null}
      {step === 'confirm' && view ? <Confirm {...all} view={view} /> : null}
      {step === 'stopped' ? <Stopped {...all} /> : null}
    </StepCard>
  );
}
const BLANK: AddressWhere = { address: '', port: '', unit: '' };

/** What went wrong, with the way on that the device it names has. */
function Problem({ g, w, next, text }: StepProps & { text: string }) {
  const device = addressProblemDevice(g.problem);
  const move = device?.moves ? next.move(device) : null;
  return (
    <div className={s.part} data-household-notice="address-problem" role="alert">
      <Note icon={CircleAlert} tone="warn">
        {text}
      </Note>
      {device?.moves ? (
        move ? (
          <div className={s.actions}>
            <Button primary onClick={() => move(g.where)}>
              {w.change}
            </Button>
          </div>
        ) : null
      ) : device ? (
        <div className={s.actions}>
          <Button onClick={() => next.openDevice(device.id)}>{device.name}</Button>
        </div>
      ) : null}
    </div>
  );
}

function Where({ target, g, w }: StepProps) {
  const { problem, guide } = g;
  const { by, gateway } = target;
  const wrong = problem?.is === 'field' ? problem.why : null;
  const set = (patch: Partial<AddressWhere>) => guide.setWhere({ ...guide.state().where, ...patch });
  const unit = by.unit ? (
    <TextField
      label={w.where.unit}
      hint={fillWords(w.where.tries, { values: addressTries(by.unit.tries, w) })}
      error={wrong === 'badUnit' ? w.where.badUnit : null}
      inputMode="numeric"
      placeholder={addressTries(by.unit.tries, w)}
      value={g.where.unit}
      onChange={(event) => set({ unit: event.currentTarget.value })}
    />
  ) : null;
  const more = !by.port.fixed || (unit && !gateway);
  return (
    <AddressField
      initial={g.where.address}
      focus={!g.where.address}
      onAddress={(address) => {
        set({ address });
        guide.look();
      }}
    >
      {gateway ? unit : null}
      {more ? (
        <div>
          <LinkButton aria-expanded={g.more} onClick={() => guide.setMore(!g.more)}>
            {w.where.more}
            <Icon icon={ChevronDown} size={16} className={g.more ? s.up : undefined} />
          </LinkButton>
        </div>
      ) : null}
      {more && g.more ? (
        <>
          {by.port.fixed ? null : (
            <TextField
              label={w.where.port}
              hint={fillWords(w.where.tries, { values: addressTries(by.port.tries, w) })}
              error={wrong === 'badPort' ? w.where.badPort : null}
              inputMode="numeric"
              placeholder={addressTries(by.port.tries, w)}
              value={g.where.port}
              onChange={(event) => set({ port: event.currentTarget.value })}
            />
          )}
          {gateway ? null : unit}
        </>
      ) : null}
    </AddressField>
  );
}

function Confirm({ target, rooms, g, w, view }: StepProps & { view: ReturnType<typeof addressFoundView> }) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  const busy = !!g.busy;
  return (
    <>
      {view.warning ? (
        <Note icon={CircleHelp} tone="warn" data="address-unsure">
          {view.warning}
        </Note>
      ) : null}
      {view.readings.length ? <Facts rows={view.readings} data="readings" big /> : null}
      {view.facts.length ? <Facts rows={view.facts} /> : null}
      {view.noReadings ? <p className={s.warn}>{view.noReadings}</p> : null}
      <p className={cx(s.small, s.mut)}>{view.place}</p>
      {target.device ? (
        <>
          <p>
            <b>{target.device.name}</b> · {view.stays}
          </p>
          {view.same ? (
            <p>
              <b>{view.same}</b>
            </p>
          ) : null}
        </>
      ) : (
        <div className={s.pair}>
          <TextField
            label={manage.name}
            maxLength={80}
            value={g.name}
            disabled={busy}
            onChange={(event) => g.guide.setName(event.currentTarget.value)}
          />
          <SelectField
            label={manage.room}
            value={g.room ?? ''}
            disabled={busy}
            onChange={(event) => g.guide.setRoom(event.currentTarget.value || null)}
          >
            <option value="">{manage.noRoom}</option>
            {rooms.map((r) => (
              <option key={r.id} value={r.id}>
                {r.name}
              </option>
            ))}
          </SelectField>
        </div>
      )}
      <div className={s.actions}>
        <Button primary disabled={busy} onClick={g.guide.save}>
          {view.yes}
        </Button>
        <Button disabled={busy} onClick={g.guide.reject}>
          {w.found.no}
        </Button>
      </div>
    </>
  );
}

function Facts({ rows, data, big }: { rows: [string, string][]; data?: string; big?: boolean }) {
  return (
    <dl className={big ? s.readings : s.facts} data-home-address-facts={data}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Done({ target, g, w, next, close, data }: StepProps & { data: Record<`data-${string}`, string> }) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  const name = g.moved ?? g.added[0]?.name ?? target.title;
  return (
    <ConnectedCard
      name={name}
      title={g.moved ? fillWords(w.done.moved, { name }) : undefined}
      after={!g.moved}
      close={close}
      data={data}
    >
      {g.moved ? null : (
        <>
          <p className={s.mut}>{target.readOnly ? manage.readOnly : w.done.asks}</p>
          <div className={s.actions}>
            {g.added.map((device) => (
              <Button
                key={device.id}
                label={`${manage.open} · ${device.name}`}
                onClick={() => next.openDevice(device.id)}
              >
                {g.added.length > 1 ? device.name : manage.open}
              </Button>
            ))}
            {target.readOnly ? null : (
              <Button onClick={() => next.actions(target.family)}>{manage.actions}</Button>
            )}
          </div>
        </>
      )}
    </ConnectedCard>
  );
}

function Stopped({ here, g, w, next, close }: StepProps) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  const why = g.problem?.is === 'refused' ? g.problem.problem : null;
  if (g.busy) return null;
  return (
    <div className={s.actions}>
      {why === 'expired' ? (
        <Button primary onClick={g.guide.look}>
          {w.lookAgain}
        </Button>
      ) : null}
      {why === 'link_off' && here.role === 'owner' ? (
        <Button primary onClick={next.settings}>
          {manage.settings}
        </Button>
      ) : null}
      <Button onClick={close}>{manage.close}</Button>
    </div>
  );
}
