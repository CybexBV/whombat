/**
 * Adding a device by its address on the web, and moving one to a new address (Home API 2.61): what to do first, the
 * address, whether what answers is theirs, and the save. The steps are `useAddressGuide`'s; this draws the one it is at.
 */
import {
  type AddressSetup,
  type AddressTarget,
  type AddressWhere,
  addressBeforeText,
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
import { ChevronDown, ChevronUp, CircleAlert, CircleCheck, CircleHelp } from 'lucide-react';
import type { FormEvent } from 'react';
import { Icon } from '../../components/Icon';
import hs from '../homeBox/Household.module.css';
import { Button, Card, Notice, useHouseholdOptions } from '../homeBox/householdParts';
import type { HomeBoxHere } from './context';
import { SelectField, TextField, useStepFocus } from './HomeConnectionParts';
import s from './HomeConnections.module.css';
import m from './HomeConnectorManage.module.css';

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
  target: AddressTarget;
  where?: AddressWhere | undefined;
  rooms: readonly { id: string; name: string }[];
  next: AddressNext;
  close: () => void;
}
interface StepProps extends Props {
  g: AddressGuideHook;
  w: ConnectorAddressWords;
}

export function HomeConnectorAddress(props: Props) {
  const { here, target, next } = props;
  const o = useHouseholdOptions();
  const w = connectorAddressWords(o.locale);
  const manage = connectorManageWords(o.locale);
  const g = useAddressGuide(here.app, target, { where: props.where, onSetup: next.setup });
  const title = useStepFocus(g.step);
  const view = g.found ? addressFoundView(g.found, target, o) : null;
  const problem = addressProblemText(g.problem, target, here.role, o.locale);
  const named = target.device ? w.change : w.add;
  const heading = {
    before: w.before.title,
    where: named,
    confirm: view?.title ?? named,
    done: g.moved
      ? fillWords(w.done.moved, { name: g.moved })
      : fillWords(manage.added, { device: g.added[0]?.name ?? target.title }),
    stopped: target.device || g.problem?.is === 'lost' ? named : manage.stopped,
  }[g.step];
  const step = { ...props, g, w };
  return (
    <section data-home-connector-address={target.family} data-step={g.step} aria-busy={!!g.busy}>
      <Card
        title={
          <span ref={title} tabIndex={-1} className={s.title}>
            {heading}
          </span>
        }
      >
        <div className={s.body}>
          {problem ? <Problem {...step} text={problem} /> : null}
          {g.busy ? (
            <div role="status" data-home-address-busy={g.busy}>
              <p>
                <b>
                  {g.busy === 'look'
                    ? fillWords(w.busy.look, { address: g.where.address.trim() })
                    : target.device
                      ? w.busy.move
                      : w.busy.add}
                </b>
              </p>
              {g.busy === 'look' ? <p className={s.hint}>{w.busy.patience}</p> : null}
              <progress className={m.wait} aria-label={named} />
            </div>
          ) : null}
          {g.step === 'before' ? (
            <>
              <p>{addressBeforeText(target.family, w)}</p>
              <div className={s.actions}>
                <Button primary onClick={g.guide.next}>
                  {w.before.next}
                </Button>
              </div>
            </>
          ) : null}
          {g.step === 'where' && g.busy !== 'look' ? <Where {...step} /> : null}
          {g.step === 'confirm' && view ? <Confirm {...step} view={view} /> : null}
          {g.step === 'done' ? <Done {...step} /> : null}
          {g.step === 'stopped' ? <Stopped {...step} /> : null}
        </div>
      </Card>
    </section>
  );
}

/** What went wrong, with the way on that the device it names has. */
function Problem({ g, w, next, text }: StepProps & { text: string }) {
  const device = addressProblemDevice(g.problem);
  const move = device?.moves ? next.move(device) : null;
  return (
    <Notice
      icon={CircleAlert}
      tone="warn"
      role="alert"
      data="address-problem"
      action={
        device?.moves ? (
          move ? (
            <Button primary onClick={() => move(g.where)}>
              {w.change}
            </Button>
          ) : undefined
        ) : device ? (
          <Button onClick={() => next.openDevice(device.id)}>{device.name}</Button>
        ) : undefined
      }
    >
      {text}
    </Notice>
  );
}

function Where({ target, g, w }: StepProps) {
  const { where, problem } = g;
  const { by, gateway } = target;
  const wrong = problem?.is === 'field' ? problem.why : null;
  const look = (event?: FormEvent) => {
    event?.preventDefault();
    g.guide.look();
  };
  const unit = by.unit ? (
    <TextField
      label={w.where.unit}
      hint={fillWords(w.where.tries, { values: addressTries(by.unit.tries, w) })}
      error={wrong === 'badUnit' ? w.where.badUnit : null}
      inputMode="numeric"
      placeholder={addressTries(by.unit.tries, w)}
      value={where.unit}
      onChange={(event) => g.guide.setWhere({ ...where, unit: event.currentTarget.value })}
    />
  ) : null;
  const more = !by.port.fixed || (unit && !gateway);
  return (
    <form className={s.body} onSubmit={look}>
      <TextField
        label={w.where.address}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        inputMode="decimal"
        value={where.address}
        onChange={(event) => g.guide.setWhere({ ...where, address: event.currentTarget.value })}
      />
      {gateway ? unit : null}
      {more ? (
        <div>
          <button
            type="button"
            className={hs.button}
            aria-expanded={g.more}
            onClick={() => g.guide.setMore(!g.more)}
          >
            {w.where.more}
            <Icon icon={g.more ? ChevronUp : ChevronDown} size={16} />
          </button>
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
              value={where.port}
              onChange={(event) => g.guide.setWhere({ ...where, port: event.currentTarget.value })}
            />
          )}
          {gateway ? null : unit}
        </>
      ) : null}
      <div className={s.actions}>
        <button type="submit" hidden />
        <Button primary disabled={!where.address.trim()} onClick={() => look()}>
          {w.where.look}
        </Button>
      </div>
    </form>
  );
}

function Confirm({ target, rooms, g, w, view }: StepProps & { view: ReturnType<typeof addressFoundView> }) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  const busy = !!g.busy;
  return (
    <>
      {view.warning ? (
        <Notice icon={CircleHelp} tone="warn" data="address-unsure">
          {view.warning}
        </Notice>
      ) : null}
      {view.facts.length ? <Facts rows={view.facts} /> : null}
      {view.readings.length ? (
        <>
          <h3>{w.found.readings}</h3>
          <Facts rows={view.readings} data="readings" />
        </>
      ) : null}
      {view.noReadings ? <p className={s.warn}>{view.noReadings}</p> : null}
      <p className={s.hint}>{view.place}</p>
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
        <>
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
        </>
      )}
      <div className={s.actions}>
        <Button disabled={busy} onClick={g.guide.reject}>
          {w.found.no}
        </Button>
        <Button primary disabled={busy} onClick={g.guide.save}>
          {view.yes}
        </Button>
      </div>
    </>
  );
}

function Facts({ rows, data }: { rows: [string, string][]; data?: string }) {
  return (
    <dl className={s.facts} data-home-address-facts={data}>
      {rows.map(([label, value]) => (
        <div key={label}>
          <dt>{label}</dt>
          <dd>{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Done({ target, g, w, next, close }: StepProps) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  return (
    <>
      {g.moved ? null : (
        <>
          <Notice
            icon={CircleCheck}
            role="status"
            data="address-added"
            action={
              target.readOnly ? undefined : (
                <Button onClick={() => next.actions(target.family)}>{manage.actions}</Button>
              )
            }
          >
            {target.readOnly ? manage.readOnly : w.done.asks}
          </Notice>
          <ul className={s.items}>
            {g.added.map((device) => (
              <li key={device.id} className={s.item}>
                <div className={s.itemHead}>
                  <b className={s.tick} style={{ cursor: 'default' }}>
                    {device.name}
                  </b>
                  <Button
                    label={`${manage.open} · ${device.name}`}
                    onClick={() => next.openDevice(device.id)}
                  >
                    {manage.open}
                  </Button>
                </div>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className={s.actions}>
        <Button primary onClick={close}>
          {manage.done}
        </Button>
      </div>
    </>
  );
}

function Stopped({ here, g, w, next, close }: StepProps) {
  const manage = connectorManageWords(useHouseholdOptions().locale);
  const why = g.problem?.is === 'refused' ? g.problem.problem : null;
  if (g.busy) return null;
  return (
    <div className={s.actions}>
      <Button onClick={close}>{manage.close}</Button>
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
    </div>
  );
}
