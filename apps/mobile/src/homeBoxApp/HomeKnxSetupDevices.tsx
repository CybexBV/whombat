/** Every KNX device of a home on the phone (Home API 2.53): the list, what each still needs, its form and reviews.
 * The list, the kinds and the form take turns on the page, each from its top; a review is a sheet. */
import {
  fillWords,
  type KnxButtonStart,
  type KnxDeviceDraft,
  type KnxDevicesWords,
  type KnxKind,
  type KnxMappedDevice,
  knxDeviceGroups,
  knxDeviceState,
  knxDevicesWords,
  knxInvertWord,
  knxPointFields,
  knxPointNames,
  knxPointsIn,
  knxPointsToStop,
  knxReadingText,
  knxSetupWords,
  knxTakenLines,
  knxTakenPoints,
} from '@whombat/client/home-box-app';
import { type KnxDevices, useKnxButtonStart, useKnxDevices } from '@whombat/client/home-box-app/react';
import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { HomeCard, HomeCardHead, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import {
  Blinds,
  Check,
  ChevronDown,
  ChevronUp,
  CircleDot,
  FileText,
  Gauge,
  Heater,
  Lightbulb,
  type LucideIcon,
  Pencil,
  Plug,
  Plus,
  RefreshCw,
  Thermometer,
  Trash,
  X,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Gateways, Interface, KnxSteps, useKnxChosen } from './HomeKnxSetup';
import { KnxDeviceForm } from './HomeKnxSetupDeviceForm';
import { chooseKnxProject } from './HomeKnxSetupFile';
import { KnxDevicesReview } from './HomeKnxSetupReview';
import type { HomeBoxHere } from './here';
import { Hint, NoteBox } from './parts';
import { Note } from './setupParts';

export interface KnxForm {
  k: KnxDevices;
  w: KnxDevicesWords;
}

export const KNX_KIND_ICONS: Record<KnxKind, LucideIcon> = {
  light: Lightbulb,
  switch: Plug,
  blind: Blinds,
  thermostat: Thermometer,
  valve: Heater,
  sensor: Gauge,
  button: CircleDot,
};

const GOOD: ReadonlySet<string> = new Set([
  'saved',
  'added',
  'changed',
  'enabled',
  'disabled',
  'removed',
  'already_set',
]);
/** A short list needs no search of its own. */
const SEARCH_FROM = 7;

export function HomeKnxDevices({
  here,
  discovery,
  go,
  button,
  openDevice,
  toTop,
}: {
  here: HomeBoxHere;
  discovery?: string | null | undefined;
  go?: boolean | undefined;
  button?: KnxButtonStart | null | undefined;
  openDevice: (device: string) => void;
  toTop?: (() => void) | undefined;
}) {
  const { rawLocale } = useI18n();
  const k = useKnxDevices(here);
  const w = knxDevicesWords(rawLocale);
  const sw = knxSetupWords(rawLocale);
  useKnxButtonStart(k, button, w);
  useKnxChosen(k, discovery, go);
  const { status, notice, draft } = k;
  const page = !draft ? 'list' : draft.rows.length ? 'form' : 'kinds';
  const shown = useRef(page);
  useEffect(() => {
    if (shown.current !== page) toTop?.();
    shown.current = page;
  }, [page, toTop]);
  const asked = k.found.find((item) => item.id === discovery);
  // Someone who came for a new interface sees that first; once it is in use, the devices are the task.
  const devicesFirst = k.canMap && (!asked || asked.address === status?.interface);
  const interfaceParts = (
    <>
      <Interface k={k} w={sw} />
      <Gateways k={k} w={sw} discovery={discovery} />
    </>
  );
  return (
    <View style={{ gap: 16 }}>
      {draft ? null : (
        <KnxSteps
          w={sw}
          tunnel={status?.tunnel ?? null}
          ready={k.canMap}
          mapped={status?.devices.length ?? 0}
        />
      )}
      {k.access !== 'ready' ? (
        <Note live warn={k.access !== 'checking'}>
          {sw.access[k.access]}
        </Note>
      ) : null}
      {k.busy ? <Note live>{w.busy[k.busy]}</Note> : null}
      {notice ? (
        <Note live warn={!GOOD.has(notice)}>
          {w.notice[notice]}
        </Note>
      ) : null}
      {k.access === 'failed' ? (
        <Button wrap label={sw.refresh} disabled={!!k.busy} onPress={() => void k.refresh()} />
      ) : null}
      {k.access === 'ready' && status ? (
        <>
          {draft ? (
            <KnxDeviceForm k={k} w={w} draft={draft} />
          ) : (
            <>
              {devicesFirst ? null : interfaceParts}
              <DeviceList k={k} w={w} openDevice={openDevice} />
              {devicesFirst ? interfaceParts : null}
            </>
          )}
          {k.review ? <KnxDevicesReview k={k} w={w} review={k.review} /> : null}
        </>
      ) : null}
    </View>
  );
}

/** The project a person opened, or the way to open one. Used in the list and in the form. */
export function KnxProjectLine({ k, w }: KnxForm) {
  return (
    <View style={{ gap: 8 }}>
      {k.project ? (
        <>
          <Text size={14.5} weight={600}>
            {w.ets.open(k.project.groups.length)}
          </Text>
          {k.project.skipped > 0 ? <Hint>{w.ets.skipped(k.project.skipped)}</Hint> : null}
          <Button
            wrap
            variant="secondary"
            icon={X}
            label={w.ets.close}
            disabled={!!k.busy}
            onPress={() => k.closeProject()}
          />
        </>
      ) : (
        <>
          <Button
            wrap
            variant="secondary"
            icon={FileText}
            label={w.ets.pick}
            disabled={!!k.busy}
            onPress={() => void chooseKnxProject(k)}
          />
          <Hint>{w.ets.privacy}</Hint>
        </>
      )}
      {k.projectProblem ? (
        <Note warn live>
          {w.ets.problem[k.projectProblem]}
        </Note>
      ) : null}
    </View>
  );
}

function DeviceList({ k, w, openDevice }: KnxForm & { openDevice: (device: string) => void }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const { latest } = k;
  // After a save the person's next step is on that device: show it opened, and above the rest.
  useEffect(() => {
    if (latest) setOpen(latest);
  }, [latest]);
  const devices = k.status?.devices ?? [];
  const next = devices.find((device) => device.device === latest);
  const groups = knxDeviceGroups(k, query, w);
  // Without an interface there is nothing to add yet.
  const waiting = !k.canMap && !devices.length;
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
  if (waiting) return null;
  return (
    <>
      {next ? row(next) : null}
      <HomeCard>
        <HomeCardHead title={w.devices} sub={devices.length ? String(devices.length) : null} />
        <View style={{ padding: 16, paddingTop: 4, gap: 12 }}>
          {!devices.length ? <Hint>{w.empty}</Hint> : null}
          {k.canMap ? (
            <>
              <Button wrap icon={Plus} label={w.add} disabled={!!k.busy} onPress={() => k.startAdd()} />
              <KnxProjectLine k={k} w={w} />
            </>
          ) : null}
          {devices.length >= SEARCH_FROM ? (
            <FormField
              label={w.search}
              value={query}
              onChangeText={setQuery}
              autoComplete="off"
              autoCorrect={false}
              autoCapitalize="none"
              importantForAutofill="no"
            />
          ) : null}
          {devices.length && !groups.length ? <Hint>{w.noneFound}</Hint> : null}
        </View>
      </HomeCard>
      {groups.map((group) => {
        const rest = group.devices.filter((device) => device !== next);
        return rest.length ? (
          <View key={group.room ?? ''} style={{ gap: 8 }}>
            <HomeHeading title={group.title} />
            {rest.map(row)}
          </View>
        ) : null;
      })}
    </>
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
  const theme = useTheme();
  const taken = knxTakenPoints(k.status, device);
  const state = knxDeviceState(device, taken);
  const Icon = KNX_KIND_ICONS[device.kind];
  const Fold = open ? ChevronUp : ChevronDown;
  const tone =
    state === 'blocked'
      ? theme.colors.bad
      : state === 'enabled'
        ? theme.colors.okText
        : state === 'waiting' || state === 'verified'
          ? theme.colors.ink
          : theme.colors.mut;
  const said = (action: string) => `${action} · ${device.name}`;
  const busy = !!k.busy;
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[device.name, w.kind[device.kind], w.state[state]].join(' · ')}
        feedback="wash"
        onPress={toggle}
        style={{
          minHeight: 64,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          paddingHorizontal: 16,
          paddingVertical: 10,
        }}
      >
        <Icon size={20} color={theme.colors.ink2} />
        <View style={{ flex: 1, gap: 2 }}>
          <Text size={15.5} weight={600}>
            {device.name}
          </Text>
          <Hint>{w.kind[device.kind]}</Hint>
          <Text size={13.5} weight={600} color={tone}>
            {w.state[state]}
          </Text>
        </View>
        <Fold size={18} color={theme.colors.mut} />
      </Touchable>
      {open ? (
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          {state === 'blocked' ? <Note warn>{w.blockedHint}</Note> : null}
          {knxTakenLines(taken, k.status, w).map((line) => (
            <NoteBox key={line}>{line}</NoteBox>
          ))}
          <Prove k={k} w={w} device={device} />
          <KnxFacts w={w} device={device} />
          <Hint>
            {device.editable ? w.source[device.source] : `${w.source[device.source]} · ${w.notEditable}`}
          </Hint>
          {device.editable ? (
            <Button
              wrap
              variant="secondary"
              icon={Pencil}
              label={w.change}
              accessibilityLabel={said(w.change)}
              disabled={busy || !k.canMap}
              onPress={() => k.startChange(device.device)}
            />
          ) : null}
          {knxPointsToStop(device).length ? (
            <Button
              wrap
              variant="secondary"
              label={w.disable}
              accessibilityLabel={said(w.disable)}
              disabled={busy || !k.canMap}
              onPress={() => void k.previewDisable(device.device)}
            />
          ) : null}
          <Button
            wrap
            variant="secondary"
            label={w.openDevice}
            accessibilityLabel={said(w.openDevice)}
            onPress={() => openDevice(device.device)}
          />
          <Button
            wrap
            variant="quiet"
            icon={Trash}
            label={w.remove}
            accessibilityLabel={said(w.remove)}
            disabled={busy}
            onPress={() => void k.previewRemove(device.device)}
          />
        </View>
      ) : null}
    </HomeCard>
  );
}

/** The one thing to do next: use the device, see that Home noticed, then turn on control. */
function Prove({ k, w, device }: KnxForm & { device: KnxMappedDevice }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const taken = new Set(knxTakenPoints(k.status, device).map((t) => t.point));
  const free = (control: 'waiting' | 'verified') =>
    knxPointsIn(device, control).filter((p) => !taken.has(p.point));
  const waiting = free('waiting');
  const verified = free('verified');
  if (!waiting.length && !verified.length) return null;
  const ways = [...new Set(waiting.map((p) => p.proof ?? 'feedback'))].filter(
    (way, _, every) => !(way === 'feedback' && every.includes('position')),
  );
  // A blind that reports its position needs only that one. A wall button's last push says nothing about where it is.
  const readings = [...waiting, ...verified].filter((p) => p.proof !== 'position' && p.feedback);
  const names = knxPointNames(
    waiting.map((p) => p.point),
    w,
  ).toLowerCase();
  const title = !waiting.length
    ? w.prove.titleDone
    : device.kind === 'blind'
      ? w.prove.title
      : w.prove.titleOther;
  return (
    <View
      style={{ gap: 10, padding: 14, borderRadius: theme.radii.panel, backgroundColor: theme.colors.sf2 }}
    >
      <Text size={15} weight={700} accessibilityRole="header">
        {title}
      </Text>
      {ways.map((way) => (
        <Text key={way} size={14.5} lh={1.45}>
          {w.prove[way]}
        </Text>
      ))}
      {readings.map((p) => (
        <View
          key={p.point}
          accessible
          accessibilityLiveRegion="polite"
          style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
        >
          <Text size={14.5} style={{ flex: 1 }}>
            {w.point[p.point]}
          </Text>
          <Text size={14.5} weight={600}>
            {knxReadingText(p, rawLocale)}
          </Text>
          {p.control === 'verified' ? <Check size={16} color={theme.colors.okText} /> : null}
        </View>
      ))}
      <Hint>{waiting.length ? fillWords(w.prove.waiting, { points: names }) : w.prove.done}</Hint>
      {verified.length ? (
        <Button
          wrap
          label={w.prove.review}
          accessibilityLabel={`${w.prove.review} · ${device.name}`}
          disabled={!!k.busy || !k.canMap}
          onPress={() => void k.previewEnable(device.device)}
        />
      ) : null}
      <Button
        wrap
        variant="secondary"
        icon={RefreshCw}
        label={w.prove.refresh}
        accessibilityLabel={`${w.prove.refresh} · ${device.name}`}
        disabled={!!k.busy}
        onPress={() => void k.refresh()}
      />
    </View>
  );
}

/** Each part with its addresses, and what it reads when Home has it. */
export function KnxFacts({ w, device }: Pick<KnxForm, 'w'> & { device: KnxDeviceDraft | KnxMappedDevice }) {
  const { rawLocale } = useI18n();
  const facts =
    device.kind === 'button'
      ? device.keys.map((key) => ({
          id: String(key.key),
          name: key.name,
          says: [
            `${w.key.send[key.sends]} ${key.address}`,
            key.invert ? w.form.invert : null,
            key.sends === 'scene' ? key.scenes.map((s) => `${s.number} ${s.name}`).join(', ') : null,
          ],
        }))
      : device.points.map((p) => ({
          id: p.point,
          name: w.point[p.point],
          says: [
            p.command ? `${w.form.command} ${p.command}` : null,
            p.feedback ? `${w.form.feedback} ${p.feedback}` : null,
            p.invert ? knxInvertWord(p.point, w) : null,
            !p.command && knxPointFields(p.point).includes('command') ? w.review.listenOnly : null,
            'reading' in p && p.reading ? `${w.reading}: ${knxReadingText(p, rawLocale)}` : null,
          ],
        }));
  return (
    <View style={{ gap: 8 }}>
      {facts.map((fact) => (
        <View key={fact.id} accessible style={{ gap: 1 }}>
          <Text size={14.5} weight={600}>
            {fact.name}
          </Text>
          <Hint>{fact.says.filter(Boolean).join(' · ')}</Hint>
        </View>
      ))}
    </View>
  );
}
