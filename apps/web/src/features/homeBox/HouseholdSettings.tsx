/**
 * The household part of a Home box's Settings at Home API 2.13 (docs/design-handoff/home-everywhere/,
 * `?view=settings`): the person's own privacy first (Stop sharing withdraws whether they're home at once), then, only
 * for an account Home lets set up or diagnose this home, Devices and rooms, what a device's replacement would touch
 * (review only: nothing is replaced here) and the energy diagnostics; then this device's widgets. Who sees the setup
 * comes from Home's own permissions for this session (`householdSettingsView`), never from a role alone.
 */
import { homeList } from '@whombat/client/home-box';
import { useHomeDevices } from '@whombat/client/home-box/react';
import {
  homeHandoverWords,
  homePresenceSpoken,
  householdDiagnosticsView,
  householdImpactView,
  householdSettingsView,
  housePermissions,
  houseTargetList,
} from '@whombat/client/home-box-app';
import {
  useDeviceImpact,
  useEnergyDiagnostics,
  useHomePresence,
  useHomePresenceChanges,
} from '@whombat/client/home-box-app/react';
import {
  Activity,
  CircleAlert,
  House,
  ListChecks,
  Monitor,
  Plug,
  RefreshCw,
  Users,
  WifiOff,
} from 'lucide-react';
import { useMemo, useRef, useState } from 'react';
import { type HomeBoxHere, useHomeHandover } from '../homeBoxApp/context';
import s from './Household.module.css';
import {
  Announcer,
  Button,
  Card,
  Notice,
  Row,
  Rows,
  Sheet,
  StateNotice,
  useAnnouncer,
  useHouseholdOptions,
  useHouseholdRead,
  useHouseholdWords,
} from './householdParts';

type Open = { kind: 'impact'; device: string | null } | { kind: 'diagnostics' } | { kind: 'widgets' };

export function HouseholdSettings({ here: box }: { here: HomeBoxHere }) {
  const o = useHouseholdOptions();
  const w = useHouseholdWords(o);
  const read = useHouseholdRead(o);
  const api = box.state.phase === 'open' ? box.state.api : box.version;
  const presence = useHomePresence(box.app, homePresenceSpoken(api));
  const change = useHomePresenceChanges(box.app);
  const { said, say } = useAnnouncer();
  const privacyRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const handover = useHomeHandover();
  const hw = useMemo(() => homeHandoverWords(o.locale), [o.locale]);
  const house = read.input?.house ?? null;
  const view = householdSettingsView({
    permissions: housePermissions(house),
    sharing: presence.data ? presence.data.sharing : null,
    active: read.active,
    locale: o.locale,
  });
  // A Home box that doesn't answer the house's read has no household part.
  if (read.status === 'unknown') return null;

  const stop = () =>
    change.share.mutate(
      { sharing: false },
      {
        onSuccess: () => {
          privacyRef.current?.focus();
          say(w.settings.stopped);
        },
        onError: () => say(w.state.error),
      },
    );
  const setup = view.setup;
  const close = () => setOpen(null);

  return (
    <div className={s.root} data-household-settings="">
      {read.status === 'lost' || read.status === 'error' ? (
        <StateNotice read={read} w={w} onRetry={() => void read.retry()} />
      ) : null}
      <div className={s.columns}>
        <div className={s.column}>
          <Card title={w.settings.privacy} data="privacy">
            <div ref={privacyRef} tabIndex={-1} className={s.focusable}>
              <Row
                icon={Users}
                title={view.share.title}
                detail={view.share.detail}
                data="share"
                end={
                  view.share.canStop ? (
                    <Button onClick={stop} disabled={change.share.isPending}>
                      {w.act.stopSharing}
                    </Button>
                  ) : undefined
                }
              />
            </div>
          </Card>
          {setup ? (
            <Card title={w.settings.setup} data="setup">
              {setup.devices ? (
                <Row
                  icon={House}
                  title={w.settings.devices}
                  detail={w.settings.devicesDetail}
                  href={`${box.base}/devices`}
                  data="devices"
                />
              ) : null}
              {setup.impact ? (
                <Row
                  icon={Plug}
                  title={w.settings.impact}
                  detail={w.settings.impactDetail}
                  onClick={() => setOpen({ kind: 'impact', device: null })}
                  data="impact"
                />
              ) : null}
              {setup.diagnostics ? (
                <Row
                  icon={Activity}
                  title={w.settings.diagnostics}
                  detail={w.settings.diagnosticsDetail}
                  onClick={() => setOpen({ kind: 'diagnostics' })}
                  data="diagnostics"
                />
              ) : null}
            </Card>
          ) : null}
        </div>
        <div className={s.column}>
          <Card title={w.settings.thisDevice} data="this-device">
            <Row
              icon={Monitor}
              title={w.settings.widgets}
              detail={w.settings.widgetsDetail}
              onClick={() => setOpen({ kind: 'widgets' })}
              data="widgets"
            />
          </Card>
          {/* Only where the app was handed a rehearsal (fixture mode), and only for the owner. */}
          {handover && box.role === 'owner' ? (
            <Card title={hw.ownerTools} data="owner-tools">
              <Row
                icon={ListChecks}
                title={hw.title}
                detail={hw.entryDetail}
                href={`${box.base}/settings/handover`}
                data="handover"
              />
            </Card>
          ) : null}
        </div>
      </div>
      <Announcer said={said} />
      {open?.kind === 'widgets' ? (
        <Sheet
          open
          onClose={close}
          title={w.settings.widgets}
          data="widgets"
          actions={
            <Button primary onClick={close}>
              {w.act.done}
            </Button>
          }
        >
          <p>{w.settings.widgetsInfo}</p>
        </Sheet>
      ) : null}
      {open?.kind === 'impact' && setup?.impact ? (
        <ImpactSheet
          box={box}
          device={open.device}
          targets={houseTargetList(house)}
          onPick={(device) => setOpen({ kind: 'impact', device })}
          onClose={close}
        />
      ) : null}
      {open?.kind === 'diagnostics' && setup?.diagnostics ? <DiagnosticsSheet onClose={close} /> : null}
    </div>
  );
}

/** Which device, then what its replacement would touch. Review only: there is no Replace. */
function ImpactSheet({
  box,
  device,
  targets,
  onPick,
  onClose,
}: {
  box: HomeBoxHere;
  device: string | null;
  targets: ReturnType<typeof houseTargetList>;
  onPick: (device: string) => void;
  onClose: () => void;
}) {
  const o = useHouseholdOptions();
  const w = useHouseholdWords(o);
  const read = useHouseholdRead(o);
  const devices = useHomeDevices(box.api, { limit: 200 });
  const impact = useDeviceImpact(read.here, device);
  // The devices Home shows lights and switches on first, named as the Home box names them, then every other device.
  const choices = useMemo(() => {
    const named = new Map((devices.data?.rows ?? []).map((r) => [r.id, r] as const));
    const onDevice = new Map<string, string[]>();
    for (const t of targets) onDevice.set(t.device, [...(onDevice.get(t.device) ?? []), t.name]);
    const first = [...onDevice].map(([id, names]) => ({
      id,
      name: named.get(id)?.name ?? homeList(names, o.locale),
      room: named.get(id)?.roomName ?? null,
    }));
    const rest = (devices.data?.rows ?? [])
      .filter((r) => !onDevice.has(r.id))
      .map((r) => ({ id: r.id, name: r.name, room: r.roomName }));
    return [...first, ...rest];
  }, [devices.data, targets, o.locale]);
  const name = choices.find((c) => c.id === device)?.name ?? device ?? '';
  const view = device && impact.data ? householdImpactView(impact.data, name, o.locale) : null;
  const done = (
    <Button primary onClick={onClose}>
      {w.act.done}
    </Button>
  );
  if (!device)
    return (
      <Sheet
        open
        onClose={onClose}
        title={w.settings.pickDevice}
        data="impact-pick"
        actions={<Button onClick={onClose}>{w.act.cancel}</Button>}
      >
        <div className={s.choices}>
          {choices.map((c) => (
            <button
              key={c.id}
              type="button"
              className={s.choice}
              onClick={() => onPick(c.id)}
              data-household-device={c.id}
            >
              <span className={s.flex}>
                <strong className={s.strong}>{c.name}</strong>
                {c.room ? <small className={s.small}>{c.room}</small> : null}
              </span>
            </button>
          ))}
        </div>
      </Sheet>
    );
  return (
    <Sheet
      open
      onClose={onClose}
      step={device}
      title={view?.title ?? w.settings.impact}
      data="impact"
      actions={done}
    >
      {view ? (
        <>
          <Rows rows={view.rows} base={box.base} links={false} />
          <Notice icon={CircleAlert} data="review-only">
            {view.note}
          </Notice>
        </>
      ) : impact.isError ? (
        <Notice
          icon={WifiOff}
          role="alert"
          action={<Button onClick={() => void impact.refetch()}>{w.act.retry}</Button>}
        >
          {w.state.error}
        </Notice>
      ) : (
        <Notice icon={RefreshCw} role="status">
          {w.state.loading}
        </Notice>
      )}
    </Sheet>
  );
}

/** The controller's energy inputs, each with its own freshness, for an admin or the owner. */
function DiagnosticsSheet({ onClose }: { onClose: () => void }) {
  const o = useHouseholdOptions();
  const w = useHouseholdWords(o);
  const read = useHouseholdRead(o);
  const diagnostics = useEnergyDiagnostics(read.here);
  const view = diagnostics.data ? householdDiagnosticsView(diagnostics.data, o) : null;
  return (
    <Sheet
      open
      onClose={onClose}
      title={view?.title ?? w.settings.diagnostics}
      data="diagnostics"
      actions={
        <Button primary onClick={onClose}>
          {w.act.done}
        </Button>
      }
    >
      {view ? (
        <Rows rows={view.rows} base="" links={false} />
      ) : diagnostics.isError ? (
        <Notice
          icon={WifiOff}
          role="alert"
          action={<Button onClick={() => void diagnostics.refetch()}>{w.act.retry}</Button>}
        >
          {w.state.error}
        </Notice>
      ) : (
        <Notice icon={RefreshCw} role="status">
          {w.state.loading}
        </Notice>
      )}
    </Sheet>
  );
}
