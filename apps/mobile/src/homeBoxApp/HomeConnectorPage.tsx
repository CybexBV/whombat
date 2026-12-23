/**
 * A connector's page: one card with what to do now, then what the person gets. What is half set up or connected comes
 * first, then what Home found. Every way to start is in that card, and a way that isn't the next step waits in a fold.
 * The state and all words come from `connectorPage`; pressing something hands its action to the screen around it.
 */
import {
  type ConnectorDirectoryAction as Action,
  type ConnectorDirectoryConnection as Connection,
  type ConnectorPage,
  connectorFromWhombat,
  connectorPageWords,
  connectorStartAt,
  type ConnectorDirectoryFamily as Family,
  type ConnectorDirectoryFound as Found,
  type ConnectorRow as Row,
} from '@whombat/client/home-box-app';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { TextInput } from 'react-native';
import { View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeCard, HomeRow } from '../screens/homeBox/parts';
import { useHomeDeviceNames, useHomeRulesHere } from '../screens/homeBox/rulesHere';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Info, MapPin, Radar } from '../ui/icons';
import { Button } from '../ui/primitives';
import { AddressInput, useAddressInput } from './AddressInput';
import type { AddTogether } from './addTogether';
import { homeVersionOf } from './appSensorsHere';
import type { DirectoryControls } from './connectorControls';
import { ConnectorGets, ConnectorRow, InfoNote, QuietButton, QuietFold } from './connectorLook';
import { StepCard, useStageField } from './connectorStage';
import { addableDiscovery } from './foundDevice';
import { ConnectorAfter, useConnectorDoors } from './HomeConnectorDone';
import { MoreRows } from './HomeConnectorRows';
import { TogetherCard } from './HomeConnectorTogether';
import { HomeFromWhombat } from './HomeFromWhombat';
import type { HomeBoxHere } from './here';

interface Props {
  here: HomeBoxHere;
  controls: DirectoryControls;
  family: Family;
  page: ConnectorPage;
  together: AddTogether;
}

export function HomeConnectorPage(props: Props) {
  const { here, controls, family, page, together } = props;
  const push = family.actions.find((a) => a.kind === 'push');
  const doors = useConnectorDoors(here, page.name, {
    devices: push ? () => controls.choose(push, family) : null,
  });
  const batch = together.batch?.family === family.id ? together.batch : null;
  const after = page.next === 'connected' && page.after.some((one) => doors(one.door));
  return (
    <>
      {batch ? <TogetherCard batch={batch} together={together} controls={controls} look={false} /> : null}
      <Next {...props} />
      {after ? (
        <HomeCard>
          <View style={{ padding: 18 }}>
            <ConnectorAfter after={page.after} doors={doors} />
          </View>
        </HomeCard>
      ) : null}
      <ConnectorGets page={page} />
    </>
  );
}

/** The card with the next step. */
function Next({ here, controls, family, page, together }: Props) {
  const { t } = useMobileT();
  const { d, o, choose } = controls;
  const w = connectorPageWords(o.locale);
  const { next, start } = page;
  const settled = next === 'half' || next === 'connected';
  const looked = next === 'missing';
  const title = looked ? w.title.missing : page.title;
  const step = settled ? 'repair' : 'find';
  // The connected ones already lead to what is set up; the same button again would say nothing new.
  const led = new Set(page.connected.map((row) => row.action?.kind));
  const rest = family.actions.filter(
    (a) => a.kind !== start.action?.kind && a.kind !== 'found' && !led.has(a.kind) && controls.available(a),
  );
  const owner = here.role === 'owner';
  const bring = owner && !settled && connectorFromWhombat(family.id, homeVersionOf(here));
  const bulk = page.found.filter(
    (row) => row.action?.kind === 'discovery' && addableDiscovery(row.source.item),
  );
  const all = bulk.length > 1 && !together.batch?.busy ? bulk : [];
  return (
    <StepCard title={title} step={step} steps={!settled} testID={`connector-next-${next}`}>
      {d.legacy ? (
        <Text size={14} lh={1.45}>
          {controls.w.older}
        </Text>
      ) : null}
      {looked ? (
        <InfoNote icon={Radar} title={page.title} live>
          {page.text ?? ''}
        </InfoNote>
      ) : page.text ? (
        <Text size={14.5} lh={1.5}>
          {page.text}
        </Text>
      ) : null}
      {page.before && next !== 'blocked' ? <InfoNote icon={Info}>{page.before}</InfoNote> : null}
      <Rows rows={page.pending} controls={controls} family={family} page={page} primary />
      <Part title={next === 'half' && page.connected.length ? w.title.connected : null}>
        <MoreRows items={page.connected} o={o} initial={4}>
          {(row) => <Connected key={row.key} row={row} controls={controls} family={family} page={page} />}
        </MoreRows>
      </Part>
      <Part title={settled && page.found.length ? w.title.found : null}>
        {all.length ? (
          <Button
            wrap
            label={t('homeConnect.pressTogether', { count: String(all.length) })}
            onPress={() =>
              void together.start(
                { family: family.id, name: page.name, logo: page.logo },
                all.map((row) => row.source.item),
              )
            }
          />
        ) : null}
        <Rows
          rows={page.found}
          controls={controls}
          family={family}
          page={page}
          primary={!settled && !all.length}
        />
      </Part>
      {next === 'maybe' ? <Rows rows={page.maybe} controls={controls} family={family} page={page} /> : null}
      <Start controls={controls} family={family} page={page} />
      {bring ? <HomeFromWhombat here={here} line={t('homeConnect.bring')} /> : null}
      {rest.length ? (
        <QuietFold title={w.add.tools}>
          {rest.map((action) => (
            <Button
              key={action.kind}
              wrap
              variant="secondary"
              label={action.label}
              onPress={() => choose(action, family)}
            />
          ))}
        </QuietFold>
      ) : null}
    </StepCard>
  );
}

function Part({ title, children }: { title: string | null; children: ReactNode }) {
  return (
    <>
      {title ? (
        <Text size={15} weight={600} accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      {children}
    </>
  );
}

type AnyRow = Row<Found> | ConnectorPage['pending'][number];

function Rows({
  rows,
  controls,
  family,
  page,
  primary = false,
}: {
  rows: readonly AnyRow[];
  controls: DirectoryControls;
  family: Family;
  page: ConnectorPage;
  /** The first one is what to press now. */
  primary?: boolean;
}) {
  return (
    <MoreRows items={rows} o={controls.o}>
      {(row, i) => (
        <ConnectorRow
          key={row.key}
          logo={page.logo}
          name={row.name}
          detail={row.detail}
          note={row.note}
          tone={row.action ? 'plain' : 'warn'}
          button={
            <RowButton
              label={row.button}
              name={row.name}
              detail={row.detail}
              action={row.action}
              controls={controls}
              family={family}
              primary={primary && i === 0}
            />
          }
        />
      )}
    </MoreRows>
  );
}

function RowButton({
  label,
  name,
  detail,
  action,
  controls,
  family,
  primary,
}: {
  label: string;
  name: string;
  detail: string | null;
  action: Action | null;
  controls: DirectoryControls;
  family: Family;
  primary: boolean;
}) {
  if (!action || !controls.available(action)) return null;
  return (
    <Button
      label={label}
      variant={primary ? 'primary' : 'secondary'}
      accessibilityLabel={[label, name, detail].filter(Boolean).join(', ')}
      onPress={() => controls.choose(action, family, true)}
      style={{ paddingHorizontal: 16 }}
    />
  );
}

function Connected({
  row,
  controls,
  family,
  page,
}: {
  row: Row<Connection>;
  controls: DirectoryControls;
  family: Family;
  page: ConnectorPage;
}) {
  const { t } = useMobileT();
  const theme = useTheme();
  const { w, o, openDevice, devices } = controls;
  const c = row.source;
  const scope = useHomeRulesHere();
  const { names } = useHomeDeviceNames(c.deviceIds.length ? scope : null);
  const known = c.deviceIds.flatMap((id) => {
    const name = names.get(id);
    return name ? [{ id, name }] : [];
  });
  return (
    <ConnectorRow
      logo={page.logo}
      name={row.name}
      detail={[row.detail, w.devices(c.devices)].filter(Boolean).join(' · ')}
      note={row.note}
      tone={c.attention ? 'warn' : 'ok'}
      button={
        <RowButton
          label={row.button}
          name={row.name}
          detail={c.address}
          action={row.action}
          controls={controls}
          family={family}
          primary={c.attention}
        />
      }
    >
      {c.devices ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <MoreRows items={known} o={o} initial={4} inset>
            {(device, i) => (
              <HomeRow
                key={device.id}
                first={i === 0}
                name={device.name}
                onPress={() => openDevice(device.id)}
              />
            )}
          </MoreRows>
          {known.length < c.devices ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 6 }}>
              <QuietButton label={w.deviceList} hint={t('homeSettings.noDevices')} onPress={devices} />
            </View>
          ) : null}
        </View>
      ) : null}
    </ConnectorRow>
  );
}

/** The connector's own way to start: in sight when it is the next step, else behind a quiet line. */
function Start({
  controls,
  family,
  page,
}: {
  controls: DirectoryControls;
  family: Family;
  page: ConnectorPage;
}) {
  const { t } = useMobileT();
  const { d, o, choose } = controls;
  const w = connectorPageWords(o.locale);
  const { next, start } = page;
  const { how, action } = start;
  const first = next === 'missing' || next === 'start';
  const settled = next === 'half' || next === 'connected';
  const usable = action && controls.available(action) ? action : null;
  const [open, setOpen] = useState(false);
  const shown = first || open;
  // One form for all of them, which each connected row already opens.
  const again =
    !!usable &&
    ['knx', 'manage', 'push', 'sources'].includes(usable.kind) &&
    page.connected.some((row) => row.action?.kind === usable.kind);
  const look = start.look ? (
    <View>
      <QuietButton
        icon={Radar}
        label={d.scanning ? w.button.looking : w.button.lookAgain}
        busy={d.scanning}
        disabled={d.scanning}
        onPress={() => void d.scan(family.id)}
      />
      {d.scanFailed || d.discoveryFailed ? <Warning>{controls.w.discoveryFailed}</Warning> : null}
    </View>
  ) : null;
  if (how === 'address' && usable)
    return (
      <>
        {shown ? (
          <AddressStart
            controls={controls}
            family={family}
            page={page}
            primary={first}
            focus={open && !first}
          />
        ) : (
          <>
            <QuietButton
              icon={MapPin}
              label={settled ? w.button.another : w.button.notListed}
              expanded={false}
              onPress={() => setOpen(true)}
            />
            <ToAddress open={() => setOpen(true)} />
          </>
        )}
        {settled ? null : look}
      </>
    );
  const label =
    how === 'button' && next === 'missing'
      ? t('homeConnect.fillIn')
      : !settled && !first && (how === 'button' || how === 'project')
        ? w.button.notListed
        : (usable?.label ?? '');
  return (
    <>
      {usable && !again ? (
        first || how === 'link' ? (
          <Button wrap label={label} onPress={() => choose(usable, family, true)} />
        ) : (
          <QuietButton
            {...(settled ? {} : { icon: MapPin })}
            label={label}
            onPress={() => choose(usable, family, true)}
          />
        )
      ) : null}
      {settled ? null : look}
    </>
  );
}

function Warning({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={14} lh={1.45} color={theme.colors.warnText} accessibilityLiveRegion="polite">
      {children}
    </Text>
  );
}

/** While the field is folded away, an answer's “Fill in the address” opens it. */
function ToAddress({ open }: { open: () => void }) {
  useStageField(open);
  return null;
}

function AddressStart({
  controls,
  family,
  page,
  primary,
  focus,
}: {
  controls: DirectoryControls;
  family: Family;
  page: ConnectorPage;
  primary: boolean;
  /** The person asked for the field, so the cursor is in it. */
  focus: boolean;
}) {
  const { o, choose } = controls;
  const w = connectorPageWords(o.locale);
  const field = useAddressInput();
  const input = useRef<TextInput>(null);
  useEffect(() => {
    if (focus) input.current?.focus();
  }, [focus]);
  useStageField(() => input.current?.focus());
  const go = () => {
    const address = field.read();
    const action = address && connectorStartAt(page.start, address);
    if (action) choose(action, family, true);
  };
  return (
    <AddressInput
      field={field}
      label={page.addressLabel}
      hint={page.story?.where ?? null}
      inputRef={input}
      onGo={go}
    >
      <Button
        label={w.button.connect}
        variant={primary ? 'primary' : 'secondary'}
        onPress={go}
        style={{ paddingHorizontal: 18, minHeight: 46 }}
      />
    </AddressInput>
  );
}
