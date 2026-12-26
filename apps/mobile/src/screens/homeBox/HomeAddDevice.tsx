/**
 * Adding a device straight to a Home box on the phone (Home API 2.8), inside the discovery sheet: Zigbee (the stick,
 * a join window with its countdown, each device as it joins, named and put in a room), a Philips Hue Bridge (its
 * button pressed, then its lights) and a Matter device (its pairing code typed or its QR code scanned with the camera,
 * the steps as they happen and what went wrong in plain words). Owners and admins.
 */

import { type HomeViewOptions, homeList } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  connectionsWords,
  connectorPageWords,
  fillWords,
  formatCountdown,
  homeAppErrorText,
  homeDeviceSetupWords,
  matterCodeCheck,
  matterCodeFromScan,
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
import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { View } from 'react-native';
import { showToast } from '../../data/toast';
import { AddressInput, useAddressInput } from '../../homeBoxApp/AddressInput';
import { StepCard, useStagePage } from '../../homeBoxApp/connectorStage';
import { ConnectorDone, useConnectorDoors } from '../../homeBoxApp/HomeConnectorDone';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { PhoneMatterPart } from '../../homeBoxApp/PhoneMatterPart';
import { usePhoneMatter } from '../../homeBoxApp/phoneMatter';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import { Camera, Check, ChevronRight, Circle, CircleAlert } from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Touchable } from '../../ui/Touchable';
import { WaitMark } from './controls';
import { DeviceGuide } from './DeviceGuide';
import { EverydayMatterGuide } from './Everyday';
import { HomeBrandMark } from './HomeBrandMark';
import { HomeCard, HomeSmallButton } from './parts';
import { type Room, RoomChoice } from './RoomChoice';

// The camera's scanner loads when someone taps Scan, so the sheet opens without the camera's module.
const QrScanner = lazy(() => import('../../managed/QrScanner').then((m) => ({ default: m.QrScanner })));

export type AddFlow =
  | { kind: 'zigbee' }
  | { kind: 'hue'; address?: string; bridgeId?: string }
  | { kind: 'matter' };

/** The discovery sheet's “Add a device” card: Zigbee, Philips Hue and Matter, each opening its flow. */
export function AddDeviceCard({
  o,
  onFlow,
  offered,
}: {
  o: HomeViewOptions;
  onFlow: (flow: AddFlow) => void;
  offered?: (kind: AddFlow['kind']) => boolean;
}) {
  const theme = useTheme();
  const w = homeDeviceSetupWords(o.locale);
  const tiles = [
    { kind: 'zigbee', brand: 'zigbee', title: w.add.zigbee, sub: w.add.zigbeeSub },
    { kind: 'hue', brand: 'philips-hue', title: w.add.hue, sub: w.add.hueSub },
    { kind: 'matter', brand: 'matter', title: w.add.matter, sub: w.add.matterSub },
  ] as const;
  return (
    <HomeCard>
      <View style={{ paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6, gap: 2 }}>
        <Text size={15.5} weight={600}>
          {w.add.title}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {w.add.lead}
        </Text>
      </View>
      {tiles
        .filter((t) => !offered || offered(t.kind))
        .map((t) => (
          <Touchable
            key={t.kind}
            accessibilityRole="button"
            accessibilityLabel={`${t.title}, ${t.sub}`}
            feedback="wash"
            onPress={() => onFlow({ kind: t.kind })}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 60,
              paddingHorizontal: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <HomeBrandMark brand={t.brand} size={20} tile />
            <View style={{ flex: 1 }}>
              <Text size={14.5} weight={600}>
                {t.title}
              </Text>
              <Text size={12.5} color={theme.colors.mut}>
                {t.sub}
              </Text>
            </View>
            <ChevronRight size={16} color={theme.colors.mut} />
          </Touchable>
        ))}
    </HomeCard>
  );
}

/** One of these on the connector's own page: each draws its steps there (`StepCard`). */
export function AddDeviceFlow({
  here,
  o,
  flow,
  close,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  flow: AddFlow;
  close: () => void;
}) {
  const overview = useHomeOverview(here.api);
  const rooms = useMemo(
    () => (overview.data?.floors ?? []).flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name }))),
    [overview.data],
  );
  if (flow.kind === 'zigbee') return <ZigbeeFlow here={here} rooms={rooms} o={o} close={close} />;
  if (flow.kind === 'matter') return <MatterFlow here={here} rooms={rooms} o={o} close={close} />;
  return (
    <HueFlow
      here={here}
      o={o}
      close={close}
      address={flow.address ?? ''}
      {...(flow.bridgeId ? { bridgeId: flow.bridgeId } : {})}
    />
  );
}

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

interface FlowProps {
  here: HomeBoxHere;
  rooms: readonly Room[];
  o: HomeViewOptions;
  close: () => void;
}

function ZigbeeFlow({ here, rooms, o, close }: FlowProps) {
  const theme = useTheme();
  const w = homeDeviceSetupWords(o.locale);
  const status = useHomeZigbee(here.app);
  const permit = useHomeZigbeePermitJoin(here.app);
  const [joined, setJoined] = useState<{ device: string; name: string; model: string | null }[]>([]);
  const [left, setLeft] = useState(false);
  const until = status.data?.permitJoinUntil ?? null;
  const now = useTick(until !== null);
  const secondsLeft = zigbeeSecondsLeft(until, now);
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
    permit.mutate({ seconds }, { onError: (err) => showToast(homeAppErrorText(err, { locale: o.locale })) });
  const s = status.data;
  return (
    <StepCard
      enter
      title={w.zigbee.title}
      step={s?.adapterFound && s.on ? 'choose' : 'find'}
      lit={joined.length ? ['name'] : undefined}
      busy={status.isPending}
      testID="add-zigbee"
    >
      {status.error ? (
        <Text size={13.5} color={theme.colors.warnText}>
          {homeAppErrorText(status.error, { locale: o.locale })}
        </Text>
      ) : null}
      {s ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <View
            style={{
              width: 9,
              height: 9,
              borderRadius: 5,
              backgroundColor: s.adapterFound && s.on ? theme.colors.ok : theme.colors.line2,
            }}
          />
          <View style={{ flex: 1 }}>
            <Text size={14.5} weight={600}>
              {!s.adapterFound
                ? w.zigbee.noStick
                : !s.on
                  ? w.zigbee.off
                  : s.channel !== null
                    ? w.zigbee.stick.replace('{channel}', String(s.channel))
                    : w.zigbee.stickNoChannel}
            </Text>
            {s.adapterFound ? (
              <Text size={12.5} color={theme.colors.mut}>
                {w.zigbee.devices(s.devices)}
              </Text>
            ) : null}
          </View>
        </View>
      ) : null}
      {s?.adapterFound && s.on ? (
        <>
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {w.zigbee.hint}
          </Text>
          {secondsLeft > 0 ? (
            <View
              accessibilityLiveRegion="polite"
              style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44 }}
            >
              <WaitMark />
              <Text size={14} style={{ flex: 1, fontVariant: ['tabular-nums'] }}>
                {w.zigbee.looking.replace('{time}', formatCountdown(secondsLeft))}
              </Text>
              <HomeSmallButton label={w.zigbee.stop} onPress={() => join(0)} disabled={permit.isPending} />
            </View>
          ) : (
            <Button
              variant="primary"
              size="md"
              label={w.zigbee.open}
              busy={permit.isPending}
              onPress={() => join(ZIGBEE_JOIN_SECONDS)}
            />
          )}
          <Text size={14.5} weight={600}>
            {w.zigbee.joinedTitle}
          </Text>
          {joined.length === 0 ? (
            <Text size={13.5} color={theme.colors.mut}>
              {w.zigbee.nothingYet}
            </Text>
          ) : (
            joined.map((j) => (
              <NameRoomCard
                key={j.device}
                here={here}
                device={j.device}
                name={j.name}
                sub={j.model}
                rooms={rooms}
                o={o}
              />
            ))
          )}
          {left ? (
            <Text size={13.5} color={theme.colors.mut}>
              {w.zigbee.left}
            </Text>
          ) : null}
          {joined.length ? (
            <Button variant="secondary" label={connectionsWords(o.locale).next.done} onPress={close} />
          ) : null}
        </>
      ) : null}
    </StepCard>
  );
}

function NameRoomCard({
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
  const update = useHomeDeviceChanges(here.app).update;
  const [name, setName] = useState(initialName);
  const [room, setRoom] = useState('');
  return (
    <HomeCard>
      <View style={{ padding: 14, gap: 10 }}>
        <FormField label={w.add.name} value={name} onChangeText={setName} hint={sub} />
        <RoomChoice rooms={rooms} room={room} onRoom={setRoom} label={w.add.room} none={w.add.noRoom} />
        <Button
          variant="secondary"
          size="md"
          label={w.add.save}
          busy={update.isPending}
          disabled={!name.trim()}
          onPress={() =>
            update.mutate(
              { device, name: name.trim(), room: room || null },
              {
                onSuccess: () => showToast(w.add.saved),
                onError: (err) => showToast(homeAppErrorText(err, { locale: o.locale })),
              },
            )
          }
        />
        <DeviceGuide here={here} device={device} locale={o.locale} />
      </View>
    </HomeCard>
  );
}

/* Hue ------------------------------------------------------------------------------------------------------------ */

function HueFlow({
  here,
  o,
  address: initialAddress,
  bridgeId,
  close,
}: {
  here: HomeBoxHere;
  o: HomeViewOptions;
  close: () => void;
  address: string;
  bridgeId?: string;
}) {
  const theme = useTheme();
  const w = homeDeviceSetupWords(o.locale);
  const pair = useHomeHuePair(here.app);
  const st = pair.state;
  const typed = useAddressInput(initialAddress);
  const page = useStagePage();
  const doors = useConnectorDoors(here, w.hue.title);
  // A selected bridge fills the address. Only Pair may begin checking the physical button.
  if (st.phase === 'paired') {
    const { out } = st;
    return (
      <ConnectorDone
        page={page}
        title={out.name ? w.hue.paired.replace('{name}', out.name) : w.hue.pairedNoName}
        line={out.devices.length ? w.hue.found(out.devices.length) : w.hue.noneFound}
        came={
          out.devices.length
            ? fillWords(connectorPageWords(o.locale).done.cameras, {
                names: homeList(
                  out.devices.map((d) => d.name),
                  o.locale,
                ),
              })
            : null
        }
        doors={doors}
        close={close}
      >
        {out.devices.map((d) => (
          <DeviceGuide
            key={d.id}
            here={here}
            device={d.id}
            locale={o.locale}
            name={d.name}
            auto={out.devices.length === 1}
          />
        ))}
      </ConnectorDone>
    );
  }
  if (st.phase === 'press_button')
    return (
      <StepCard enter title={w.hue.pressTitle} step="sign_in" testID="add-hue-press">
        <Text size={15} lh={1.5}>
          {w.hue.pressText}
        </Text>
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <WaitMark />
          <Text size={14} color={theme.colors.mut}>
            {w.hue.waiting}
          </Text>
        </View>
      </StepCard>
    );
  const again = st.phase === 'too_long' || st.phase === 'failed';
  const asking = st.phase === 'asking';
  const go = () => {
    const address = typed.read();
    if (address && !asking) void pair.start({ address, ...(bridgeId ? { bridgeId } : {}) });
  };
  return (
    <StepCard enter title={w.hue.title} step="find" testID="add-hue">
      <AddressInput
        field={typed}
        label={w.hue.address}
        hint={w.hue.addressHint}
        disabled={!!initialAddress || asking}
        onGo={go}
      />
      {again ? (
        <Text size={14} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {st.phase === 'failed' ? homeAppErrorText(st.error, { locale: o.locale }) : w.hue.tooLong}
        </Text>
      ) : null}
      <Button
        label={again ? w.hue.tryAgain : w.hue.pair}
        busy={asking}
        disabled={!typed.text.trim() || asking}
        onPress={go}
      />
    </StepCard>
  );
}

/* Matter --------------------------------------------------------------------------------------------------------- */

function MatterFlow({ here, rooms, o, close }: FlowProps) {
  const theme = useTheme();
  const w = homeDeviceSetupWords(o.locale);
  const commission = useHomeMatterCommission(here.app, here.connection);
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [scanning, setScanning] = useState(false);
  const p = commission.progress;
  const view = p.step ? matterProgress({ ...p, error: commission.error }, o.locale) : null;
  const otherError =
    commission.isError && p.problem === null
      ? homeAppErrorText(commission.error, { locale: o.locale })
      : null;

  const page = useStagePage();
  const doors = useConnectorDoors(here, w.matter.title);
  const submitting = useRef(false);
  // A new device the phone sets up itself: its code goes the same way as a typed one, with the same steps and result.
  const phone = usePhoneMatter(here, async (input) => (await commission.mutateAsync(input)).device);
  const start = async (raw: string) => {
    if (submitting.current || phone.busy || here.connection.state() !== here.state) return;
    const checked = matterCodeCheck(raw);
    if (!checked.ok) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setCode('');
    phone.clear();
    submitting.current = true;
    const input = {
      code: checked.code,
      ...(name.trim() ? { name: name.trim() } : {}),
      ...(room ? { room } : {}),
    };
    try {
      await commission.mutateAsync(input);
    } catch {
      // The hook displays the step that failed and Home’s explanation below.
    } finally {
      // React Query keeps the last variables even after an error.
      input.code = '';
      submitting.current = false;
    }
  };

  const device = (commission.isSuccess && commission.data?.device) || phone.added;
  if (device) {
    return (
      <ConnectorDone
        page={page}
        title={w.matter.added.replace('{name}', phone.name ?? device.name)}
        doors={doors}
        close={close}
      >
        <DeviceGuide here={here} device={device.id} locale={o.locale} auto />
        <Button
          variant="secondary"
          label={w.matter.another}
          onPress={() => {
            commission.reset();
            phone.clear();
            setCode('');
            setName('');
          }}
        />
      </ConnectorDone>
    );
  }

  return (
    <StepCard
      enter
      title={w.matter.title}
      step={commission.isPending || phone.busy ? 'check' : 'sign_in'}
      busy={commission.isPending || phone.busy}
      testID="add-matter"
    >
      {view && (commission.isPending || view.failed) ? <MatterSteps view={view} /> : null}
      {view?.problem ? (
        <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
          {view.problem}
        </Text>
      ) : null}
      {otherError ? (
        <Text size={13.5} color={theme.colors.warnText}>
          {otherError}
        </Text>
      ) : null}
      {commission.isPending ? null : (
        <PhoneMatterPart
          phone={phone}
          locale={o.locale}
          onStart={() => {
            if (here.connection.state() !== here.state) return;
            commission.reset();
            setCode('');
            setInvalid(false);
            void phone.start(
              { ...(name.trim() ? { name: name.trim() } : {}), ...(room ? { room } : {}) },
              o.locale,
            );
          }}
        />
      )}
      {commission.isPending || phone.busy ? null : (
        <>
          <Button
            variant={phone.status === 'ready' ? 'secondary' : 'primary'}
            size="md"
            icon={Camera}
            label={w.matter.scan}
            onPress={() => setScanning(true)}
          />
          {/* No example code in the field: Android reads a placeholder as the field's name instead of its label. The
              hint under it says what to type. */}
          <FormField
            label={w.matter.code}
            value={code}
            onChangeText={(text) => {
              setCode(text);
              setInvalid(false);
            }}
            hint={w.matter.codeHint}
            error={invalid ? w.matter.invalid : null}
            mono
            secret
          />
          <FormField label={w.matter.nameOptional} value={name} onChangeText={setName} />
          <RoomChoice rooms={rooms} room={room} onRoom={setRoom} label={w.add.room} none={w.add.noRoom} />
          <Button
            variant="secondary"
            size="md"
            label={w.matter.start}
            disabled={!code.trim()}
            onPress={() => void start(code)}
          />
        </>
      )}
      <EverydayMatterGuide locale={o.locale} problem={p.problem ?? null} />
      {scanning ? (
        <Suspense fallback={null}>
          <QrScanner
            visible={scanning}
            title={w.matter.scanTitle}
            escapeLabel={w.matter.typeIt}
            onClose={() => setScanning(false)}
            onDenied={() => setScanning(false)}
            onScanned={(text) => {
              const found = matterCodeFromScan(text);
              if (!found) return w.matter.scanWrong;
              setScanning(false);
              setCode(found);
              showToast(w.matter.scanned);
              setInvalid(false);
              return null;
            }}
          />
        </Suspense>
      ) : null}
    </StepCard>
  );
}

function MatterSteps({ view }: { view: ReturnType<typeof matterProgress> }) {
  const theme = useTheme();
  return (
    <View accessibilityLiveRegion="polite" style={{ gap: 8 }}>
      {view.steps.map((s) => {
        const color =
          s.state === 'failed'
            ? theme.colors.warnText
            : s.state === 'next'
              ? theme.colors.mut
              : theme.colors.ink;
        return (
          <View key={s.step} style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 24 }}>
            {s.state === 'done' ? (
              <Check size={15} color={theme.colors.ok} />
            ) : s.state === 'now' ? (
              <WaitMark size={13} />
            ) : s.state === 'failed' ? (
              <CircleAlert size={15} color={theme.colors.warnText} />
            ) : (
              <Circle size={15} color={theme.colors.mut} />
            )}
            <Text size={14} weight={s.state === 'now' || s.state === 'failed' ? 600 : 400} color={color}>
              {s.label}
            </Text>
          </View>
        );
      })}
    </View>
  );
}

/** HomeWizard's own instruction: where to switch on its local API, under a meter that needs it. */
export function HomeWizardHelp({ o }: { o: HomeViewOptions }) {
  const theme = useTheme();
  const w = homeDeviceSetupWords(o.locale).homeWizard;
  return (
    <View style={{ marginTop: 2 }}>
      <Text size={12.5} weight={600} color={theme.colors.ink2}>
        {w.title}
      </Text>
      <Text size={12.5} lh={1.45} color={theme.colors.ink2}>
        {w.text}
      </Text>
    </View>
  );
}
