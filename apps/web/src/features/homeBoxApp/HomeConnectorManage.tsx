import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  type ConnectorManage,
  type ConnectorManageAction,
  type ConnectorManagePanel,
  type ConnectorRemovalImpact,
  homeHouseholdWords,
} from '@whombat/client/home-box-app';
import type { HomeConnectorStep } from '@whombat/core';
import {
  Check,
  CircleAlert,
  CircleCheck,
  LoaderCircle,
  LockKeyhole,
  RefreshCw,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { useId, useLayoutEffect, useRef } from 'react';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Input } from '../../components/Input';
import { useWebI18n } from '../../i18n/provider';
import hs from '../homeBox/Household.module.css';
import { Button, Card, MoreButton, Notice, StateNotice, Tag } from '../homeBox/householdParts';
import { ConnectedCard } from './connect/Connected';
import { StepCard } from './connect/frame';
import { useHomeBoxHere } from './context';
import s from './HomeConnectorManage.module.css';

interface Props {
  manager: ConnectorManage;
  learning: (() => void) | null;
  settings: () => void;
  openDevice: (device: string) => void;
}

type Words = ConnectorManage['words'];
type Panel<K extends ConnectorManagePanel['kind']> = Extract<ConnectorManagePanel, { kind: K }>;

const STEP_OF: Partial<Record<ConnectorManagePanel['kind'], HomeConnectorStep>> = {
  install: 'find',
  step: 'sign_in',
  added: 'done',
};

/** Adding a ready-made connector's device, and what an installed one may do, as the steps of its connector's card. */
export function HomeConnectorManage({ manager, learning, settings, openDevice }: Props) {
  const p = manager.panel;
  const w = manager.words;
  if (!p) return null;
  const busy = manager.busy || p.kind === 'busy';
  const leave = (next?: () => void) => {
    manager.close();
    next?.();
  };
  if (p.kind === 'added')
    return (
      <ConnectedCard
        name={p.devices[0]?.name ?? ''}
        close={() => leave()}
        data={{ 'data-home-connector-manage': 'added' }}
      >
        <p className={s.note}>{w.newActions}</p>
        <ul className={s.devices}>
          {p.devices.map((device) => (
            <li className={hs.row} key={device.id}>
              <strong className={hs.flex}>{device.name}</strong>
              <Button label={`${w.open} · ${device.name}`} onClick={() => leave(() => openDevice(device.id))}>
                {w.open}
              </Button>
            </li>
          ))}
        </ul>
      </ConnectedCard>
    );
  const adding = p.kind === 'install' || p.kind === 'step' || (p.kind === 'busy' && !!manager.busy);
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Escape leaves the step, as its own buttons do
    <div
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || event.defaultPrevented || busy) return;
        event.stopPropagation();
        if (p.kind === 'remove') void p.back();
        else leave();
      }}
    >
      <StepCard
        id={p.key}
        title={p.title}
        step={STEP_OF[p.kind] ?? 'page'}
        steps={adding}
        focus
        busy={busy}
        className={cx(hs.root, s.panel)}
        data={{ 'data-home-connector-manage': p.kind }}
      >
        {busy ? (
          <Icon icon={LoaderCircle} className={s.spin} size={22} />
        ) : (
          <Body key={p.key} panel={p} w={w} learning={learning} settings={settings} leave={leave} />
        )}
      </StepCard>
    </div>
  );
}

function Body({
  panel: p,
  w,
  learning,
  settings,
  leave,
}: Pick<Props, 'learning' | 'settings'> & {
  panel: ConnectorManagePanel;
  w: Words;
  leave: (next?: () => void) => void;
}) {
  switch (p.kind) {
    case 'install':
    case 'step':
      return <SetupForm panel={p} w={w} close={() => leave()} />;
    case 'installed':
      return (
        <Installed panel={p} w={w} learning={learning && (() => leave(learning))} close={() => leave()} />
      );
    case 'remove':
      return (
        <>
          <Notice tone="warn" icon={CircleAlert}>
            {w.removeDetail}
          </Notice>
          <Impact w={w} impact={p.impact} />
          <div className={s.footer}>
            <Button className={s.remove} icon={Trash2} onClick={() => void p.confirm()}>
              {w.remove}
            </Button>
            <Button onClick={() => void p.back()}>{w.cancel}</Button>
          </div>
        </>
      );
    case 'error':
      return (
        <>
          {p.detail && (
            <Notice role="alert" tone="bad" icon={CircleAlert}>
              {p.detail}
            </Notice>
          )}
          <div className={s.footer}>
            {p.settings && (
              <Button primary onClick={() => leave(settings)}>
                {w.settings}
              </Button>
            )}
            {p.again && (
              <Button primary onClick={() => p.again?.()}>
                {w.again}
              </Button>
            )}
            <Button onClick={() => leave()}>{w.close}</Button>
          </div>
        </>
      );
    case 'removed':
      return (
        <>
          {p.notice && (
            <Notice tone="warn" icon={CircleAlert} role="status">
              {p.notice}
            </Notice>
          )}
          <div className={s.footer}>
            <Button primary onClick={() => leave()}>
              {w.done}
            </Button>
          </div>
        </>
      );
    default:
      return null;
  }
}

function Placement({ panel: p, w }: { panel: Panel<'install'>; w: Words }) {
  const here = useHomeBoxHere();
  const rooms = useHomeOverview(here?.api ?? null);
  const { tag } = useWebI18n();
  const id = useId();
  return (
    <Card title={p.name} level={3}>
      {(p.model || p.address) && (
        <div className={s.identity}>
          {p.model && <span>{p.model}</span>}
          {p.address && <span className={s.address}>{p.address}</span>}
        </div>
      )}
      <Notice icon={ShieldCheck}>
        <span className={s.line}>{w.ready}</span>
        <span className={s.line}>{w.link}</span>
      </Notice>
      <p>{w.placement}</p>
      <div className={s.placement}>
        <label className={s.field} htmlFor={`${id}-name`}>
          {w.name}
          <Input name="name" id={`${id}-name`} autoComplete="off" maxLength={80} placeholder={p.name} />
        </label>
        <label className={s.field} htmlFor={`${id}-room`}>
          {w.room}
          <select name="room" id={`${id}-room`} defaultValue="" autoComplete="off" disabled={rooms.isLoading}>
            <option value="">{rooms.isLoading ? w.checking : w.noRoom}</option>
            {rooms.data?.floors.flatMap((floor) =>
              floor.rooms.map((room) => (
                <option key={room.id} value={room.id}>
                  {room.name} · {floor.name}
                </option>
              )),
            )}
          </select>
        </label>
      </div>
      {rooms.isError && !rooms.data && (
        <StateNotice
          read={{ status: 'error' }}
          w={homeHouseholdWords(tag)}
          onRetry={() => void rooms.refetch()}
        />
      )}
    </Card>
  );
}

function clearInputs(form: HTMLFormElement) {
  // A field may itself be named "reset".
  for (const control of form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')) {
    control.value = '';
  }
}

function SetupForm({
  panel: p,
  w,
  close,
}: {
  panel: Panel<'install' | 'step'>;
  w: Words;
  close: () => void;
}) {
  const id = useId();
  const form = useRef<HTMLFormElement>(null);
  const primary = p.kind === 'install' ? w.add : p.primary;

  // A password manager can take focus while the page stays visible. Keep answers only in the
  // current inputs and clear them when the page hides or this step ends.
  useLayoutEffect(() => {
    const node = form.current;
    if (!node) return;
    const clear = () => clearInputs(node);
    const visibility = () => {
      if (document.hidden) clear();
    };
    window.addEventListener('pagehide', clear);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      clear();
      window.removeEventListener('pagehide', clear);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, []);

  function submit() {
    const node = form.current;
    if (!node) return;
    const data = new FormData(node);
    clearInputs(node);
    if (p.kind === 'install') {
      const name = String(data.get('name') ?? '').trim();
      const room = String(data.get('room') ?? '') || null;
      void p.submit(name ? { name, room } : { room });
    } else if (p.fields.length) {
      const answers = Object.fromEntries(p.fields.map(({ key }) => [key, String(data.get(key) ?? '')]));
      void p.submit?.(answers);
    } else {
      void p.submit?.();
    }
  }

  return (
    <form
      key={p.key}
      ref={form}
      autoComplete="off"
      onSubmit={(event) => event.preventDefault()}
      aria-label={p.title}
    >
      {p.error && (
        <Notice role="alert" tone="bad" icon={CircleAlert}>
          {p.error}
        </Notice>
      )}
      {p.kind === 'install' ? (
        <Placement panel={p} w={w} />
      ) : (
        <Card title={p.connector} level={3} extra={<Tag>{p.progress}</Tag>}>
          {p.detail && <p className={s.detail}>{p.detail}</p>}
          {p.remaining && (
            <p role="timer" className={s.remaining}>
              {p.remaining}
            </p>
          )}
          {p.step === 'wait' && <progress className={s.wait} aria-label={p.progress} />}
          {p.fields.length > 0 && (
            <>
              <Notice icon={LockKeyhole}>{w.private}</Notice>
              <div className={s.fields}>
                {p.fields.map((field) => (
                  <label key={field.key} htmlFor={`${id}-${field.key}`} className={s.field}>
                    <span className={s.detail}>{field.label}</span>
                    <Input
                      id={`${id}-${field.key}`}
                      name={field.key}
                      type={field.secret ? 'password' : 'text'}
                      inputMode={field.digits ? 'numeric' : 'text'}
                      maxLength={field.maxLength}
                      autoComplete="off"
                      autoCapitalize="none"
                      autoCorrect="off"
                      spellCheck={false}
                    />
                  </label>
                ))}
              </div>
            </>
          )}
        </Card>
      )}
      <div className={s.footer}>
        {primary && p.submit && (
          <Button primary onClick={submit}>
            {primary}
          </Button>
        )}
        <Button onClick={() => close()}>{w.close}</Button>
      </div>
    </form>
  );
}

function Installed({
  panel: p,
  w,
  learning,
  close,
}: {
  panel: Panel<'installed'>;
  w: Words;
  learning: Props['learning'];
  close: () => void;
}) {
  return (
    <>
      {p.notice && (
        <Notice icon={CircleCheck} role="status">
          {p.notice}
        </Notice>
      )}
      <div className={s.summary}>
        <Tag>{p.version}</Tag>
        {p.maintenance && <p>{p.maintenance}</p>}
        {p.learning && learning && <MoreButton onClick={() => learning()}>{w.learning}</MoreButton>}
      </div>
      <Card
        title={w.actions}
        level={3}
        extra={
          <Button icon={RefreshCw} onClick={() => void p.refresh()}>
            {w.refresh}
          </Button>
        }
      >
        <p>{p.actions.length ? w.actionScope : w.readOnly}</p>
        {p.actions.map((action) => (
          <Permission key={action.action} action={action} />
        ))}
      </Card>
      {!p.reviewRemoval && p.removalBlocked && (
        <Notice icon={CircleAlert} tone="warn">
          {p.removalBlocked}
        </Notice>
      )}
      <div className={s.footer}>
        <Button primary onClick={() => close()}>
          {w.close}
        </Button>
        {p.reviewRemoval && <Button onClick={() => void p.reviewRemoval?.()}>{w.review}</Button>}
      </div>
    </>
  );
}

function Permission({ action }: { action: ConnectorManageAction }) {
  const ask = action.choices.some((choice) => choice.selected && choice.permission === 'ask');
  const id = useId();
  return (
    <div className={s.permission}>
      <div className={s.explanation}>
        <h4 className={s.label} id={id}>
          {action.label}
        </h4>
        <p className={s.note} id={`${id}-note`}>
          {action.note}
        </p>
        {(ask || action.hint) && (
          <div className={s.hint} id={`${id}-hint`}>
            {ask && (
              <span className={s.dots} aria-hidden="true">
                {[1, 2, 3].map((n) => (
                  <span key={n} data-filled={n <= Math.min(3, action.confirmedUses)} />
                ))}
              </span>
            )}
            {action.hint}
          </div>
        )}
      </div>
      <fieldset
        className={s.choices}
        aria-labelledby={id}
        aria-describedby={action.hint ? `${id}-note ${id}-hint` : `${id}-note`}
      >
        {action.choices.map((choice) => (
          <button
            type="button"
            key={choice.permission}
            className={hs.button}
            aria-pressed={choice.selected}
            disabled={choice.selected}
            onClick={() => void choice.run()}
          >
            {choice.selected && <Icon icon={Check} />}
            {choice.label}
          </button>
        ))}
      </fieldset>
    </div>
  );
}

function Impact({ w, impact }: { w: Words; impact: ConnectorRemovalImpact }) {
  return (
    <div className={s.impact}>
      <ImpactList
        title={w.devices}
        rows={impact.devices.map((device) => ({ ...device, detail: device.roomName }))}
        empty={w.noDevices}
      />
      <ImpactList
        title={w.routines}
        rows={impact.routines.map((routine) => ({ ...routine, detail: routine.on ? w.on : w.off }))}
        empty={w.noRoutines}
      />
      <ImpactList title={w.scenes} rows={impact.scenes} empty={w.noScenes} />
      {!!impact.helpers.length && <ImpactList title={w.helpers} rows={impact.helpers} />}
    </div>
  );
}

function ImpactList({
  title,
  rows,
  empty,
}: {
  title: string;
  rows: { id: string; name: string; detail?: string | null }[];
  empty?: string;
}) {
  return (
    <Card title={title} level={3}>
      {rows.length ? (
        <ul className={s.list}>
          {rows.map((row) => (
            <li key={row.id}>
              <span>{row.name}</span>
              {row.detail && <span className={s.note}>{row.detail}</span>}
            </li>
          ))}
        </ul>
      ) : (
        <p className={s.note}>{empty}</p>
      )}
    </Card>
  );
}
