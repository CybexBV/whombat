/**
 * Adding a device straight to a Home box on the web (Home API 2.8): Zigbee (the stick, a join window with its countdown,
 * each device as it joins, named and put in a room), a Philips Hue Bridge (its button pressed, then its lights) and a
 * Matter device (its pairing code, the steps as they happen and what went wrong in plain words). Owners and admins,
 * on the Discovery page, beside what the Home box found on the network.
 */
import { formatHomeKind, type HomeViewOptions } from '@whombat/client/home-box';
import {
  type ConnectorDirectoryAction,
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
import { Check, ChevronRight, Circle, CircleAlert, LoaderCircle, Plus, X } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { cx } from '../../components/cx';
import { Icon } from '../../components/Icon';
import { Modal } from '../../components/Modal';
import { useToast } from '../../components/Toast';
import type { HomeBoxHere } from '../homeBoxApp/context';
import { EverydayMatterGuide } from './EverydayMatterGuide';
import a from './HomeAddDevice.module.css';
import { HomeBrandMark } from './HomeBrandMark';
import ds from './HomeDiscovery.module.css';

type Room = { id: string; name: string };
type Device = Extract<ConnectorDirectoryAction, { kind: 'device' }>;

// The advanced list uses the same device routes as Connectors, including the guided Hue path.
export function AddDeviceCard({
  o,
  choices,
  choose,
}: {
  o: HomeViewOptions;
  choices: Partial<Record<Device['maker'], ConnectorDirectoryAction>>;
  choose: (action: ConnectorDirectoryAction) => void;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const tiles = [
    { kind: 'zigbee', brand: 'zigbee', title: w.add.zigbee, sub: w.add.zigbeeSub },
    { kind: 'hue', brand: 'philips-hue', title: w.add.hue, sub: w.add.hueSub },
    { kind: 'matter', brand: 'matter', title: w.add.matter, sub: w.add.matterSub },
  ] as const;
  return (
    <section className={ds.card} data-home-add-device="">
      <div className={ds.groupHead}>
        <span className={ds.brandTile} aria-hidden="true">
          <Icon icon={Plus} size={18} />
        </span>
        <div>
          <h2 className={ds.groupTitle}>{w.add.title}</h2>
          <span className={ds.groupMeta}>{w.add.lead}</span>
        </div>
      </div>
      <div className={a.tiles}>
        {tiles.map((t) => {
          const action = choices[t.kind];
          return action ? (
            <button
              key={t.kind}
              type="button"
              className={a.tile}
              onClick={() => choose(action)}
              data-home-add={t.kind}
            >
              <HomeBrandMark brand={t.brand} size={20} tile />
              <span className={ds.itemInfo}>
                <span className={ds.itemName}>{t.title}</span>
                <span className={a.tileSub}>{t.sub}</span>
              </span>
              <Icon icon={ChevronRight} size={16} />
            </button>
          ) : null;
        })}
      </div>
    </section>
  );
}

export function DeviceSetupDialog({
  here,
  rooms,
  o,
  action,
  close,
}: {
  here: HomeBoxHere;
  rooms: readonly Room[];
  o: HomeViewOptions;
  action: Device;
  close: () => void;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const { maker, item } = action;
  const title = w[maker].title;
  const bridgeId = item?.hardwareId;
  return (
    <Modal open onOpenChange={(open) => !open && close()} title={title} padded={false}>
      <div className={a.flow}>
        <div className={a.flowHead}>
          <HomeBrandMark brand={maker === 'hue' ? 'philips-hue' : maker} size={20} tile />
          <h2 className={a.flowTitle}>{title}</h2>
          <button type="button" className={a.close} aria-label={w.add.close} onClick={close}>
            <Icon icon={X} size={18} />
          </button>
        </div>
        {item && (
          <p className={ds.muted}>
            {item.name} · {item.address}
          </p>
        )}
        {maker === 'zigbee' ? <ZigbeeFlow here={here} rooms={rooms} o={o} /> : null}
        {maker === 'hue' ? (
          <HueFlow
            here={here}
            o={o}
            address={item?.address ?? ''}
            {...(bridgeId && /^[A-Fa-f0-9]{12,16}$/.test(bridgeId) ? { bridgeId } : {})}
          />
        ) : null}
        {maker === 'matter' ? <MatterFlow here={here} rooms={rooms} o={o} /> : null}
      </div>
    </Modal>
  );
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

function ZigbeeFlow({ here, rooms, o }: { here: HomeBoxHere; rooms: readonly Room[]; o: HomeViewOptions }) {
  const w = homeDeviceSetupWords(o.locale);
  const toast = useToast();
  const status = useHomeZigbee(here.app);
  const permit = useHomeZigbeePermitJoin(here.app);
  const [joined, setJoined] = useState<Joined[]>([]);
  const [left, setLeft] = useState(false);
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

  const s = status.data;
  return (
    <div className={a.flowBody} data-home-zigbee="">
      {status.error ? (
        <p className={ds.feedbackWarn} role="alert">
          {homeAppErrorText(status.error, { locale: o.locale })}
        </p>
      ) : null}
      {s ? (
        <div className={a.stick}>
          <span className={cx(a.dot, s.adapterFound && s.on ? a.dotOk : a.dotOff)} aria-hidden="true" />
          <span className={ds.itemInfo}>
            <span className={ds.itemName}>
              {!s.adapterFound
                ? w.zigbee.noStick
                : !s.on
                  ? w.zigbee.off
                  : s.channel !== null
                    ? w.zigbee.stick.replace('{channel}', String(s.channel))
                    : w.zigbee.stickNoChannel}
            </span>
            {s.adapterFound ? <span className={a.tileSub}>{w.zigbee.devices(s.devices)}</span> : null}
          </span>
        </div>
      ) : null}
      {s?.adapterFound && s.on ? (
        <>
          <p className={ds.muted}>{w.zigbee.hint}</p>
          {open ? (
            <div className={a.countdown} aria-live="polite" data-home-zigbee-open="">
              <Icon icon={LoaderCircle} size={16} className={a.spin} />
              <span>{w.zigbee.looking.replace('{time}', formatCountdown(secondsLeft))}</span>
              <Button variant="secondary" size="sm" disabled={permit.isPending} onClick={() => join(0)}>
                {w.zigbee.stop}
              </Button>
            </div>
          ) : (
            <div className={ds.codeRow}>
              <Button
                variant="primary"
                size="sm"
                disabled={permit.isPending}
                onClick={() => join(ZIGBEE_JOIN_SECONDS)}
                data-home-zigbee-join=""
              >
                {w.zigbee.open}
              </Button>
              <span className={ds.muted}>{w.zigbee.closed}</span>
            </div>
          )}
          <h3 className={a.subTitle}>{w.zigbee.joinedTitle}</h3>
          {joined.length === 0 ? (
            <p className={ds.muted}>{w.zigbee.nothingYet}</p>
          ) : (
            <div className={a.list}>
              {joined.map((j) => (
                <NameRoomRow
                  key={j.device}
                  here={here}
                  device={j.device}
                  name={j.name}
                  sub={j.model}
                  rooms={rooms}
                  o={o}
                />
              ))}
            </div>
          )}
          {left ? <p className={ds.muted}>{w.zigbee.left}</p> : null}
        </>
      ) : null}
    </div>
  );
}

/** A device just added: its name and room, saved with `devices.update`. */
function NameRoomRow({
  here,
  device,
  name: initialName,
  sub,
  rooms,
  o,
}: {
  here: HomeBoxHere;
  device: string;
  name: string;
  sub: string | null;
  rooms: readonly Room[];
  o: HomeViewOptions;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const toast = useToast();
  const update = useHomeDeviceChanges(here.app).update;
  // A device's save result belongs to this form. It must not follow someone into a different review.
  const saved = useRef<number | null>(null);
  useEffect(
    () => () => {
      if (saved.current !== null) toast.dismiss(saved.current);
    },
    [toast],
  );
  const [name, setName] = useState(initialName);
  const [room, setRoom] = useState('');
  const save = (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    update.mutate(
      { device, name: name.trim(), room: room || null },
      {
        onSuccess: () => {
          saved.current = toast.show(w.add.saved);
        },
        onError: (err) => toast.show(homeAppErrorText(err, { locale: o.locale })),
      },
    );
  };
  return (
    <form className={a.joined} onSubmit={save} data-home-joined={device}>
      <span className={a.joinedIcon} aria-hidden="true">
        <Icon icon={Check} size={14} />
      </span>
      <label className={a.grow}>
        <span className={a.srOnly}>{w.add.name}</span>
        <input
          className={ds.input}
          value={name}
          onChange={(e) => setName(e.target.value)}
          aria-label={w.add.name}
          required
        />
        {sub ? <span className={a.tileSub}>{sub}</span> : null}
      </label>
      {rooms.length > 0 ? (
        <select
          className={ds.select}
          value={room}
          aria-label={w.add.room}
          onChange={(e) => setRoom(e.target.value)}
        >
          <option value="">{w.add.noRoom}</option>
          {rooms.map((r) => (
            <option key={r.id} value={r.id}>
              {r.name}
            </option>
          ))}
        </select>
      ) : null}
      <Button type="submit" variant="secondary" size="sm" disabled={update.isPending}>
        {w.add.save}
      </Button>
    </form>
  );
}

/* Hue ------------------------------------------------------------------------------------------------------------ */

function HueFlow({
  here,
  o,
  address: initialAddress,
  bridgeId,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  address: string;
  bridgeId?: string;
}) {
  const w = homeDeviceSetupWords(o.locale);
  const [address, setAddress] = useState(initialAddress);
  const pair = useHomeHuePair(here.app);
  const st = pair.state;
  const start = (e?: FormEvent) => {
    e?.preventDefault();
    if (!address.trim()) return;
    void pair.start({ address: address.trim(), ...(bridgeId ? { bridgeId } : {}) });
  };
  // Opening a discovered bridge is a review. Only submitting the form may ask it to pair.
  if (st.phase === 'paired') {
    const out = st.out;
    return (
      <div className={a.flowBody} data-home-hue="paired">
        <p className={ds.feedbackOk}>
          {out.name ? w.hue.paired.replace('{name}', out.name) : w.hue.pairedNoName}
        </p>
        {out.devices.length === 0 ? (
          <p className={ds.muted}>{w.hue.noneFound}</p>
        ) : (
          <>
            <h3 className={a.subTitle}>{w.hue.found(out.devices.length)}</h3>
            <div className={a.list}>
              {out.devices.map((d) => (
                <div key={d.id} className={a.joined}>
                  <span className={a.joinedIcon} aria-hidden="true">
                    <Icon icon={Check} size={14} />
                  </span>
                  <span className={ds.itemInfo}>
                    <span className={ds.itemName}>{d.name}</span>
                    <span className={a.tileSub}>
                      {[formatHomeKind(d.kind, o.locale), d.roomName].filter(Boolean).join(' · ')}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </div>
    );
  }
  const waiting = st.phase === 'press_button' || st.phase === 'asking';
  return (
    <div className={a.flowBody} data-home-hue={st.phase}>
      {waiting && st.phase === 'press_button' ? (
        <div className={a.press} aria-live="polite">
          <span className={a.pressRing} aria-hidden="true" />
          <div>
            <h3 className={a.subTitle}>{w.hue.pressTitle}</h3>
            <p className={ds.muted}>{w.hue.pressText}</p>
            <p className={a.waiting}>
              <Icon icon={LoaderCircle} size={14} className={a.spin} />
              {w.hue.waiting}
            </p>
          </div>
        </div>
      ) : (
        <form onSubmit={start}>
          <label className={ds.field}>
            {w.hue.address}
            <input
              className={cx(ds.input, ds.inputMono)}
              value={address}
              readOnly={!!initialAddress}
              autoComplete="off"
              placeholder="10.100.20.40"
              onChange={(e) => setAddress(e.target.value)}
              required
            />
            <span className={a.tileSub}>{w.hue.addressHint}</span>
          </label>
          {st.phase === 'too_long' ? (
            <p className={ds.feedbackWarn} role="alert">
              {w.hue.tooLong}
            </p>
          ) : null}
          {st.phase === 'failed' ? (
            <p className={ds.feedbackWarn} role="alert">
              {homeAppErrorText(st.error, { locale: o.locale })}
            </p>
          ) : null}
          <div className={ds.codeRow}>
            <Button type="submit" variant="primary" size="sm" disabled={st.phase === 'asking'}>
              {st.phase === 'too_long' || st.phase === 'failed' ? w.hue.tryAgain : w.hue.pair}
            </Button>
          </div>
        </form>
      )}
    </div>
  );
}

/* Matter --------------------------------------------------------------------------------------------------------- */

function MatterFlow({ here, rooms, o }: { here: HomeBoxHere; rooms: readonly Room[]; o: HomeViewOptions }) {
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

  if (commission.isSuccess && commission.data) {
    return (
      <div className={a.flowBody} data-home-matter="done">
        {view ? <MatterSteps view={view} /> : null}
        <p className={ds.feedbackOk}>{w.matter.added.replace('{name}', commission.data.device.name)}</p>
        <div className={ds.codeRow}>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => {
              commission.reset();
              setCode('');
              setName('');
            }}
          >
            {w.matter.another}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className={a.flowBody} data-home-matter={commission.isPending ? 'adding' : 'code'}>
      {view && (commission.isPending || view.failed) ? <MatterSteps view={view} /> : null}
      {view?.problem ? (
        <p className={ds.feedbackWarn} role="alert" data-home-matter-problem={p.problem ?? ''}>
          {view.problem}
        </p>
      ) : null}
      {otherError ? (
        <p className={ds.feedbackWarn} role="alert">
          {otherError}
        </p>
      ) : null}
      {commission.isPending ? null : (
        <form onSubmit={submit}>
          <div className={ds.formGrid}>
            <label className={ds.field}>
              {w.matter.code}
              <input
                className={cx(ds.input, ds.inputMono)}
                value={code}
                type="password"
                autoCapitalize="none"
                spellCheck={false}
                inputMode="text"
                autoComplete="off"
                placeholder="3497-011-2332"
                aria-invalid={invalid || undefined}
                onChange={(e) => setCode(e.target.value)}
                required
                data-home-matter-code=""
              />
            </label>
            <label className={ds.field}>
              {w.matter.nameOptional}
              <input className={ds.input} value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            {rooms.length > 0 ? (
              <label className={ds.field}>
                {w.add.room}
                <select className={ds.select} value={room} onChange={(e) => setRoom(e.target.value)}>
                  <option value="">{w.add.noRoom}</option>
                  {rooms.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <p className={a.tileSub}>{w.matter.codeHint}</p>
          {invalid ? (
            <p className={ds.feedbackWarn} role="alert">
              {w.matter.invalid}
            </p>
          ) : null}
          <div className={ds.codeRow}>
            <Button type="submit" variant="primary" size="sm">
              {w.matter.start}
            </Button>
          </div>
        </form>
      )}
      <EverydayMatterGuide locale={o.locale} problem={p.problem ?? null} />
    </div>
  );
}

function MatterSteps({ view }: { view: ReturnType<typeof matterProgress> }) {
  return (
    <ol className={a.steps} aria-live="polite" data-home-matter-steps="">
      {view.steps.map((s) => (
        <li key={s.step} className={cx(a.step, a[s.state])} data-state={s.state}>
          <Icon
            icon={
              s.state === 'done'
                ? Check
                : s.state === 'now'
                  ? LoaderCircle
                  : s.state === 'failed'
                    ? CircleAlert
                    : Circle
            }
            size={15}
            className={s.state === 'now' ? a.spin : undefined}
          />
          {s.label}
        </li>
      ))}
    </ol>
  );
}

/** HomeWizard's own instruction: where to switch on its local API, under a meter that needs it. */
export function HomeWizardHelp({ o }: { o: HomeViewOptions }) {
  const w = homeDeviceSetupWords(o.locale).homeWizard;
  return (
    <span className={a.help} data-home-homewizard-help="">
      <b className={a.helpTitle}>{w.title}</b>
      {w.text}
    </span>
  );
}
