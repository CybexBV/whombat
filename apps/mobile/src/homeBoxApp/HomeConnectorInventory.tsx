import { type DeviceRow, homeDevicePageView } from '@whombat/client/home-box';
import { useHomeDevice } from '@whombat/client/home-box/react';
import {
  connectorDeviceInfo,
  connectorGroupings,
  connectorLogo,
  connectorPageWords,
  deviceIssue,
} from '@whombat/client/home-box-app';
import { type ConnectorInventory, useConnectorUsage } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useHomeHere } from '../managed/useHomeBox';
import { HomeValueControlRow, useHomeControls } from '../screens/homeBox/controls';
import { DeviceManageCard } from '../screens/homeBox/HomeManageModals';
import { HomeCard, HomeHeading, HomeRow } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import {
  Activity,
  ChevronDown,
  ChevronRight,
  CircleAlert,
  Layers,
  type LucideIcon,
  Wrench,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { useTextRoom } from '../ui/textRoom';
import type { DirectoryControls } from './connectorControls';
import { LogoTile, ON_PAGE } from './connectorLook';
import { Pill } from './HomeChoices';
import { PendingCards } from './HomeConnectorPending';
import { MoreRows } from './HomeConnectorRows';
import { HomeSettingsSearch } from './HomeSettingsSearch';
import type { HomeBoxHere } from './here';
import { Hint } from './parts';

type Props = { inventory: ConnectorInventory; controls: DirectoryControls; here: HomeBoxHere };
const inset = { padding: 16, gap: 12 };
function Fold({
  title,
  icon: Icon,
  children,
  open,
  toggle,
  alert = false,
}: {
  title: string;
  icon: LucideIcon;
  children: ReactNode;
  open?: boolean;
  toggle?: (value: boolean) => void;
  alert?: boolean;
}) {
  const { colors } = useTheme();
  const [local, set] = useState(false);
  const expanded = open ?? local;
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={title}
        accessibilityState={{ expanded }}
        feedback="wash"
        onPress={() => (toggle ?? set)(!expanded)}
      >
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            paddingHorizontal: 16,
            gap: 12,
            minHeight: 54,
          }}
        >
          <Icon size={18} color={alert ? colors.warnText : colors.ink2} />
          <Text size={15.5} weight={600} style={{ flex: 1 }}>
            {title}
          </Text>
          {expanded ? (
            <ChevronDown size={17} color={colors.mut} />
          ) : (
            <ChevronRight size={17} color={colors.mut} />
          )}
        </View>
      </Touchable>
      {expanded ? (
        <View style={{ ...inset, borderTopWidth: 1, borderColor: colors.line }}>{children}</View>
      ) : null}
    </HomeCard>
  );
}
function Fields({ rows }: { rows: [string, string][] }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 10 }}>
      {rows.map(([name, value], i) => (
        <View
          key={name + String(i)}
          // A value that has no room beside its name goes under it.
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
    </View>
  );
}
function Usage({
  here,
  controls: { o, w },
  id,
}: {
  here: HomeBoxHere;
  controls: DirectoryControls;
  id: string;
}) {
  const q = useConnectorUsage(here, id, o.locale);
  return (
    <>
      {q.data.length ? <Fields rows={q.data.map((l) => [l.name, l.type])} /> : null}
      {q.isError ? (
        <Hint>{w.inventory.usageFailed}</Hint>
      ) : q.loading ? (
        <Hint>{w.access.loading}</Hint>
      ) : !q.data.length ? (
        <Hint>{w.inventory.usageEmpty}</Hint>
      ) : null}
    </>
  );
}
function Inspect({
  here,

  inventory: v,
  controls: directory,
  id,
}: Props & { id: string }) {
  const { o, w, openDevice } = directory;
  const { move } = v;
  const a = w.inventory;
  const home = useHomeHere();
  const { ctx, controls, overview } = useHomeControls(home, o);
  const q = useHomeDevice(here.api, id);
  if (q.isError || overview.isError || home.status.isError)
    return (
      <Button
        label={w.refresh}
        onPress={() => {
          void q.refetch();
          void overview.refetch();
          void home.status.refetch();
        }}
      />
    );
  if (!q.data || q.data.device.id !== id || !overview.data || !home.box)
    return <Hint>{w.access.loading}</Hint>;
  const page = q.data,
    d = page.device,
    view = homeDevicePageView(page, o, ctx);
  const info = connectorDeviceInfo(page, o);
  const actions = info.unavailable ? [] : (view.setItHere?.rows ?? []);
  const readings = info.readings.filter((v) => !actions.some((c) => c.id === v.id));
  return (
    <>
      <Hint>{info.subtitle(view.maker)}</Hint>
      <HomeCard>
        {info.summary || info.unavailable || ctx.paused ? (
          <View style={inset}>
            {info.summary ? (
              <Text size={15} weight={500}>
                {info.summary}
              </Text>
            ) : null}
            {info.unavailable ? <Hint>{a.checkPower}</Hint> : ctx.paused ? <Hint>{a.paused}</Hint> : null}
          </View>
        ) : null}
        {actions.map((row, i) => (
          <HomeValueControlRow key={row.id} first={i === 0} row={row} controls={controls} />
        ))}
        {readings.length ? (
          <View style={inset}>
            {info.unavailable ? <Hint>{a.previous}</Hint> : null}
            <Fields rows={readings.slice(0, 3).map((v) => [v.name, v.value])} />
          </View>
        ) : null}
      </HomeCard>
      {here.state.phase === 'open' && here.state.api.minor >= 13 ? (
        <Fold icon={Layers} title={a.usedBy}>
          <Usage here={here} controls={directory} id={id} />
        </Fold>
      ) : null}
      <Fold icon={Activity} title={a.details}>
        <Fields rows={info.facts} />
        {move ? (
          <Button
            variant="secondary"
            label={move.action.label}
            onPress={() => directory.choose(move.action, move.family)}
          />
        ) : null}
        {info.history.length > 1 ? (
          <Fold icon={Activity} title={a.history}>
            <Fields rows={info.history} />
          </Fold>
        ) : null}
        {info.showSource ? <Hint>{view.source.subtitle}</Hint> : null}
        <Hint>{view.source.note}</Hint>
        {readings.length > 3 ? (
          <>
            <HomeHeading title={a.readings} />
            <Fields rows={readings.slice(3).map((v) => [v.name, v.value])} />
          </>
        ) : null}
      </Fold>
      <Fold icon={Wrench} title={a.manageDevice}>
        <DeviceManageCard
          here={here}
          deviceId={id}
          initialName={d.name}
          initialRoom={d.room}
          initialKind={d.kind}
          rooms={overview.data.floors.flatMap((f) => f.rooms.map((r) => ({ id: r.id, name: r.name })))}
          onDeleted={() => {
            v.back();
            v.refresh();
          }}
        />
      </Fold>
      <Button
        variant="secondary"
        label={a.retryDevice}
        onPress={() => void q.refetch()}
        disabled={q.isFetching}
      />
      <Button variant="secondary" label={a.full} onPress={() => openDevice(id)} />
    </>
  );
}
function DeviceRows({
  rows,
  inventory: v,
  controls: { w, o },
}: {
  rows: DeviceRow[];
  inventory: ConnectorInventory;
  controls: DirectoryControls;
}) {
  const room = useTextRoom();
  return (
    <MoreRows items={rows} o={o} initial={16} inset>
      {(d, i) => {
        const issue = deviceIssue(d);
        const problem = issue ? w.inventory[issue] : null;
        const place = d.roomName ?? w.inventory.noRoom;
        // The value is in the mono face, six tenths of its size for each letter.
        const beside =
          !problem ||
          room.beside({
            inset: ON_PAGE + 2 + 64,
            lead: 0,
            end: problem.length * 0.6 * 14 * room.scale,
            words: [
              { text: d.name, size: 14.5 },
              { text: place, size: 13 },
            ],
          });
        return (
          <HomeRow
            key={d.id}
            name={d.name}
            first={i === 0}
            note={beside ? place : `${place} · ${problem}`}
            noteWarn={!beside}
            value={beside ? problem : null}
            warn={!!issue}
            onPress={() => v.inspect(d.id)}
          />
        );
      }}
    </MoreRows>
  );
}
export function HomeConnectorInventory(props: Props) {
  const { inventory: v, controls } = props;
  const { w, show } = controls,
    a = w.inventory;
  const g = v.group,
    { colors } = useTheme();
  if (v.inspected) return <Inspect {...props} id={v.inspected.id} />;

  return (
    <>
      <Button
        label={g ? a.addDevice : connectorPageWords(controls.o.locale).add.title}
        onPress={() => v.startSetup(show, controls.choose)}
      />
      {v.failed ? (
        <>
          <Hint>{a.failedDevices}</Hint>
          <Button label={w.refresh} onPress={v.refresh} />
        </>
      ) : null}
      {g ? (
        <>
          <HomeSettingsSearch query={v.search} setQuery={v.setSearch} label={a.searchDevices} />
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
          >
            {connectorGroupings.map((k) => (
              <Pill key={k} label={a[k]} chosen={v.by === k} onPress={() => v.setBy(k)} />
            ))}
          </ScrollView>
          {v.loading ? (
            <Hint>{w.access.loading}</Hint>
          ) : !v.rows.length && !v.failed ? (
            <Hint>{a.emptyDevices}</Hint>
          ) : null}
          {v.rows.map(([heading, rows]) => (
            <View key={heading} style={{ gap: 8 }}>
              {heading ? <HomeHeading title={heading} /> : null}
              <HomeCard>
                <DeviceRows rows={rows} inventory={v} controls={controls} />
              </HomeCard>
            </View>
          ))}
          {g.families.map((f) => (
            <Button
              variant="secondary"
              key={f.id}
              label={(g.families.length > 1 ? `${f.title} · ` : '') + a.settings}
              onPress={() => show(f)}
            />
          ))}
        </>
      ) : (
        <>
          <PendingCards controls={controls} items={controls.d.pending} />
          {v.attentionCount ? (
            <Fold
              icon={CircleAlert}
              title={`${a.attention} · ${v.connections.length ? String(v.attentionCount) : w.devices(v.issues.length)}`}
              open={v.expanded}
              toggle={v.setExpanded}
              alert
            >
              {v.connections.map(({ c, f }, index) => (
                <HomeRow
                  key={c.id}
                  name={c.name}
                  first={index === 0}
                  note={c.status}
                  warn
                  onPress={() => show(f)}
                />
              ))}
              <DeviceRows rows={v.issues} controls={controls} inventory={v} />
            </Fold>
          ) : null}
          <View style={{ gap: 10 }}>
            {v.groups.map((group) => {
              const f = group.families[0];
              if (!f) return null;
              const look =
                group.devices.filter(deviceIssue).length +
                v.connections.filter((c) => group.families.includes(c.f)).length;
              return (
                <Touchable
                  key={group.key}
                  accessibilityRole="button"
                  accessibilityLabel={group.title}
                  accessibilityHint={[w.devices(group.count), look ? a.attention : null]
                    .filter(Boolean)
                    .join(', ')}
                  onPress={() => v.open(group.key)}
                  feedback="wash"
                  ringRadius={14}
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 12,
                    minHeight: 68,
                    padding: 12,
                    borderRadius: 14,
                    borderWidth: 1,
                    borderColor: colors.line,
                    backgroundColor: colors.sf,
                  }}
                >
                  <LogoTile logo={connectorLogo(f)} size={44} />
                  <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                    <Text weight={600} size={16} lh={1.3}>
                      {group.title}
                    </Text>
                    <Text size={14} lh={1.4} color={look ? colors.warnText : colors.mut}>
                      {look ? `${w.devices(group.count)} · ${a.attention}` : w.devices(group.count)}
                    </Text>
                  </View>
                  <ChevronRight size={17} color={colors.mut} />
                </Touchable>
              );
            })}
          </View>
        </>
      )}
    </>
  );
}
