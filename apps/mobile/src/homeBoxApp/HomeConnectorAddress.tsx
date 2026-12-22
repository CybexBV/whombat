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
} from '@whombat/client/home-box-app';
import { type AddressGuideHook, useAddressGuide } from '@whombat/client/home-box-app/react';
import { ActivityIndicator, View } from 'react-native';
import { HomeRow } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Button } from '../ui/primitives';
import { localInput, Pick, Plain, Quiet, SetupCard, useStepFocus } from './HomeConnectionParts';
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
  rooms: readonly { id: string; name: string }[];
  next: AddressNext;
  o: HomeViewOptions;
  close: () => void;
}
interface Step extends Props {
  g: AddressGuideHook;
  w: ConnectorAddressWords;
}

export function HomeConnectorAddress(props: Props) {
  const { here, target, next, o } = props;
  const w = connectorAddressWords(o.locale);
  const manage = connectorManageWords(o.locale);
  const theme = useTheme();
  const g = useAddressGuide(here.app, target, { where: props.where, onSetup: next.setup });
  const head = useStepFocus(g.step);
  const view = g.found ? addressFoundView(g.found, target, o) : null;
  const problem = addressProblemText(g.problem, target, here.role, o.locale);
  const named = target.device ? w.change : w.add;
  const title = {
    before: w.before.title,
    where: named,
    confirm: view?.title ?? named,
    done: g.moved
      ? fillWords(w.done.moved, { name: g.moved })
      : fillWords(manage.added, { device: g.added[0]?.name ?? target.title }),
    stopped: target.device || g.problem?.is === 'lost' ? named : manage.stopped,
  }[g.step];
  const step = { ...props, g, w };
  return (
    <View ref={head} accessibilityLabel={title}>
      <SetupCard title={title} testID={`address-${g.step}`}>
        {problem ? <Problem {...step} text={problem} /> : null}
        {g.busy ? (
          <View testID="address-busy" style={{ flexDirection: 'row', gap: 12 }}>
            <ActivityIndicator color={theme.colors.brand} />
            <View style={{ flex: 1, gap: 4 }} accessibilityLiveRegion="polite">
              <Plain bold>
                {g.busy === 'look'
                  ? fillWords(w.busy.look, { address: g.where.address.trim() })
                  : target.device
                    ? w.busy.move
                    : w.busy.add}
              </Plain>
              {g.busy === 'look' ? <Quiet>{w.busy.patience}</Quiet> : null}
            </View>
          </View>
        ) : null}
        {g.step === 'before' ? (
          <>
            <Plain>{addressBeforeText(target.family, w)}</Plain>
            <Button label={w.before.next} onPress={g.guide.next} />
          </>
        ) : null}
        {g.step === 'where' && g.busy !== 'look' ? <Where {...step} /> : null}
        {g.step === 'confirm' && view ? <Confirm {...step} view={view} /> : null}
        {g.step === 'done' ? <Done {...step} /> : null}
        {g.step === 'stopped' && !g.busy ? <Stopped {...step} /> : null}
      </SetupCard>
    </View>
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
  return (
    <>
      <FormField
        {...localInput}
        label={w.where.address}
        error={wrong === 'badAddress' ? w.where.badAddress : null}
        keyboardType="numbers-and-punctuation"
        value={where.address}
        onChangeText={(address) => g.guide.setWhere({ ...where, address })}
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
      <Button label={w.where.look} disabled={!where.address.trim()} onPress={g.guide.look} />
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
        <View key={name} style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12 }}>
          <Text size={14} color={colors.mut} style={{ flex: 1 }}>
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

function Done({ target, g, w, o, next, close }: Step) {
  const manage = connectorManageWords(o.locale);
  return (
    <>
      {g.moved ? null : (
        <>
          <Plain>{target.readOnly ? manage.readOnly : w.done.asks}</Plain>
          <View style={{ marginHorizontal: -16 }}>
            {g.added.map((device, i) => (
              <HomeRow
                key={device.id}
                first={i === 0}
                name={device.name}
                value={manage.open}
                label={`${manage.open} · ${device.name}`}
                onPress={() => next.openDevice(device.id)}
              />
            ))}
          </View>
          {target.readOnly ? null : (
            <Button
              wrap
              variant="secondary"
              label={manage.actions}
              onPress={() => next.actions(target.family)}
            />
          )}
        </>
      )}
      <Button label={manage.done} onPress={close} />
    </>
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
