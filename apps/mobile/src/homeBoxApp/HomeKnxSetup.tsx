/** The open Home session owns every choice and one short-lived review. Only that review can save. */
import { homeSince } from '@whombat/client/home-box';
import {
  fillWords,
  homeDiscoveryWords,
  type KnxButtonStart,
  type KnxLightDraft,
  type KnxMappedLight,
  type KnxSetupReview,
  type KnxSetupStatus,
  type KnxSetupWords,
  knxDevicesSupported,
  knxFeedbackText,
  knxSetupWords,
} from '@whombat/client/home-box-app';
import { type KnxSetup, useKnxSetup } from '@whombat/client/home-box-app/react';
import { useEffect, useRef } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { HomeCard, HomeCardHead, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Cable, FileText, Layers, Lightbulb, Plus, RefreshCw, Search } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { AddressInput, useAddressInput } from './AddressInput';
import { StepCard } from './connectorStage';
import { HomeKnxDevices } from './HomeKnxSetupDevices';
import { HomeKnxSetupDraft, knxDataType, knxRoomName } from './HomeKnxSetupDraft';
import { chooseKnxProject } from './HomeKnxSetupFile';
import type { HomeBoxHere } from './here';
import { Hint } from './parts';
import { Note } from './setupParts';

interface Props {
  here: HomeBoxHere;
  discovery?: string | null | undefined;
  /** The person already chose that interface: its review opens at once. */
  go?: boolean | undefined;
  /** A wall button heard elsewhere in the app: its form opens filled in. */
  button?: KnxButtonStart | null | undefined;
  openDevice: (device: string) => void;
  /** Another page of this screen starts at its top. */
  toTop?: (() => void) | undefined;
}

interface Form {
  k: KnxSetup;
  w: KnxSetupWords;
}

/** What both KNX screens know of the interface. */
interface InterfaceForm {
  k: Pick<
    KnxSetup,
    | 'busy'
    | 'canMap'
    | 'found'
    | 'lastScanAt'
    | 'address'
    | 'refresh'
    | 'scan'
    | 'setAddress'
    | 'previewInterface'
  > & {
    status: Pick<KnxSetupStatus, 'interface' | 'tunnel'> | null;
    notice: string | null;
    review: unknown;
  };
  w: KnxSetupWords;
}

const body = { padding: 16, paddingTop: 4, gap: 10 };

/** Where the person is in setting up KNX, above its own cards: the interface first, then the devices. */
export function KnxSteps({
  w,
  tunnel,
  ready,
  mapped,
}: {
  w: KnxSetupWords;
  /** How its interface is, while it isn't ready. */
  tunnel: KnxSetupStatus['tunnel'] | null;
  /** The interface has a tunnel for Home. */
  ready: boolean;
  /** How many devices Home has from it. */
  mapped: number;
}) {
  return (
    <StepCard enter title={w.title} step={!ready ? 'find' : mapped ? 'check' : 'choose'} testID="knx-steps">
      {!ready && tunnel ? (
        <Text size={14.5} lh={1.5}>
          {[w.tunnel[tunnel], w.interfaceHint].join(' ')}
        </Text>
      ) : null}
    </StepCard>
  );
}

/** A box from 2.53 sets up any KNX device; one before it keeps the screen for lights. */
export function HomeKnxSetup(props: Props) {
  const { here } = props;
  const version = here.state?.phase === 'open' ? here.state.api : here.version;
  return knxDevicesSupported(version, here.role) ? (
    <HomeKnxDevices {...props} />
  ) : (
    <HomeKnxLights {...props} />
  );
}

/** The interface a person already chose, taken up once Home has read what is there. */
export function useKnxChosen(
  k: Pick<KnxSetup, 'access' | 'found' | 'busy'> & {
    status: Pick<KnxSetupStatus, 'interface' | 'tunnel'> | null;
    previewInterface: KnxSetup['previewInterface'];
  },
  discovery: string | null | undefined,
  go: boolean | undefined,
) {
  const asked = useRef(false);
  const item =
    go && k.access === 'ready' && k.status && !k.busy ? k.found.find((f) => f.id === discovery) : null;
  const used = k.status?.tunnel !== 'off' && item?.address === k.status?.interface;
  const { previewInterface } = k;
  useEffect(() => {
    if (!item || used || asked.current) return;
    asked.current = true;
    void previewInterface(item.id);
  }, [item, used, previewInterface]);
}

function HomeKnxLights({ here, discovery, go, openDevice }: Props) {
  const { rawLocale } = useI18n();
  const k = useKnxSetup(here);
  const w = knxSetupWords(rawLocale);
  const { status, notice, review } = k;
  const ready = k.access === 'ready';
  useKnxChosen(k, discovery, go);
  return (
    <View style={{ gap: 16 }}>
      <KnxSteps w={w} tunnel={status?.tunnel ?? null} ready={k.canMap} mapped={status?.mapped ?? 0} />
      {!ready ? (
        <Note live warn={k.access !== 'checking'}>
          {w.access[k.access]}
        </Note>
      ) : null}
      {k.busy ? <Note live>{w.busy[k.busy]}</Note> : null}
      {notice ? (
        <Note live warn={!['saved', 'added', 'enabled', 'already_set'].includes(notice)}>
          {w.notice[notice]}
        </Note>
      ) : null}
      {k.access === 'failed' ? (
        <Button wrap label={w.refresh} disabled={!!k.busy} onPress={() => void k.refresh()} />
      ) : null}
      {ready && status ? (
        <>
          <Interface k={k} w={w} />
          <HomeCard>
            <HomeCardHead icon={Layers} title={w.devices} sub={w.mapped(status.mapped)} />
            <View style={body}>
              <Hint>{w.imported(status.imported)}</Hint>
              {status.imported > 0 ? <Hint>{w.importedHint}</Hint> : null}
            </View>
          </HomeCard>
          {review ? (
            <Review k={k} w={w} review={review} />
          ) : k.busy === 'apply' ? null : k.draft ? (
            <HomeKnxSetupDraft k={k} w={w} draft={k.draft} />
          ) : (
            <SetupOptions k={k} w={w} discovery={discovery} openDevice={openDevice} />
          )}
        </>
      ) : null}
    </View>
  );
}

function SetupOptions({ k, w, discovery, openDevice }: Form & Pick<Props, 'discovery' | 'openDevice'>) {
  const lights = k.status?.lights ?? [];
  const gatewaysFirst = !k.canMap || !!discovery;
  return (
    <>
      {gatewaysFirst ? <Gateways k={k} w={w} discovery={discovery} /> : null}
      <HomeHeading title={w.lights} />
      {lights.length === 0 ? <Hint>{w.empty}</Hint> : null}
      {k.canMap ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 12 }}>
            <Button wrap icon={Plus} label={w.manual} disabled={!!k.busy} onPress={() => k.startManual()} />
            <Hint>{w.ets.privacy}</Hint>
            <Button
              wrap
              variant="secondary"
              icon={FileText}
              label={w.ets.pick}
              disabled={!!k.busy}
              onPress={() => void chooseKnxProject(k)}
            />
            {k.projectProblem ? (
              <Note warn live>
                {w.ets.problem[k.projectProblem]}
              </Note>
            ) : null}
          </View>
        </HomeCard>
      ) : null}
      {lights.map((light) => (
        <MappedLight key={light.device} k={k} w={w} light={light} openDevice={openDevice} />
      ))}
      {!gatewaysFirst ? <Gateways k={k} w={w} /> : null}
    </>
  );
}

export function Interface({ k, w }: InterfaceForm) {
  const theme = useTheme();
  const status = k.status;
  // Until there is one, the step above says to choose it.
  if (!status || status.tunnel === 'not_set') return null;
  return (
    <HomeCard>
      <HomeCardHead icon={Cable} title={w.interface} sub={status.interface} />
      <View style={body}>
        <Text size={15} weight={600} lh={1.4} color={k.canMap ? theme.colors.okText : theme.colors.ink}>
          {w.tunnel[status.tunnel]}
        </Text>
        <Hint>{w.interfaceHint}</Hint>
        {!k.review ? (
          <Button
            wrap
            label={w.refresh}
            variant="secondary"
            icon={RefreshCw}
            disabled={!!k.busy}
            onPress={() => void k.refresh()}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

export function Gateways({ k, w, discovery }: InterfaceForm & Pick<Props, 'discovery'>) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const disabled = !!k.busy;
  const current = k.status?.tunnel === 'off' ? null : k.status?.interface;
  const typed = useAddressInput(k.address);
  const go = () => {
    const address = typed.read();
    if (!address || disabled) return;
    k.setAddress(address);
    void k.previewInterface();
  };
  return (
    <HomeCard>
      <HomeCardHead
        icon={Search}
        title={k.found.length ? w.found : w.interface}
        sub={
          k.lastScanAt
            ? fillWords(homeDiscoveryWords(rawLocale).lastScan, {
                when: homeSince(k.lastScanAt, { locale: rawLocale }),
              })
            : null
        }
      />
      <View style={body}>
        {k.found.map((item) => {
          const selected = discovery === item.id;
          return (
            <View
              key={item.id}
              style={{
                gap: 8,
                ...(selected && {
                  padding: 12,
                  borderRadius: theme.radii.panel,
                  backgroundColor: theme.colors.sf2,
                }),
              }}
            >
              <Text weight={600} size={15}>
                {item.name}
              </Text>
              <Hint>{[item.model, item.address].filter(Boolean).join(' · ')}</Hint>
              <Button
                wrap
                variant={selected ? 'primary' : 'secondary'}
                label={w.reviewInterface}
                accessibilityLabel={[w.reviewInterface, item.name, item.address].join(' · ')}
                accessibilityState={{ selected }}
                disabled={disabled || item.address === current}
                onPress={() => void k.previewInterface(item.id)}
              />
            </View>
          );
        })}
        <Button wrap variant="secondary" label={w.scan} disabled={disabled} onPress={() => void k.scan()} />
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingTop: 12 }}>
          <AddressInput
            field={{
              ...typed,
              setText: (value) => {
                typed.setText(value);
                k.setAddress(value);
              },
            }}
            label={w.address}
            error={k.notice === 'invalid_address' || k.notice === 'unreachable' ? w.notice[k.notice] : null}
            disabled={disabled}
            onGo={go}
          />
        </View>
        <Button
          wrap
          label={w.reviewInterface}
          variant="secondary"
          disabled={disabled || !typed.text.trim() || typed.text.trim() === current}
          onPress={go}
        />
      </View>
    </HomeCard>
  );
}

function LightDetails({ k, w, light }: Form & { light: KnxLightDraft | KnxMappedLight }) {
  return (
    <View style={{ gap: 4 }}>
      <Text size={16} weight={700} accessibilityRole="header">
        {light.name}
      </Text>
      <Hint>{knxRoomName(k.rooms, light.room, w)}</Hint>
      <Hint>{[w.dpt, knxDataType(light.dpt, w)].join(' · ')}</Hint>
      <Hint>{[w.feedback, light.feedback ?? '—'].join(' · ')}</Hint>
      <Hint>{[w.commandAddress, light.command ?? w.noCommand].join(' · ')}</Hint>
    </View>
  );
}

function MappedLight({
  k,
  w,
  light,
  openDevice,
}: Form & Pick<Props, 'openDevice'> & { light: KnxMappedLight }) {
  const { rawLocale } = useI18n();
  const canCheck =
    k.canMap && light.source !== 'imported' && (light.control === 'waiting' || light.control === 'verified');
  return (
    <HomeCard>
      <View style={{ padding: 16, gap: 10 }}>
        <LightDetails k={k} w={w} light={light} />
        <Text size={14} weight={600} lh={1.4}>
          {[w.source[light.source], w.control[light.control]].join(' · ')}
        </Text>
        {canCheck ? (
          <>
            <Hint>{w.wall}</Hint>
            <Button
              wrap
              label={w.refreshFeedback}
              accessibilityLabel={`${w.refreshFeedback} · ${light.name}`}
              variant="secondary"
              disabled={!!k.busy}
              onPress={() => void k.refreshFeedback(light.device)}
            />
            {k.feedback?.device === light.device ? (
              <Text size={15} weight={600} accessibilityLiveRegion="polite">
                {`${w.reading} · ${knxFeedbackText(k.feedback.value, rawLocale)}`}
              </Text>
            ) : null}
            {k.canEnable(light.device) ? (
              <Button
                wrap
                label={w.reviewEnable}
                disabled={!!k.busy}
                onPress={() => void k.previewEnable(light.device)}
              />
            ) : null}
          </>
        ) : null}
        <Button
          wrap
          variant="secondary"
          label={w.openDevice}
          accessibilityLabel={`${w.openDevice} · ${light.name}`}
          disabled={!!k.busy}
          onPress={() => openDevice(light.device)}
        />
      </View>
    </HomeCard>
  );
}

/** A fresh sheet starts at the first returned detail even when the last light was far down the page. */
function Review({ k, w, review }: Form & { review: KnxSetupReview }) {
  const { rawLocale } = useI18n();
  const back = () => k.cancelReview();
  const title =
    review.kind === 'interface' ? w.reviewInterface : review.kind === 'add' ? w.reviewAdd : w.reviewEnable;
  const confirm =
    review.kind === 'interface'
      ? w.saveInterface
      : review.kind === 'add'
        ? w.confirmAdd(review.lights.length)
        : w.confirmEnable;
  return (
    <Sheet visible label={title} onClose={back} dismissible={!k.busy}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 16, paddingVertical: 12, gap: 12 }}>
        <HomeHeading title={title} />
        {review.kind === 'interface' ? (
          <>
            <HomeCard>
              <HomeCardHead icon={Cable} title={w.chosen} sub={review.name} />
              <View style={body}>
                <Text size={15} weight={600}>
                  {review.address}
                </Text>
                <Hint>{w.interfaceReview}</Hint>
              </View>
            </HomeCard>
            {review.previous && review.previous !== review.address ? (
              <>
                <Hint>{`${w.previous} · ${review.previous}`}</Hint>
                <Note warn>{w.replace}</Note>
              </>
            ) : null}
          </>
        ) : review.kind === 'add' ? (
          <>
            <Hint>{w.source[review.source]}</Hint>
            {review.lights.map((light) => (
              <HomeCard key={light.feedback}>
                <View style={{ padding: 16 }}>
                  <LightDetails k={k} w={w} light={light} />
                </View>
              </HomeCard>
            ))}
            <Hint>{w.reviewHint}</Hint>
          </>
        ) : (
          <>
            <HomeCard>
              <HomeCardHead icon={Lightbulb} title={w.source[review.light.source]} />
              <View style={body}>
                <LightDetails k={k} w={w} light={review.light} />
                <Text
                  size={15}
                  weight={600}
                >{`${w.reading} · ${knxFeedbackText(review.feedback.value, rawLocale)}`}</Text>
              </View>
            </HomeCard>
            <Note warn>{w.enableHint}</Note>
          </>
        )}
        <Hint>{w.expiry}</Hint>
        <Button wrap label={confirm} disabled={!!k.busy} onPress={() => void k.confirm()} />
        <Button
          wrap
          label={review.kind === 'enable' ? w.cancel : w.back}
          variant="secondary"
          disabled={!!k.busy}
          onPress={back}
        />
      </SheetScrollView>
    </Sheet>
  );
}
