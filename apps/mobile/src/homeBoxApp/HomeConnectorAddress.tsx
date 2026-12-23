/**
 * Adding a device by its address on the phone, and moving one to a new address (Home API 2.61): what to do first, the
 * address, whether what answers is theirs, and the save. The steps are `useAddressGuide`'s; this draws the one it is at.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type AddressSetup,
  type AddressTarget,
  type AddressWhere,
  addressBeforeText,
  addressFoundView,
  addressProblemDevice,
  addressProblemText,
  addressTries,
  type ConnectorAddressWords,
  connectorAddressWords,
  connectorManageWords,
  fillWords,
  STORY_STEP_OF,
} from '@whombat/client/home-box-app';
import { type AddressGuideHook, useAddressGuide } from '@whombat/client/home-box-app/react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import type { TextInput } from 'react-native';
import { View } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Info } from '../ui/icons';
import { Button } from '../ui/primitives';
import { AddressInput, useAddressInput } from './AddressInput';
import { InfoNote } from './connectorLook';
import { StepCard, useStageAddress, useStageBack, useStageField, useStagePage } from './connectorStage';
import { localInput, Pick, Plain, Quiet, Working } from './HomeConnectionParts';
import { CameIn, ConnectorDone, useConnectorDoors } from './HomeConnectorDone';
import type { HomeBoxHere } from './here';
import { foldIcon } from './parts';
import { Note } from './setupNote';

export interface AddressNext {
  openDevice(device: string): void;
  /** What Home may send the connector's devices. */
  actions(connector: string): void;
  /** Where the owner turns Link on. */
  settings(): void;
  /** That device's own "Change address", filled in; null when the box can't move it. */
  move(device: { id: string; name: string }): ((typed: AddressWhere) => void) | null;
  /** The connector asks more, such as a key. */
  setup(setup: AddressSetup, name: string, where: AddressWhere): void;
}
interface Props {
  here: HomeBoxHere;
  target: AddressTarget;
  where?: AddressWhere | undefined;
  /** The person already said which one: Home looks there at once. */
  go?: boolean;
  rooms: readonly { id: string; name: string }[];
  next: AddressNext;
  o: HomeViewOptions;
  /** Saved, or gone on in the connector's own steps. */
  onDone?: () => void;
  close: () => void;
}
interface Step extends Props {
  g: AddressGuideHook;
  w: ConnectorAddressWords;
}

export function HomeConnectorAddress(props: Props) {
  const { here, target, go = false, next, o } = props;
  const w = connectorAddressWords(o.locale);
  const manage = connectorManageWords(o.locale);
  const g = useAddressGuide(here.app, target, { where: props.where, onSetup: next.setup });
  const view = g.found ? addressFoundView(g.found, target, o) : null;
  const problem = addressProblemText(g.problem, target, here.role, o.locale);
  const named = target.device ? w.change : w.add;
  useStageAddress(g.where.address);
  useStageBack(() => {
    if (g.step !== 'confirm' || g.busy) return false;
    g.guide.reject();
    return true;
  });
  const asked = useRef(false);
  // Before the first frame, so the form doesn't flash by.
  useLayoutEffect(() => {
    if (!go || asked.current || g.step !== 'where' || g.busy || !g.where.address.trim()) return;
    asked.current = true;
    g.guide.look();
  }, [go, g.step, g.busy, g.where.address, g.guide]);
  const done = g.step === 'done';
  const { onDone } = props;
  const saved = useRef(onDone);
  saved.current = onDone;
  useEffect(() => {
    if (done) saved.current?.();
  }, [done]);
  const step = { ...props, g, w };
  if (g.step === 'done') return <Done {...step} />;
  const title = {
    before: w.before.title,
    where: named,
    confirm: view?.title ?? named,
    stopped: target.device || g.problem?.is === 'lost' ? named : manage.stopped,
  }[g.step];
  return (
    <StepCard
      enter
      title={title}
      step={STORY_STEP_OF.address[g.step]}
      // One without a check of its own is still being found: its key or its name comes after the yes.
      lit={g.step === 'confirm' ? ['check', 'find'] : undefined}
      steps={!target.device}
      testID={`address-${g.step}`}
    >
      {problem ? <Problem {...step} text={problem} /> : null}
      {g.busy ? (
        <Working hint={g.busy === 'look' ? w.busy.patience : null}>
          {g.busy === 'look'
            ? fillWords(w.busy.look, { address: g.where.address.trim() })
            : target.device
              ? w.busy.move
              : w.busy.add}
        </Working>
      ) : null}
      {g.step === 'before' ? (
        <>
          <Plain>{addressBeforeText(target.family, w)}</Plain>
          <Button label={w.before.next} onPress={g.guide.next} />
        </>
      ) : null}
      {g.step === 'where' && g.busy !== 'look' ? <Where {...step} /> : null}
      {g.step === 'confirm' && view ? <Confirm {...step} view={view} /> : null}
      {g.step === 'stopped' && !g.busy ? <Stopped {...step} /> : null}
    </StepCard>
  );
}

/** What went wrong, with the way on that the device it names has. */
function Problem({ g, w, next, text }: Step & { text: string }) {
  const device = addressProblemDevice(g.problem);
  const move = device?.moves ? next.move(device) : null;
  return (
    <>
      <Note warn live testID="address-problem">
        {text}
      </Note>
      {move ? <Button wrap label={w.change} onPress={() => move(g.where)} /> : null}
      {device && !device.moves ? (
        <Button wrap variant="secondary" label={device.name} onPress={() => next.openDevice(device.id)} />
      ) : null}
    </>
  );
}

function Where({ target, g, w }: Step) {
  const { where, problem } = g;
  const { by, gateway } = target;
  const wrong = problem?.is === 'field' ? problem.why : null;
  const tries = by.unit ? addressTries(by.unit.tries, w) : '';
  const ports = addressTries(by.port.tries, w);
  const unit = by.unit ? (
    <FormField
      {...localInput}
      label={w.where.unit}
      hint={fillWords(w.where.tries, { values: tries })}
      error={wrong === 'badUnit' ? w.where.badUnit : null}
      keyboardType="number-pad"
      placeholder={tries}
      value={where.unit}
      onChangeText={(unit) => g.guide.setWhere({ ...where, unit })}
    />
  ) : null;
  const more = !by.port.fixed || (!!unit && !gateway);
  const page = useStagePage();
  const typed = useAddressInput(where.address);
  const input = useRef<TextInput>(null);
  useStageField(() => input.current?.focus());
  const look = () => {
    const address = typed.read();
    if (!address) return;
    g.guide.setWhere({ ...where, address });
    g.guide.look();
  };
  return (
    <>
      {/* Opened straight from what Home found, so what to do at the device first is said here. */}
      {!target.device && page?.before ? <InfoNote icon={Info}>{page.before}</InfoNote> : null}
      <AddressInput
        field={{
          ...typed,
          setText: (address) => {
            typed.setText(address);
            g.guide.setWhere({ ...where, address });
          },
        }}
        label={w.where.address}
        hint={target.device ? null : (page?.story?.where ?? null)}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        inputRef={input}
        onGo={look}
      />
      {gateway ? unit : null}
      {more ? (
        <Button
          variant="secondary"
          icon={foldIcon(g.more)}
          label={w.where.more}
          accessibilityState={{ expanded: g.more }}
          onPress={() => g.guide.setMore(!g.more)}
        />
      ) : null}
      {more && g.more ? (
        <>
          {by.port.fixed ? null : (
            <FormField
              {...localInput}
              label={w.where.port}
              hint={fillWords(w.where.tries, { values: ports })}
              error={wrong === 'badPort' ? w.where.badPort : null}
              keyboardType="number-pad"
              placeholder={ports}
              value={where.port}
              onChangeText={(port) => g.guide.setWhere({ ...where, port })}
            />
          )}
          {gateway ? null : unit}
        </>
      ) : null}
      <Button label={w.where.look} disabled={!typed.text.trim()} onPress={look} />
    </>
  );
}

function Confirm({ target, rooms, g, w, o, view }: Step & { view: ReturnType<typeof addressFoundView> }) {
  const manage = connectorManageWords(o.locale);
  const busy = !!g.busy;
  return (
    <>
      {view.warning ? (
        <Note warn testID="address-unsure">
          {view.warning}
        </Note>
      ) : null}
      <Facts rows={view.facts} />
      {view.readings.length ? (
        <View testID="address-readings" style={{ gap: 6 }}>
          <Plain bold>{w.found.readings}</Plain>
          <Facts rows={view.readings} />
        </View>
      ) : null}
      {view.noReadings ? <Quiet warn>{view.noReadings}</Quiet> : null}
      <Quiet>{view.place}</Quiet>
      {target.device ? (
        <>
          <Plain>{`${target.device.name} · ${view.stays}`}</Plain>
          {view.same ? <Plain bold>{view.same}</Plain> : null}
        </>
      ) : (
        <>
          <FormField
            {...localInput}
            label={manage.name}
            maxLength={80}
            editable={!busy}
            value={g.name}
            onChangeText={g.guide.setName}
          />
          <Pick
            label={manage.room}
            value={g.room ?? ''}
            options={[
              { value: '', label: manage.noRoom },
              ...rooms.map((r) => ({ value: r.id, label: r.name })),
            ]}
            onChange={(room) => g.guide.setRoom(room || null)}
          />
        </>
      )}
      <Button wrap label={view.yes} disabled={busy} onPress={g.guide.save} />
      <Button wrap variant="secondary" label={w.found.no} disabled={busy} onPress={g.guide.reject} />
    </>
  );
}

function Facts({ rows }: { rows: [string, string][] }) {
  const { colors } = useTheme();
  return (
    <>
      {rows.map(([name, value]) => (
        <View
          key={name}
          style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'baseline', columnGap: 12 }}
        >
          <Text size={14} lh={1.45} color={colors.mut} style={{ flexGrow: 1 }}>
            {name}
          </Text>
          <Text size={14.5} weight={500} style={{ flexShrink: 1, textAlign: 'right' }}>
            {value}
          </Text>
        </View>
      ))}
    </>
  );
}

function Done({ here, target, g, w, o, next, close }: Step) {
  const manage = connectorManageWords(o.locale);
  const page = useStagePage();
  const name = g.added[0]?.name ?? target.title;
  const doors = useConnectorDoors(here, page?.name ?? target.title);
  return (
    <ConnectorDone
      testID="address-done"
      page={page}
      title={fillWords(g.moved ? w.done.moved : manage.added, g.moved ? { name: g.moved } : { device: name })}
      line={g.moved ? null : target.readOnly ? manage.readOnly : w.done.asks}
      doors={g.moved ? null : doors}
      close={close}
    >
      {g.moved ? null : (
        <CameIn devices={g.added} open={next.openDevice}>
          {target.readOnly ? null : (
            <Button
              wrap
              variant="secondary"
              label={manage.actions}
              onPress={() => next.actions(target.family)}
            />
          )}
        </CameIn>
      )}
    </ConnectorDone>
  );
}

function Stopped({ here, g, w, o, next, close }: Step) {
  const manage = connectorManageWords(o.locale);
  const why = g.problem?.is === 'refused' ? g.problem.problem : null;
  return (
    <>
      {why === 'expired' ? <Button wrap label={w.lookAgain} onPress={g.guide.look} /> : null}
      {why === 'link_off' && here.role === 'owner' ? (
        <Button wrap label={manage.settings} onPress={next.settings} />
      ) : null}
      <Button variant="secondary" label={manage.close} onPress={close} />
    </>
  );
}
