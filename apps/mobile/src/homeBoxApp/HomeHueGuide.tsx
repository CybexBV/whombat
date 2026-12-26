/** A guide belongs to the open Home session. Pairing and placing its devices are separate decisions. */

import {
  type ConnectorDirectoryAction,
  type ConnectorDirectoryFamily,
  connectorLogo,
  connectorPageWords,
  fillWords,
  type HueGuideReview,
  type HueGuideWords,
  hueGuideWords,
} from '@whombat/client/home-box-app';
import { type HueGuide, useHueButtonSeconds, useHueGuide } from '@whombat/client/home-box-app/react';
import type { HomeConnectorStep } from '@whombat/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, type TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { DeviceGuide } from '../screens/homeBox/DeviceGuide';
import { HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { ChevronDown } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { AddressInput, useAddressInput } from './AddressInput';
import { ConnectorRow } from './connectorLook';
import { StepCard, useStageAddress, useStageField, useStagePage } from './connectorStage';
import { ConnectorDone, useConnectorDoors } from './HomeConnectorDone';
import type { HomeBoxHere } from './here';
import { Choices, FieldLabel, Hint } from './parts';
import { Note } from './setupParts';

interface Props {
  here: HomeBoxHere;
  action: Extract<ConnectorDirectoryAction, { kind: 'hue' | 'resume' }>;
  family: ConnectorDirectoryFamily;
  /** The person already said which bridge: it starts at once. */
  go?: boolean;
  close: () => void;
}

interface Form {
  g: HueGuide;
  w: HueGuideWords;
}

const HUE_LOGO = connectorLogo({ id: 'c-philips-hue', brand: 'philips-hue' });
const localInput = {
  autoComplete: 'off',
  importantForAutofill: 'no',
  autoCorrect: false,
  spellCheck: false,
} as const;

/** Keep the connected review in the session hook while the person checks names in another app.
 * A hidden pairing must stop checking the button and wait for an explicit Resume. */
function useVisibleGuide(here: HomeBoxHere, close: () => void) {
  const guide = useHueGuide(here);
  const connected = guide.phase === 'connected';
  const [visit, setVisit] = useState(() => (AppState.currentState === 'active' ? Symbol() : null));
  const current = useRef(visit);
  useLayoutEffect(() => {
    current.current = visit;
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') setVisit(Symbol());
      else if (state === 'background') {
        current.current = null;
        setVisit(null);
        if (!connected) close();
      }
    });
    return () => {
      current.current = null;
      sub.remove();
    };
  }, [close, connected, visit]);
  if (visit === null) return null;

  // Native input can arrive after the controls disappear, even after the app comes back.
  function visible<Args extends unknown[], Result>(run: (...args: Args) => Result) {
    return (...args: Args) => {
      if (visit === current.current && AppState.currentState === 'active') return run(...args);
    };
  }
  return {
    ...guide,
    close: visible(close),
    refresh: visible(guide.refresh),
    begin: visible(guide.begin),
    resume: visible(guide.resume),
    approve: visible(guide.approve),
    retry: visible(guide.retry),
    recover: visible(guide.recover),
    cancel: visible(guide.cancel),
    reset: visible(guide.reset),
    edit: visible(guide.edit),
    skip: visible(guide.skip),
    finish: visible(guide.finish),
  };
}

const STEP: Readonly<Record<string, HomeConnectorStep>> = {
  idle: 'find',
  cancelled: 'find',
  failed: 'find',
  confirm: 'sign_in',
  press_button: 'sign_in',
  wait: 'sign_in',
  connected: 'choose',
};

export function HomeHueGuide({ here, action, family, go = false, close }: Props) {
  const { rawLocale } = useI18n();
  const g = useVisibleGuide(here, close);
  const page = useStagePage();
  const doors = useConnectorDoors(here, family.title);
  const w = hueGuideWords(rawLocale);
  useStageAddress(g?.target?.address);
  if (!g) return null;
  const { phase } = g;
  if (g.access === 'ready' && phase === 'done')
    return (
      <ConnectorDone
        page={page}
        title={fillWords(connectorPageWords(rawLocale).done.title, { name: family.title })}
        doors={doors}
        close={() => {
          g.reset();
          g.close();
        }}
      >
        {g.added.map((d) => (
          <DeviceGuide
            key={d.id}
            here={here}
            device={d.id}
            name={d.name}
            locale={rawLocale}
            auto={g.added.length === 1}
          />
        ))}
      </ConnectorDone>
    );
  const title = phase === 'confirm' || phase === 'connected' || phase === 'cancelled' ? w[phase] : w.title;
  return (
    <StepCard
      enter
      title={title}
      step={STEP[phase] ?? 'find'}
      steps={!(action.kind === 'hue' && action.target && 'connection' in action.target)}
      testID={`hue-${phase}`}
    >
      {g.access !== 'ready' ? (
        <>
          <Note live warn={g.access !== 'checking'}>
            {w.access[g.access]}
          </Note>
          {g.access === 'failed' ? (
            <Button wrap label={w.refresh} disabled={!!g.busy} onPress={() => void g.refresh()} />
          ) : null}
        </>
      ) : phase === 'idle' ? (
        <ChooseBridge g={g} w={w} action={action} family={family} go={go} close={g.close} />
      ) : (
        <BridgeStep g={g} w={w} close={g.close} />
      )}
    </StepCard>
  );
}

function BridgeChoice({
  bridge,
  label,
  disabled,
  choose,
}: {
  bridge: { name: string; address: string | null };
  label: string;
  disabled: boolean;
  choose: () => void;
}) {
  return (
    <ConnectorRow
      logo={HUE_LOGO}
      name={bridge.name}
      detail={bridge.address}
      button={{
        label,
        draw: (
          <Button
            label={label}
            accessibilityLabel={[label, bridge.name, bridge.address].filter(Boolean).join(' · ')}
            disabled={disabled}
            onPress={choose}
            style={{ paddingHorizontal: 16 }}
          />
        ),
      }}
    />
  );
}

/** Only the directory snapshot the person opened can identify the row. Starting replaces a discovery with a pending setup. */
function ChooseBridge({ g, w, family, action, go, close }: Form & Omit<Props, 'here'>) {
  const disabled = !!g.busy;
  const found = family.found.filter(
    ({ action, item }) =>
      action?.kind === 'hue' && item.maker === 'hue' && (item.state === 'new' || item.state === 'needs_step'),
  );
  const target = action.kind === 'hue' ? action.target : null;
  const pending = action.kind === 'resume' && family.pending.find((p) => p.setup === action.setup);
  const connection =
    target &&
    'connection' in target &&
    family.connections.find((c) => c.id === target.connection && c.address && c.bridgeId);
  const discovery = target && 'discovery' in target && found.find(({ item }) => item.id === target.discovery);
  const manual = action.kind === 'hue' && !target;

  const begun = useRef(false);
  useEffect(() => {
    if (!go || begun.current || disabled) return;
    begun.current = true;
    if (pending) void g.resume(pending);
    else if (connection) void g.begin({ connection });
    else if (discovery) void g.begin({ discovery: discovery.item });
  }, [go, disabled, pending, connection, discovery, g]);

  if (!pending && !connection && !discovery && !manual) {
    return (
      <>
        <Note live warn>
          {w.notice.changed}
        </Note>
        <Button wrap label={w.back} onPress={() => close()} />
      </>
    );
  }

  return (
    <>
      {pending ? (
        <BridgeChoice
          bridge={pending}
          label={w.resume}
          disabled={disabled}
          choose={() => void g.resume(pending)}
        />
      ) : null}
      {connection ? (
        <BridgeChoice
          bridge={connection}
          label={w.reconnect}
          disabled={disabled}
          choose={() => void g.begin({ connection })}
        />
      ) : null}
      {manual || discovery ? (
        <>
          {(discovery ? [discovery] : found).map(({ item }) => (
            <BridgeChoice
              key={item.id}
              bridge={item}
              label={w.start}
              disabled={disabled}
              choose={() => void g.begin({ discovery: item })}
            />
          ))}
          {manual ? <ManualAddress g={g} w={w} /> : null}
        </>
      ) : null}
      {g.notice && g.notice !== 'invalid_address' ? (
        <Note live warn>
          {w.notice[g.notice]}
        </Note>
      ) : null}
      {g.busy ? <Note live>{w.busy[g.busy]}</Note> : null}
    </>
  );
}

function ManualAddress({ g, w }: Form) {
  const typed = useAddressInput();
  const input = useRef<TextInput>(null);
  useStageField(() => input.current?.focus());
  const go = () => {
    const address = typed.read();
    if (address && !g.busy) void g.begin({ address });
  };
  return (
    <>
      <AddressInput
        field={{
          ...typed,
          setText: (text) => {
            if (g.notice === 'invalid_address') g.reset();
            typed.setText(text);
          },
        }}
        label={w.address}
        hint={w.addressHint}
        error={g.notice === 'invalid_address' ? w.notice.invalid_address : null}
        disabled={!!g.busy}
        inputRef={input}
        onGo={go}
      />
      <Button wrap label={w.start} disabled={!!g.busy || !typed.text.trim()} onPress={go} />
    </>
  );
}

function stepInstruction(g: HueGuide, w: HueGuideWords) {
  switch (g.phase) {
    case 'confirm':
      return g.instruction ?? w.saves;
    case 'press_button':
      return g.instruction ?? w.press;
    case 'wait':
      return g.instruction ?? w.wait;
    case 'connected':
      return w.saved;
    default:
      return null;
  }
}

/** A stable hint while Home checks, without a new announcement for each attempt. */
function ButtonProgress({ until, w }: { until: string; w: HueGuideWords }) {
  const seconds = useHueButtonSeconds(until);
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 12, rowGap: 4 }}>
      <Hint>{w.busy.check}</Hint>
      {seconds > 0 ? (
        <Text
          accessibilityRole="timer"
          accessibilityLiveRegion="none"
          size={13.5}
          lh={1.5}
          color={theme.colors.ink2}
          style={{ fontVariant: ['tabular-nums'] }}
        >
          {w.remaining(seconds)}
        </Text>
      ) : null}
    </View>
  );
}

function BridgeStep({ g, w, close }: Form & Pick<Props, 'close'>) {
  const { phase, target, busy, notice, recovery } = g;
  const instruction = stepInstruction(g, w);
  const checking = phase === 'press_button' || phase === 'wait';
  return (
    <>
      {target ? (
        <View style={{ gap: 2 }}>
          <Text size={15} weight={600} lh={1.35}>
            {target.name}
          </Text>
          {target.address ? <Hint>{target.address}</Hint> : null}
        </View>
      ) : null}
      {instruction ? (
        <Text size={15} lh={1.5} accessibilityLiveRegion="polite">
          {instruction}
        </Text>
      ) : null}
      {phase === 'press_button' && g.until && busy !== 'cancel' ? (
        <ButtonProgress until={g.until} w={w} />
      ) : null}
      {notice && !(g.review && notice === 'invalid_placement') ? (
        <Note live warn>
          {w.notice[notice]}
        </Note>
      ) : null}
      {phase === 'confirm' ? (
        <Button wrap size="lg" label={w.approve} disabled={!!busy} onPress={() => void g.approve()} />
      ) : null}
      {recovery === 'retry' ? (
        <Button wrap label={w.retry} disabled={!!busy} onPress={() => void g.retry()} />
      ) : null}
      {recovery === 'resume' ? (
        <Button wrap label={w.resume} disabled={!!busy} onPress={() => void g.recover()} />
      ) : null}
      {g.canCancel ? (
        <Button wrap variant="secondary" label={w.cancel} onPress={() => void g.cancel()} />
      ) : null}
      {recovery === 'start' || phase === 'cancelled' ? (
        <Button
          wrap
          label={w.back}
          disabled={!!busy}
          onPress={() => {
            g.reset();
            close();
          }}
        />
      ) : null}
      {busy && (!checking || busy === 'cancel') ? <Note live>{w.busy[busy]}</Note> : null}
      {phase === 'connected' ? (
        <>
          {g.canSkip ? (
            <Button wrap variant="secondary" label={w.skip} onPress={() => void g.skip()} />
          ) : null}
          {g.review ? <Review g={g} w={w} review={g.review} /> : null}
          {g.showReviewRefresh ? (
            <Button wrap label={w.refresh} disabled={!!busy} onPress={() => void g.recover()} />
          ) : null}
        </>
      ) : null}
    </>
  );
}

function Review({ g, w, review }: Form & { review: HueGuideReview }) {
  const theme = useTheme();
  const { t } = useMobileT();
  const [choosing, setChoosing] = useState<string | null>(null);
  const selected = review.devices.find((row) => row.id === choosing);
  const close = () => setChoosing(null);
  const rooms = review.rooms.map(({ id, name, floor }) => ({
    value: id,
    label: [name, floor].filter(Boolean).join(' · '),
  }));
  return (
    <>
      <Text size={15} weight={600} accessibilityRole="header">
        {w.review}
      </Text>
      {!review.devices.length ? <Hint>{w.empty}</Hint> : !rooms.length ? <Hint>{w.noRooms}</Hint> : null}
      {review.devices.map((row) => {
        const room = rooms.find((r) => r.value === row.room)?.label ?? w.noRoom;
        return (
          <View
            key={row.id}
            style={{
              borderWidth: 1,
              borderColor: theme.colors.line2,
              borderRadius: 12,
              padding: 14,
              gap: 12,
            }}
          >
            <FormField
              {...localInput}
              label={w.name}
              accessibilityLabel={`${row.original.name} · ${w.name}`}
              value={row.name}
              editable={!g.busy}
              maxLength={80}
              error={g.notice === 'invalid_placement' && !row.name.trim() ? w.notice.invalid_placement : null}
              onChangeText={(name) => g.edit(row.id, { name })}
            />
            {rooms.length ? (
              <View style={{ gap: 6 }}>
                <FieldLabel>{w.room}</FieldLabel>
                <Button
                  wrap
                  variant="secondary"
                  icon={ChevronDown}
                  label={room}
                  accessibilityLabel={`${row.original.name} · ${w.room} · ${room}`}
                  accessibilityState={{ expanded: choosing === row.id }}
                  disabled={!!g.busy}
                  onPress={() => setChoosing(row.id)}
                />
              </View>
            ) : null}
          </View>
        );
      })}
      {review.devices.length ? (
        <Button wrap label={w.finish} disabled={!g.canFinish} onPress={() => void g.finish()} />
      ) : null}
      {selected && !g.busy ? (
        <Sheet visible label={w.room} onClose={close}>
          <View style={{ flexShrink: 1, paddingHorizontal: 16, gap: 12 }}>
            <HomeHeading title={w.room} />
            <SheetScrollView>
              <Choices
                label={w.room}
                options={[{ value: '', label: w.noRoom }, ...rooms]}
                value={selected.room ?? ''}
                onChange={(room) => {
                  g.edit(selected.id, { room: room || null });
                  close();
                }}
              />
            </SheetScrollView>
            <Button wrap variant="secondary" label={t('screens2.common.cancel')} onPress={close} />
          </View>
        </Sheet>
      ) : null}
    </>
  );
}
