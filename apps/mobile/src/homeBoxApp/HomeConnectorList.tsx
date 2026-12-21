/** The same facts and actions on the picker and a family's page. Search never supplies a choice. */
import { type HomeViewOptions, homeBoxWords, homeSince } from '@whombat/client/home-box';
import {
  type ConnectorDirectoryAction as Action,
  type ConnectorDirectoryConnection as Connection,
  type ConnectorDirectoryFamily as Family,
  type ConnectorDirectoryFound as Found,
  fillWords,
  homeDiscoveryWords,
  type ConnectorDirectorySetup as Pending,
  type TeachingAction,
  type ConnectorDirectoryWords as Words,
} from '@whombat/client/home-box-app';
import type { ConnectorDirectory } from '@whombat/client/home-box-app/react';
import { type ReactNode, type Ref, useRef, useState } from 'react';
import { AccessibilityInfo, ScrollView, View } from 'react-native';
import { useMobileT } from '../i18n';
import { HomeBrandMark } from '../screens/homeBox/HomeBrandMark';
import { HomeCard, HomeDot, HomeHeading, HomeRow } from '../screens/homeBox/parts';
import { useHomeDeviceNames, useHomeRulesHere } from '../screens/homeBox/rulesHere';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { ChevronRight, RefreshCw } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { Pill } from './HomeChoices';
import { HomeAsk } from './HomeQuestion';
import { HomeSettingsSearch } from './HomeSettingsSearch';
import { Hint } from './parts';

export interface DirectoryControls {
  d: ConnectorDirectory;
  w: Words;
  o: HomeViewOptions;
  available(action: Action): boolean;
  choose(action: Action, family?: Family): void;
  show(family: Family): void;
  openDevice(device: string): void;
  devices(): void;
}

const spacing = { gap: 10 };
const inset = { padding: 16, gap: 10 };

function Mark({ family }: { family: Family }) {
  const { maker, brand } = family;
  return (
    <HomeBrandMark
      brand={brand}
      maker={maker === 'mqtt' || maker === 'esphome' ? null : maker}
      tile
      size={20}
    />
  );
}

function RowTitle({
  title,
  spoken,
  detail,
  mark,
  note,
  warn = false,
  open,
}: {
  title: string;
  spoken?: string;
  detail?: string | null;
  mark?: ReactNode;
  note?: string | null;
  warn?: boolean;
  open?: (() => void) | undefined;
}) {
  const { colors } = useTheme();
  const content = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
      {mark}
      <View style={{ flex: 1, minWidth: 0, gap: 3 }}>
        <Text size={15.5} weight={600} lh={1.3}>
          {title}
        </Text>
        {detail ? (
          <Text size={13.5} color={colors.mut} lh={1.4}>
            {detail}
          </Text>
        ) : null}
        {note ? (
          <Text size={13.5} lh={1.4} color={warn ? colors.warnText : colors.ink2}>
            {note}
          </Text>
        ) : null}
      </View>
      {open ? <ChevronRight size={17} color={colors.mut} /> : null}
    </View>
  );
  return open ? (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? title}
      accessibilityHint={[detail, note].filter(Boolean).join(' · ')}
      onPress={open}
      feedback="wash"
    >
      {content}
    </Touchable>
  ) : (
    content
  );
}

/** Bound initial rendering in large homes without hiding rows behind a fixed cut-off. */
export function Rows<T>({
  items,
  children,
  o,
  initial = 8,
}: {
  initial?: number;
  items: readonly T[];
  children: (item: T, index: number) => ReactNode;
  o: HomeViewOptions;
}) {
  const [limit, setLimit] = useState(initial);
  return (
    <>
      {items.slice(0, limit).map(children)}
      {items.length > limit ? (
        <Button
          wrap
          variant="secondary"
          label={homeBoxWords(o.locale).devices.loadMore}
          onPress={() => setLimit((n) => n + 16)}
        />
      ) : null}
    </>
  );
}

function Scan({ controls, target }: { controls: DirectoryControls; target: Ref<View> }) {
  const { d, w, o } = controls;
  const { colors } = useTheme();
  if (!d.canScan) return null;
  const label = d.scanning ? w.scanning : w.scan;
  return (
    <View style={{ gap: 8 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
        {d.lastScanAt ? (
          <Text size={13.5} lh={1.4} color={colors.mut} style={{ flexGrow: 1, flexShrink: 1 }}>
            {fillWords(homeDiscoveryWords(o.locale).lastScan, { when: homeSince(d.lastScanAt, o) })}
          </Text>
        ) : null}
        <Touchable
          ref={target}
          feedback="wash"
          ringRadius={12}
          accessibilityRole="button"
          accessibilityLabel={label}
          accessibilityState={{ busy: d.scanning, disabled: d.scanning }}
          disabled={d.scanning}
          onPress={() => void d.scan()}
          style={{
            minHeight: 44,
            maxWidth: '100%',
            paddingHorizontal: 12,
            paddingVertical: 8,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: colors.line2,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
          }}
        >
          <RefreshCw size={17} color={d.scanning ? colors.mut : colors.ink} />
          <Text size={15} weight={500} color={d.scanning ? colors.mut : colors.ink} style={{ flexShrink: 1 }}>
            {label}
          </Text>
        </Touchable>
      </View>
      {d.scanFailed || d.discoveryFailed ? (
        <Text accessibilityLiveRegion="polite" size={14} color={colors.warnText}>
          {w.discoveryFailed}
        </Text>
      ) : null}
    </View>
  );
}

function Next({
  controls,
  action,
  family,
  description,
  primary = false,
}: {
  controls: DirectoryControls;
  action: Action | null;
  family?: Family | undefined;
  description?: string;
  primary?: boolean;
}) {
  if (!action || !controls.available(action)) return null;
  return (
    <Button
      label={action.label}
      wrap
      variant={primary ? 'primary' : 'secondary'}
      accessibilityLabel={description ? `${action.label}, ${description}` : action.label}
      onPress={() => controls.choose(action, family)}
    />
  );
}

export function PendingRows({ controls, items }: { controls: DirectoryControls; items: Pending[] }) {
  const { d, w, o } = controls;
  if (!items.length) return null;
  return (
    <View style={spacing}>
      <HomeHeading title={w.pending} />
      <Rows items={items} o={o}>
        {(p) => {
          const family = d.families.find((f) => f.id === p.family);
          return (
            <HomeCard key={p.setup}>
              <View style={inset}>
                <RowTitle title={p.name} detail={p.address} mark={family ? <Mark family={family} /> : null} />
                <Next
                  controls={controls}
                  action={p.action}
                  family={family}
                  description={`${p.name}, ${p.address}`}
                  primary
                />
              </View>
            </HomeCard>
          );
        }}
      </Rows>
    </View>
  );
}

function DeviceLinks({
  controls,
  c,
  names,
}: {
  controls: DirectoryControls;
  c: Connection;
  names: ReadonlyMap<string, string>;
}) {
  const { t } = useMobileT();
  const { w, o, openDevice, devices } = controls;
  const rows = c.deviceIds.flatMap((id) => {
    const name = names.get(id);
    return name ? [{ id, name }] : [];
  });
  return (
    <>
      <Rows items={rows} o={o}>
        {(row) => <HomeRow key={row.id} name={row.name} onPress={() => openDevice(row.id)} />}
      </Rows>
      {rows.length < c.devices ? (
        <View style={inset}>
          <Hint>{t('homeSettings.noDevices')}</Hint>
          <Button wrap variant="secondary" label={w.deviceList} onPress={devices} />
        </View>
      ) : null}
    </>
  );
}

function Connections({
  controls,
  items,
  detail = false,
}: {
  controls: DirectoryControls;
  items: Connection[];
  detail?: boolean;
}) {
  const { d, w, o } = controls;
  const { colors } = useTheme();
  const scope = useHomeRulesHere();
  const { names } = useHomeDeviceNames(detail && items.some((c) => c.deviceIds.length) ? scope : null);
  if (!items.length) return null;
  return (
    <View style={spacing}>
      <HomeHeading title={w.connected} />
      <Rows items={items} o={o}>
        {(c) => {
          const family = d.families.find((f) => f.id === c.family);
          const info = [!detail && family?.title !== c.name ? family?.title : null, c.address]
            .filter(Boolean)
            .join(' · ');
          return (
            <HomeCard key={c.id}>
              <View style={inset}>
                <RowTitle
                  title={c.name}
                  spoken={[c.name, c.address, c.status, w.devices(c.devices)].filter(Boolean).join(', ')}
                  detail={info}
                  open={!detail && family ? () => controls.show(family) : undefined}
                  mark={family ? <Mark family={family} /> : null}
                />
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                  <HomeDot tone={c.attention ? 'warn' : 'ok'} />
                  <Text
                    size={14}
                    lh={1.4}
                    weight={500}
                    style={{ flex: 1 }}
                    color={c.attention ? colors.warnText : colors.okText}
                  >
                    {c.status}
                  </Text>
                  <Text size={13.5} color={colors.mut}>
                    {w.devices(c.devices)}
                  </Text>
                </View>
                {detail || c.attention ? (
                  <Next
                    controls={controls}
                    family={family}
                    action={c.action}
                    description={[c.name, c.address].filter(Boolean).join(', ')}
                  />
                ) : null}
              </View>
              {detail ? <DeviceLinks controls={controls} c={c} names={names} /> : null}
            </HomeCard>
          );
        }}
      </Rows>
    </View>
  );
}

function FoundRows({
  controls,
  items,
  detail = false,
  restore,
}: {
  controls: DirectoryControls;
  items: Found[];
  detail?: boolean;
  restore?: (y: number) => boolean;
}) {
  const { d, w, o } = controls;
  const target = useRef<View>(null);
  if (!items.length && !d.canScan) return null;
  return (
    <View
      testID="home-connector-found"
      style={spacing}
      onLayout={(e) => {
        if (!restore?.(e.nativeEvent.layout.y)) return;
        void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
          if (on && target.current) AccessibilityInfo.sendAccessibilityEvent(target.current, 'focus');
        });
      }}
    >
      {items.length ? (
        <View ref={target} accessible accessibilityRole="header" accessibilityLabel={w.found}>
          <HomeHeading title={w.found} />
        </View>
      ) : null}
      <Scan controls={controls} target={items.length ? null : target} />
      <Rows items={items} o={o}>
        {(f) => {
          const { item, action, note } = f;
          const family = d.families.find((family) => family.id === f.family);
          return (
            <HomeCard key={item.id}>
              <View style={inset}>
                <RowTitle
                  title={item.name}
                  spoken={[item.name, item.address].filter(Boolean).join(', ')}
                  detail={[item.model, item.address].filter(Boolean).join(' · ')}
                  mark={<HomeBrandMark brand={item.brand} maker={item.maker} tile size={20} />}
                  open={!detail && family ? () => controls.show(family) : undefined}
                  note={note}
                  warn={!action}
                />
                <Next
                  controls={controls}
                  family={family}
                  action={action}
                  description={[item.name, item.address].filter(Boolean).join(', ')}
                />
              </View>
            </HomeCard>
          );
        }}
      </Rows>
    </View>
  );
}

function Browse({ controls }: { controls: DirectoryControls }) {
  const { d, w } = controls;
  const { colors } = useTheme();
  if (!d.browse.length) return null;
  return (
    <View style={spacing}>
      <HomeHeading title={w.browse} />
      <HomeCard>
        <Rows items={d.browse} o={controls.o} initial={16}>
          {(f, i) => {
            const evidence = f.evidence === 'unverified' || f.evidence === 'simulated' || !!f.model;
            const note = evidence ? w.evidence[f.evidence] : (f.requires[0] ?? f.note);
            return (
              <View
                key={f.id}
                style={{
                  paddingVertical: 12,
                  paddingHorizontal: 16,
                  borderTopWidth: i ? 1 : 0,
                  borderTopColor: colors.line,
                }}
              >
                <RowTitle
                  title={f.title}
                  mark={<Mark family={f} />}
                  detail={[f.originLabel, f.legacyDevices !== null ? w.devices(f.legacyDevices) : f.model]
                    .filter(Boolean)
                    .join(' · ')}
                  note={note}
                  warn={evidence && f.evidence !== 'hardware'}
                  open={() => controls.show(f)}
                />
              </View>
            );
          }}
        </Rows>
      </HomeCard>
    </View>
  );
}

export function ConnectorPicker({
  controls,
  restore,
  current,
  learningHint,
  learningBusy,
  tools,
}: {
  controls: DirectoryControls;
  restore: (y: number) => boolean;
  current: TeachingAction | null;
  learningHint?: string | undefined;
  learningBusy: boolean;
  tools: string;
}) {
  const { d, w } = controls;
  const { t } = useMobileT();
  const { colors } = useTheme();
  const shortcuts = d.shortcuts.filter(controls.available);
  const none = !d.pending.length && !d.connected.length && !d.found.length && !d.browse.length;
  return (
    <>
      <View style={{ gap: 8 }}>
        <Hint>{w.subtitle}</Hint>
        <HomeSettingsSearch query={d.query} setQuery={d.setQuery} label={w.search} />
        {d.categories.length > 1 ? (
          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            keyboardShouldPersistTaps="handled"
            contentContainerStyle={{ gap: 8 }}
            accessibilityRole="radiogroup"
            accessibilityLabel={w.browse}
          >
            {d.categories.map((id) => (
              <Pill
                key={id}
                role="radio"
                chosen={d.category === id}
                label={w.category[id]}
                onPress={() => d.setCategory(id)}
              />
            ))}
          </ScrollView>
        ) : null}
        {d.legacy ? <Hint>{w.older}</Hint> : null}
      </View>
      <PendingRows controls={controls} items={d.pending} />
      {current ? (
        <Button
          wrap
          label={current.label}
          disabled={!!current.disabled}
          accessibilityLabel={current.spoken ?? current.label}
          onPress={() => current.run()}
        />
      ) : null}
      <Connections controls={controls} items={d.connected} />
      <FoundRows controls={controls} items={d.found} restore={restore} />
      {none && (!d.legacy || d.query.trim() || d.category !== 'all') ? (
        <Text size={15} accessibilityLiveRegion="polite" color={colors.mut}>
          {w.empty}
        </Text>
      ) : null}
      <Browse controls={controls} />
      {shortcuts.length ? (
        <View style={spacing}>
          <HomeHeading title={tools} />
          <HomeCard>
            {shortcuts.map((a, i) => {
              const learning = a.kind === 'learning';
              const disabled = learning && learningBusy;
              const info =
                a.kind === 'discovery' ? t('homeSettings.discoveryTools') : learning ? learningHint : null;
              const source = a.kind === 'hue' ? d.families.find((f) => f.maker === 'hue') : undefined;
              return (
                <View
                  key={a.kind === 'device' ? a.maker : a.kind}
                  style={{ borderTopColor: colors.line, borderTopWidth: i ? 1 : 0 }}
                >
                  <Touchable
                    accessibilityRole="button"
                    accessibilityLabel={a.label}
                    disabled={disabled}
                    accessibilityState={{ disabled }}
                    feedback="wash"
                    onPress={() => controls.choose(a, source)}
                    style={{
                      paddingHorizontal: 16,
                      paddingVertical: 8,
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 10,
                      minHeight: 52,
                    }}
                  >
                    <View style={{ flex: 1, gap: 3 }}>
                      <Text size={15} weight={600} color={disabled ? colors.mut : colors.ink}>
                        {a.label}
                      </Text>
                      {info ? <Hint>{info}</Hint> : null}
                    </View>
                    <ChevronRight size={17} color={colors.mut} />
                  </Touchable>
                </View>
              );
            })}
          </HomeCard>
        </View>
      ) : null}
    </>
  );
}

function Facts({ label, items }: { label: string; items: readonly string[] | null }) {
  if (!items?.length) return null;
  return (
    <View style={spacing}>
      <HomeHeading title={label} />
      <HomeCard>
        <View style={inset}>
          {[...new Set(items)].map((item) => (
            <Text key={item} size={14.5} lh={1.45}>
              {item}
            </Text>
          ))}
        </View>
      </HomeCard>
    </View>
  );
}

export function ConnectorDetail({ controls, family: f }: { controls: DirectoryControls; family: Family }) {
  const { d, w } = controls;
  const { colors } = useTheme();
  const start = d.question(f.id, 'compatibility');
  const unknown = f.evidence === 'unverified' || f.evidence === 'simulated';
  return (
    <>
      <HomeCard>
        <View style={inset}>
          <RowTitle title={f.originLabel} detail={f.operation} mark={<Mark family={f} />} />
          {f.family ? (
            <Text size={14.5} lh={1.45} color={unknown ? colors.warnText : colors.ink2}>
              {[f.model, w.evidence[f.evidence]].filter(Boolean).join(' · ')}
            </Text>
          ) : null}
          {d.legacy ? <Hint>{w.older}</Hint> : null}
          {f.legacyDevices !== null ? <Hint>{w.devices(f.legacyDevices)}</Hint> : null}
          {f.note ? <Hint>{f.note}</Hint> : null}
          {f.actions.map((action, i) => (
            <Next key={action.kind} controls={controls} action={action} family={f} primary={i === 0} />
          ))}
          {start ? <HomeAsk start={start} /> : null}
        </View>
      </HomeCard>
      <PendingRows controls={controls} items={f.pending} />
      <Facts label={w.requires} items={f.requires} />
      <Connections controls={controls} items={f.connections} detail />
      <FoundRows controls={controls} items={f.found} detail />
      <Facts label={w.reads} items={f.reads?.length ? [f.reads.join(' · ')] : null} />
      <Facts
        label={w.controls}
        items={f.controls ? [f.controls.length ? f.controls.join(' · ') : w.noControls] : null}
      />
      <Facts label={w.limits} items={f.limits} />
      <Facts label={w.protocols} items={f.protocols.length ? [f.protocols.join(' · ')] : null} />
      <Facts label={w.models} items={f.models.map((m) => `${m.model} · ${w.evidence[m.evidence]}`)} />
    </>
  );
}
