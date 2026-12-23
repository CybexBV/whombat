/** Signed setup and installed connectors inside the directory's scroll view. The open Home session owns every action. */
import { useHomeOverview } from '@whombat/client/home-box/react';
import type {
  ConnectorManage,
  ConnectorManageAction,
  ConnectorManagePanel,
  ConnectorPage,
} from '@whombat/client/home-box-app';
import type { HomeConnectorStep } from '@whombat/core';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeCard, HomeCardHead, HomeDot, HomeRow } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField, FormMessage } from '../ui/formField';
import { Check, History, RefreshCw, ShieldCheck, Trash } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { StepCard, useStagePage } from './connectorStage';
import { CameIn, ConnectorDone, useConnectorDoors } from './HomeConnectorDone';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { Choices, FieldLabel, foldIcon, Hint, NoteBox } from './parts';
import { Note } from './setupNote';

interface Props {
  manager: ConnectorManage;
  learning: (() => void) | null;
  settings: () => void;
  openDevice: (device: string) => void;
}

type Words = ConnectorManage['words'];
type Panel<K extends ConnectorManagePanel['kind']> = Extract<ConnectorManagePanel, { kind: K }>;
const body = { padding: 16, gap: 12 };

export function HomeConnectorManage(props: Props) {
  const { panel } = props.manager;
  const [active, setActive] = useState(() => AppState.currentState === 'active');
  useEffect(() => {
    const sub = AppState.addEventListener('change', (state) => setActive(state === 'active'));
    if (Platform.OS !== 'android') return () => sub.remove();
    // Android also blurs without changing AppState when the notification shade covers the form.
    const blur = AppState.addEventListener('blur', () => setActive(false));
    const focus = AppState.addEventListener('focus', () => setActive(AppState.currentState === 'active'));
    return () => {
      sub.remove();
      blur.remove();
      focus.remove();
    };
  }, []);
  // Unmount the fields when the app leaves the foreground. The directory unmounts us on navigation blur.
  return active && panel ? <Form key={panel.key} {...props} panel={panel} /> : null;
}

/** Native events can arrive together or after a form has gone out of sight. A new review gets a new key. */
function usePressOnce() {
  const available = useRef(false);
  useLayoutEffect(() => {
    available.current = true;
    return () => {
      available.current = false;
    };
  }, []);
  return () => {
    if (!available.current) return false;
    available.current = false;
    return true;
  };
}

const stepOf = (panel: ConnectorManagePanel): HomeConnectorStep =>
  panel.kind === 'install'
    ? 'check'
    : panel.kind === 'step'
      ? panel.fields.length || panel.step === 'press_button'
        ? 'sign_in'
        : 'check'
      : panel.kind === 'installed' || panel.kind === 'remove' || panel.kind === 'removed'
        ? 'repair'
        : 'find';

function Form({ manager, learning, settings, openDevice, panel }: Props & { panel: ConnectorManagePanel }) {
  const { words: w } = manager;
  const page = useStagePage();
  const here = useHomeBoxScope();
  const accept = usePressOnce();

  function close(then?: () => void) {
    if (!accept()) return;
    manager.close();
    then?.();
  }

  const busy = manager.busy || panel.kind === 'busy';
  const step = stepOf(panel);
  if (panel.kind === 'added' && !busy && here)
    return (
      <Added
        panel={panel}
        here={here}
        w={w}
        page={page}
        openDevice={(device) => close(() => openDevice(device))}
        close={() => close()}
      />
    );
  const done = panel.kind === 'removed';
  const closing = (
    <Button
      wrap
      label={done ? w.done : w.close}
      variant={done ? 'primary' : 'secondary'}
      onPress={() => close()}
    />
  );
  return (
    <>
      <StepCard enter title={panel.title} step={step} steps={step !== 'repair'} busy={busy} testID="manage">
        {busy ? null : (
          <>
            {panel.kind === 'install' ? <Install panel={panel} w={w} /> : null}
            {panel.kind === 'step' ? <Step panel={panel} w={w} /> : null}
            {panel.kind === 'installed' ? (
              <Version
                panel={panel}
                w={w}
                learning={panel.learning && learning ? () => close(learning) : null}
              />
            ) : null}
            {panel.kind === 'remove' ? <Note warn>{w.removeDetail}</Note> : null}
            {panel.kind === 'removed' && panel.notice ? (
              <Note warn live>
                {panel.notice}
              </Note>
            ) : null}
            {panel.kind === 'error' ? (
              <>
                {panel.detail ? (
                  <Note warn live>
                    {panel.detail}
                  </Note>
                ) : null}
                {panel.again ? <Button wrap label={w.again} onPress={() => panel.again?.()} /> : null}
                {panel.settings ? <Button wrap label={w.settings} onPress={() => close(settings)} /> : null}
              </>
            ) : null}
            {panel.kind === 'installed' || panel.kind === 'remove' ? null : closing}
          </>
        )}
      </StepCard>
      {busy ? null : panel.kind === 'installed' ? (
        <>
          <Installed panel={panel} w={w} />
          {closing}
        </>
      ) : panel.kind === 'remove' ? (
        <Removal panel={panel} w={w} />
      ) : null}
    </>
  );
}

/** A download that is in: its devices, what it may do, and what to start with. */
function Added({
  panel,
  here,
  w,
  page,
  openDevice,
  close,
}: {
  panel: Panel<'added'>;
  here: HomeBoxHere;
  w: Words;
  page: ConnectorPage | null;
  openDevice: (device: string) => void;
  close: () => void;
}) {
  const doors = useConnectorDoors(here, page?.name ?? panel.title);
  return (
    <ConnectorDone page={page} title={panel.title} line={w.newActions} doors={doors} close={close}>
      <CameIn devices={panel.devices} open={openDevice} />
    </ConnectorDone>
  );
}

const privateInput = {
  autoCapitalize: 'none',
  autoComplete: 'off',
  autoCorrect: false,
  spellCheck: false,
  smartInsertDelete: false,
  textContentType: 'none',
  importantForAutofill: 'no',
  disableFullscreenUI: true,
} as const;

function Install({ panel, w }: { panel: Panel<'install'>; w: Words }) {
  const { t } = useMobileT();
  const here = useHomeBoxScope();
  const overview = useHomeOverview(here?.api ?? null);
  const accept = usePressOnce();
  const [name, setName] = useState('');
  const [room, setRoom] = useState('');
  const [open, setOpen] = useState(false);
  const rooms = (overview.data?.floors ?? []).flatMap((floor) =>
    floor.rooms.map((r) => ({ value: r.id, label: [r.name, floor.name].filter(Boolean).join(' · ') })),
  );
  const chosen = rooms.find((r) => r.value === room);
  const missing = !!room && !chosen;
  function add() {
    if (missing || !accept()) return;
    const trimmed = name.trim();
    void panel.submit({ ...(trimmed ? { name: trimmed } : {}), room: room || null });
  }
  return (
    <>
      <View style={{ gap: 2 }}>
        <Text size={15} weight={600} lh={1.35}>
          {panel.name}
        </Text>
        <Hint>{[panel.model, panel.address].filter(Boolean).join(' · ')}</Hint>
      </View>
      <Hint>{w.ready}</Hint>
      <NoteBox>{w.link}</NoteBox>
      <Hint>{w.placement}</Hint>
      <FormField
        {...privateInput}
        label={w.name}
        placeholder={panel.name}
        value={name}
        maxLength={80}
        onChangeText={setName}
      />
      <View style={{ gap: 6 }}>
        <FieldLabel>{w.room}</FieldLabel>
        {overview.isLoading ? <Hint>{t('managed.loading')}</Hint> : null}
        {overview.isError ? (
          <>
            <FormMessage text={t('ui.couldnt-load-it')} />
            <Button wrap variant="secondary" label={w.refresh} onPress={() => void overview.refetch()} />
          </>
        ) : null}
        {rooms.length || missing ? (
          <>
            <Button
              wrap
              variant="secondary"
              icon={foldIcon(open)}
              label={chosen?.label ?? w.noRoom}
              accessibilityLabel={`${w.room} · ${chosen?.label ?? w.noRoom}`}
              accessibilityState={{ expanded: open }}
              onPress={() => setOpen(!open)}
            />
            {open ? (
              <Choices
                label={w.room}
                options={[{ value: '', label: w.noRoom }, ...rooms]}
                value={room}
                onChange={(value) => {
                  setRoom(value);
                  setOpen(false);
                }}
              />
            ) : null}
          </>
        ) : overview.data ? (
          <Hint>{w.noRoom}</Hint>
        ) : null}
      </View>
      <FormMessage text={missing ? w.changed : panel.error} />
      <Button wrap label={w.add} disabled={missing} onPress={add} />
    </>
  );
}

function Step({ panel, w }: { panel: Panel<'step'>; w: Words }) {
  const { fields, step, submit, primary } = panel;
  const theme = useTheme();
  const accept = usePressOnce();
  const blank = () => Object.fromEntries(fields.map((field) => [field.key, '']));
  const [values, setValues] = useState<Record<string, string>>(blank);
  const incomplete = fields.some(({ key, digits }) => {
    const value = values[key];
    return !value || (digits && (value.length !== digits || /[^0-9]/.test(value)));
  });

  function send() {
    if (!submit || incomplete || !accept()) return;
    if (step === 'fields' || step === 'code_on_device') {
      void submit(values);
      setValues(blank());
    } else {
      void submit();
    }
  }

  return (
    <>
      <Hint>{[panel.connector, panel.progress].filter(Boolean).join(' · ')}</Hint>
      {panel.detail ? <Text lh={1.5}>{panel.detail}</Text> : null}
      {panel.remaining ? <Hint>{panel.remaining}</Hint> : null}
      {step === 'wait' ? <ActivityIndicator color={theme.colors.brand} /> : null}
      {fields.length > 0 ? <NoteBox>{w.private}</NoteBox> : null}
      {fields.map((field) => (
        <FormField
          key={field.key}
          {...privateInput}
          label={field.label}
          maxLength={field.maxLength}
          secret={field.secret || step === 'code_on_device'}
          mono={!!field.digits || field.secret}
          keyboardType={field.digits ? 'number-pad' : 'default'}
          value={values[field.key] ?? ''}
          onChangeText={(text) => setValues((before) => ({ ...before, [field.key]: text }))}
        />
      ))}
      <FormMessage text={panel.error} />
      {submit && primary ? <Button wrap label={primary} disabled={incomplete} onPress={send} /> : null}
    </>
  );
}

function Version({
  panel,
  w,
  learning,
}: {
  panel: Panel<'installed'>;
  w: Words;
  learning: Props['learning'];
}) {
  const { t } = useMobileT();
  return (
    <>
      {panel.notice ? <Note live>{panel.notice}</Note> : null}
      <Hint>{`${t('screens.version')} ${panel.version}`}</Hint>
      {panel.maintenance ? <Hint>{panel.maintenance}</Hint> : null}
      {learning ? (
        <Button wrap icon={History} variant="secondary" label={w.learning} onPress={learning} />
      ) : null}
    </>
  );
}

function Installed({ panel, w }: { panel: Panel<'installed'>; w: Words }) {
  return (
    <>
      <HomeCard>
        <HomeCardHead
          icon={ShieldCheck}
          title={w.actions}
          sub={panel.actions.length ? w.actionScope : w.readOnly}
        />
        {panel.actions.map((action) => (
          <Permission key={action.action} action={action} />
        ))}
      </HomeCard>
      <Button
        wrap
        variant="secondary"
        icon={RefreshCw}
        label={w.refresh}
        onPress={() => void panel.refresh()}
      />
      {panel.reviewRemoval ? (
        <Button
          wrap
          variant="secondary"
          icon={Trash}
          label={w.review}
          onPress={() => void panel.reviewRemoval?.()}
        />
      ) : panel.removalBlocked ? (
        <Note warn>{panel.removalBlocked}</Note>
      ) : null}
    </>
  );
}

function Permission({ action }: { action: ConnectorManageAction }) {
  const theme = useTheme();
  const ask = action.choices.find((choice) => choice.selected && choice.permission === 'ask');
  const used = Math.min(3, action.confirmedUses);
  return (
    <View style={{ ...body, borderTopColor: theme.colors.line, borderTopWidth: 1 }}>
      <Text size={15} weight={600} accessibilityRole="header">
        {action.label}
      </Text>
      <Hint>{action.note}</Hint>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={action.label}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
      >
        {action.choices.map(({ permission, label, selected, run }) => (
          <Touchable
            key={permission}
            feedback="wash"
            ringRadius={theme.radii.button}
            accessibilityRole="radio"
            accessibilityLabel={`${action.label} · ${label}`}
            accessibilityState={{ checked: selected, selected, disabled: selected }}
            disabled={selected}
            onPress={() => void run()}
            style={{
              minHeight: 44,
              maxWidth: '100%',
              paddingHorizontal: 12,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              borderRadius: theme.radii.button,
              borderWidth: 1,
              borderColor: selected ? theme.colors.ink : theme.colors.line2,
              backgroundColor: selected ? theme.colors.sf2 : theme.colors.sf,
            }}
          >
            {selected ? <Check size={15} color={theme.colors.ink} /> : null}
            <Text size={13.5} weight={selected ? 600 : 400} style={{ flexShrink: 1 }}>
              {label}
            </Text>
          </Touchable>
        ))}
      </View>
      {ask ? (
        <View
          accessible
          accessibilityRole="progressbar"
          accessibilityLabel={`${action.label} · ${ask.label}`}
          accessibilityValue={{ min: 0, max: 3, now: used }}
          style={{ flexDirection: 'row', gap: 4 }}
        >
          {[1, 2, 3].map((n) => (
            <HomeDot key={n} tone={n <= used ? 'ok' : 'off'} />
          ))}
        </View>
      ) : null}
      {action.hint ? <Hint>{action.hint}</Hint> : null}
    </View>
  );
}

function Removal({ panel, w }: { panel: Panel<'remove'>; w: Words }) {
  const theme = useTheme();
  const accept = usePressOnce();
  const { devices, routines, scenes, helpers } = panel.impact;
  return (
    <>
      <HomeCard>
        <HomeCardHead title={w.devices} sub={devices.length ? null : w.noDevices} />
        {devices.map((d) => (
          <HomeRow key={d.id} name={d.name} note={d.roomName} />
        ))}
      </HomeCard>
      <HomeCard>
        <HomeCardHead title={w.routines} sub={routines.length ? null : w.noRoutines} />
        {routines.map((r) => (
          <HomeRow key={r.id} name={r.name} value={r.on ? w.on : w.off} off={!r.on} />
        ))}
      </HomeCard>
      <HomeCard>
        <HomeCardHead title={w.scenes} sub={scenes.length ? null : w.noScenes} />
        {scenes.map((s) => (
          <HomeRow key={s.id} name={s.name} />
        ))}
      </HomeCard>
      {helpers.length ? (
        <HomeCard>
          <HomeCardHead title={w.helpers} />
          {helpers.map((h) => (
            <HomeRow key={h.id} name={h.name} />
          ))}
        </HomeCard>
      ) : null}
      <Button
        wrap
        variant="secondary"
        label={w.cancel}
        onPress={() => {
          if (accept()) void panel.back();
        }}
      />
      <Touchable
        accessibilityLabel={w.remove}
        ringRadius={theme.radii.button}
        feedback="wash"
        style={{
          minHeight: 44,
          padding: 12,
          alignItems: 'center',
          justifyContent: 'center',
          borderWidth: 1,
          borderColor: theme.colors.line2,
          borderRadius: theme.radii.button,
        }}
        onPress={() => {
          if (accept()) void panel.confirm();
        }}
      >
        <Text weight={600} color={theme.colors.bad}>
          {w.remove}
        </Text>
      </Touchable>
    </>
  );
}
