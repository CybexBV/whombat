/**
 * The top of a Home box's Settings on the phone, for a Home box at Home API 2.13 (docs/design-handoff/home-everywhere/,
 * `?view=settings` at 390 px): the person's own privacy first (Share whether I'm home, with Stop sharing, which only
 * withdraws), then Set up this home only for an account Home lets set up or diagnose it (Devices and rooms, what a
 * device's replacement would touch, and the energy diagnostics, each for review only: nothing here swaps, adds or
 * changes equipment), then what this phone's home-screen widgets keep, and for the owner of a Home box the app was handed
 * a handover rehearsal for (the demo world's; Home API 2.13 has no call for one), Owner tools with Control handover.
 * Everything comes from the shared view (`householdSettingsView`, `householdImpactView`, `householdDiagnosticsView`)
 * and Home's permissions for this session.
 */
import {
  type HouseholdRow,
  homeHandoverWords,
  homeHouseholdWords,
  houseCurrent,
  householdDiagnosticsView,
  householdImpactView,
  householdSettingsView,
  householdSpoken,
  houseNextTransitionMs,
  housePermissions,
} from '@whombat/client/home-box-app';
import {
  useDeviceImpact,
  useEnergyDiagnostics,
  useHomePresence,
  useHomePresenceChanges,
  useHouseTargets,
} from '@whombat/client/home-box-app/react';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { useHomeHandover } from '../../homeBoxApp/device';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import {
  Activity,
  CircleCheck,
  ListChecks,
  type LucideIcon,
  Monitor,
  Plug,
  RefreshCw,
  WifiOff,
} from '../../ui/icons';
import {
  announce,
  HouseholdButton,
  HouseholdCard,
  HouseholdNoticeView,
  HouseholdQuiet,
  HouseholdRows,
  HouseholdRowView,
  HouseholdSheet,
  HouseholdText,
  useShownSheet,
} from './householdParts';
import { useHomeOptions } from './parts';
import { useRoomPilotHere } from './RoomPilot';
import { useHomeDeviceNames, useHomeRulesHere } from './rulesHere';

type SettingsSheet = 'impact' | 'diagnostics' | 'widgets';

export function HouseholdSettingsPart({
  here,
  onDevices,
  onHandover,
}: {
  here: HomeBoxHere;
  onDevices: () => void;
  /** Opens Control handover; the row shows only for the owner where the app has a rehearsal. */
  onHandover?: () => void;
}) {
  const o = useHomeOptions();
  const w = homeHouseholdWords(o.locale);
  const hw = homeHandoverWords(o.locale);
  const handover = useHomeHandover();
  const pilotHere = useRoomPilotHere();
  const spoken = householdSpoken(pilotHere.minor);
  const open = here.state.phase === 'open';
  const house = useHouseTargets(pilotHere, spoken);
  const presence = useHomePresence(here.app, spoken && open);
  const change = useHomePresenceChanges(here.app);
  const [said, setSaid] = useState<string | null>(null);
  const [sheet, setSheet] = useState<SettingsSheet | null>(null);
  const shown = useShownSheet(sheet);
  const [device, setDevice] = useState<{ id: string; name: string } | null>(null);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    void tick;
    const wait = houseNextTransitionMs(house.data ?? null, Date.now());
    if (wait === null) return;
    const id = setTimeout(() => setTick((n) => n + 1), Math.min(wait, 60_000));
    return () => clearTimeout(id);
  }, [house.data, tick]);
  // Home answers impact and diagnostics only while this session is open and current; a sheet from before closes.
  const active =
    open && house.data !== undefined && houseCurrent(pilotHere.minor ?? 0, house.data, Date.now());
  useEffect(() => {
    if (!active) setSheet((s) => (s === 'widgets' ? s : null));
  }, [active]);
  const rules = useHomeRulesHere();
  const devices = useHomeDeviceNames(sheet === 'impact' ? rules : null);
  const impact = useDeviceImpact(pilotHere, device?.id ?? null, sheet === 'impact' && active);
  const diagnostics = useEnergyDiagnostics(pilotHere, sheet === 'diagnostics' && active);
  if (!spoken) return null;

  const sharing = presence.data ? presence.data.sharing : null;
  const view = householdSettingsView({
    permissions: housePermissions(house.data ?? null),
    sharing,
    active,
    locale: o.locale,
  });
  const stop = () => {
    setSaid(null);
    change.share.mutate(
      { sharing: false },
      {
        onSuccess: () => {
          setSaid(w.settings.stopped);
          announce(w.settings.stopped);
        },
        onError: () => setSaid(w.state.error),
      },
    );
  };
  const close = () => setSheet(null);
  const setup = view.setup;
  // A row of this page that opens something here: a sheet, or Devices.
  const link = (
    row: Omit<HouseholdRow, 'to' | 'tone'>,
    onPress: () => void,
    first = false,
    icon?: LucideIcon,
  ) => (
    <HouseholdRowView
      key={row.id}
      row={{ ...row, tone: null, to: { kind: 'place', place: 'settings' } }}
      {...(icon && { icon })}
      first={first}
      onOpen={onPress}
    />
  );

  return (
    <View style={{ gap: 14 }}>
      <HouseholdCard title={w.settings.privacy}>
        <HouseholdRowView
          row={{ glyph: 'users', tone: null, title: view.share.title, detail: view.share.detail, to: null }}
          first
          end={
            view.share.canStop ? (
              <HouseholdButton
                label={w.act.stopSharing}
                busy={change.share.isPending}
                disabled={change.share.isPending}
                onPress={stop}
              />
            ) : undefined
          }
        />
        {said ? <HouseholdQuiet text={said} /> : null}
      </HouseholdCard>
      {setup ? (
        <HouseholdCard title={w.settings.setup}>
          {setup.devices
            ? link(
                {
                  id: 'devices',
                  glyph: 'house',
                  title: w.settings.devices,
                  detail: w.settings.devicesDetail,
                },
                onDevices,
                true,
              )
            : null}
          {setup.impact
            ? link(
                { id: 'impact', glyph: 'plug', title: w.settings.impact, detail: w.settings.impactDetail },
                () => {
                  setDevice(null);
                  setSheet('impact');
                },
                !setup.devices,
              )
            : null}
          {setup.diagnostics
            ? link(
                {
                  id: 'diagnostics',
                  glyph: 'activity',
                  title: w.settings.diagnostics,
                  detail: w.settings.diagnosticsDetail,
                },
                () => setSheet('diagnostics'),
                !setup.devices && !setup.impact,
              )
            : null}
        </HouseholdCard>
      ) : null}
      <HouseholdCard title={w.settings.thisDevice}>
        {link(
          { id: 'widgets', glyph: 'settings', title: w.settings.widgets, detail: w.settings.widgetsDetail },
          () => setSheet('widgets'),
          true,
          Monitor,
        )}
      </HouseholdCard>
      {/* Only where the app was handed a rehearsal (the demo world), and only for the owner. */}
      {handover && onHandover && here.role === 'owner' ? (
        <HouseholdCard title={hw.ownerTools}>
          {link(
            {
              id: 'handover',
              glyph: 'settings',
              title: hw.title,
              detail: hw.entryDetail,
            },
            onHandover,
            true,
            ListChecks,
          )}
        </HouseholdCard>
      ) : null}

      <HouseholdSheet
        visible={sheet === 'impact'}
        icon={Plug}
        title={
          device && impact.data
            ? householdImpactView(impact.data, device.name, o.locale).title
            : w.settings.impact
        }
        sub={device ? null : w.settings.pickDevice}
        close={w.act.close}
        onClose={close}
        actions={
          <>
            {device ? (
              <HouseholdButton label={w.settings.pickDevice} grow onPress={() => setDevice(null)} />
            ) : null}
            <HouseholdButton label={w.act.done} kind="primary" grow onPress={close} />
          </>
        }
      >
        {shown !== 'impact' ? null : device ? (
          impact.data ? (
            <ImpactRows rows={householdImpactView(impact.data, device.name, o.locale)} />
          ) : (
            <SheetState failed={impact.isError} w={w} onRetry={() => void impact.refetch()} />
          )
        ) : devices.rows.length ? (
          <View style={{ marginTop: 10 }}>
            {devices.rows.map((d, i) => (
              <HouseholdRowView
                key={d.id}
                row={{
                  glyph: 'plug',
                  tone: null,
                  title: d.name,
                  detail: d.roomName ?? '',
                  to: { kind: 'place', place: 'settings' },
                }}
                first={i === 0}
                onOpen={() => setDevice({ id: d.id, name: d.name })}
              />
            ))}
          </View>
        ) : (
          <SheetState failed={false} w={w} onRetry={() => {}} />
        )}
      </HouseholdSheet>

      <HouseholdSheet
        visible={sheet === 'diagnostics'}
        icon={Activity}
        title={w.diagnostics.title}
        close={w.act.close}
        onClose={close}
        actions={<HouseholdButton label={w.act.done} kind="primary" grow onPress={close} />}
      >
        {shown !== 'diagnostics' ? null : diagnostics.data ? (
          <View style={{ marginTop: 10 }}>
            <HouseholdRows rows={householdDiagnosticsView(diagnostics.data, o).rows} />
          </View>
        ) : (
          <SheetState failed={diagnostics.isError} w={w} onRetry={() => void diagnostics.refetch()} />
        )}
      </HouseholdSheet>

      <HouseholdSheet
        visible={sheet === 'widgets'}
        icon={Monitor}
        title={w.settings.widgets}
        close={w.act.close}
        onClose={close}
        actions={<HouseholdButton label={w.act.done} kind="primary" grow onPress={close} />}
      >
        <HouseholdText text={w.settings.widgetsInfo} top={10} />
        <HouseholdText text={w.widget.intro} top={10} />
      </HouseholdSheet>
    </View>
  );
}

function ImpactRows({ rows }: { rows: ReturnType<typeof householdImpactView> }) {
  return (
    <View style={{ marginTop: 10, gap: 12 }}>
      <View>
        <HouseholdRows rows={rows.rows} />
      </View>
      <HouseholdNoticeView icon={CircleCheck} text={rows.note} />
    </View>
  );
}

/** A sheet's read on its way, or one that failed with its Try again. */
function SheetState({
  failed,
  w,
  onRetry,
}: {
  failed: boolean;
  w: ReturnType<typeof homeHouseholdWords>;
  onRetry: () => void;
}) {
  return (
    <View style={{ marginTop: 14 }}>
      {failed ? (
        <HouseholdNoticeView
          icon={WifiOff}
          text={w.state.error}
          action={{ label: w.act.retry, icon: RefreshCw, onPress: onRetry }}
        />
      ) : (
        <HouseholdNoticeView icon={RefreshCw} text={w.state.loading} />
      )}
    </View>
  );
}
