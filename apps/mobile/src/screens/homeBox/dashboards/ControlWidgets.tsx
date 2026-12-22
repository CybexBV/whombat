/**
 * A dashboard's control widgets in the phone app (docs/design-handoff/home-dashboard-widgets/next.html, Overview): a
 * tile for one device, Smart alerts and Using power. What each shows and offers comes from
 * `@whombat/client/home-box-app` (`dashControls.ts`). A tile's tap sends only what the device takes from here, asks
 * first for a door, gate or lock, and stays greyed while control is paused, the Home can't be reached or in a preview.
 * The power filter is the viewer's own and lasts while the card is open; the tile's look and the alert rules change in
 * the dashboard's editor, which `configureWidget` opens for those who may.
 */
import {
  DASH_TILE_TONE_TOKENS,
  type DashAlertRow,
  type DashControlTileView,
  type DashPowerFilter,
  type DashPowerRow,
  type DashPowerView,
  type DashTileGlyph,
  type DashTileIcon,
  type DashTileTone,
  type DashWidgetSection,
  dashAlertsView,
  dashAlertsWidget,
  dashControlsKey,
  dashControlsWords,
  dashPowerFilterStart,
  dashPowerFilterWidget,
  dashPowerView,
  dashPowerWatts,
  dashTileView,
  dashTileWidget,
  fillWords,
} from '@whombat/client/home-box-app';
import Bed from 'lucide-react-native/icons/bed';
import Blinds from 'lucide-react-native/icons/blinds';
import LampFloor from 'lucide-react-native/icons/lamp-floor';
import ListFilter from 'lucide-react-native/icons/list-filter';
import Music from 'lucide-react-native/icons/music';
import PanelsTopLeft from 'lucide-react-native/icons/panels-top-left';
import Sofa from 'lucide-react-native/icons/sofa';
import Speaker from 'lucide-react-native/icons/speaker';
import ToggleRight from 'lucide-react-native/icons/toggle-right';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { View } from 'react-native';
import { Text } from '../../../theme/Text';
import { TextInput } from '../../../theme/TextInput';
import { useTheme } from '../../../theme/theme';
import { mixColor } from '../../../ui/HomeMark';
import {
  ArrowUp,
  BellRing,
  ChevronDown,
  ChevronRight,
  Droplets,
  Fan,
  Lightbulb,
  Lock,
  LockOpen,
  type LucideIcon,
  Pause,
  Play,
  Plug,
  ShieldCheck,
  Wind,
  Zap,
} from '../../../ui/icons';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import type { DashCtx } from './sections';

const STROKE = 1.8;

/** The tile, Smart alerts and Using power widgets; any other kind draws nothing here. */
export function ControlWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  const tile = dashTileWidget(widget);
  if (tile) return <TileCard widget={tile} ctx={ctx} />;
  const alerts = dashAlertsWidget(widget);
  if (alerts) return <AlertsCard widget={alerts} ctx={ctx} />;
  const power = dashPowerFilterWidget(widget);
  if (power) return <PowerCard widget={power} ctx={ctx} />;
  return null;
}

/* Shared pieces --------------------------------------------------------------------------------------------------- */

const TILE_ICON: Record<DashTileIcon, LucideIcon> = {
  lamp: LampFloor,
  blinds: Blinds,
  fan: Fan,
  speaker: Speaker,
  bulb: Lightbulb,
  wind: Wind,
  music: Music,
  sofa: Sofa,
  bed: Bed,
  switch: ToggleRight,
};

const GLYPH_ICON: Partial<Record<DashTileGlyph, LucideIcon>> = {
  play: Play,
  pause: Pause,
  open: ArrowUp,
  close: ChevronDown,
  lock: Lock,
  unlock: LockOpen,
};

/** A tone's colour in this theme; null is the quiet colour. */
function useTone() {
  const theme = useTheme();
  return (tone: DashTileTone | null): string => {
    if (!tone) return theme.colors.mut;
    const token = DASH_TILE_TONE_TOKENS[tone];
    return token === 'bad' || token === 'warn' ? theme.colors[token] : theme.chart[token];
  };
}

/** `#rrggbb` with an alpha, for the washes the mock mixes in; other colours as they are. */
function wash(color: string, alpha: number): string {
  if (!/^#[0-9a-f]{6}$/i.test(color)) return color;
  return `${color}${Math.round(alpha * 255)
    .toString(16)
    .padStart(2, '0')}`;
}

function Mini({ icon: Glyph, color }: { icon: LucideIcon; color: string }) {
  return (
    <View
      style={{
        width: 33,
        height: 33,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: wash(color, 0.1),
      }}
    >
      <Glyph size={19} color={color} strokeWidth={STROKE} />
    </View>
  );
}

function Card({
  kind,
  icon: Glyph,
  title,
  side,
  children,
}: {
  kind: string;
  icon: LucideIcon;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      testID={`dash-widget-${kind}`}
      style={{
        backgroundColor: theme.colors.sf,
        borderWidth: 1,
        borderColor: theme.colors.line,
        borderRadius: 18,
        padding: 16,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 13 }}>
        <Glyph size={21} color={theme.colors.brand} strokeWidth={STROKE} />
        <Text size={18} weight={600} tracking={-0.025} accessibilityRole="header" style={{ flexShrink: 1 }}>
          {title}
        </Text>
        {side ? <View style={{ marginLeft: 'auto' }}>{side}</View> : null}
      </View>
      {children}
    </View>
  );
}

function Foot({ icon: Glyph, children }: { icon: LucideIcon; children: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        marginTop: 13,
        paddingTop: 12,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
      }}
    >
      <Glyph size={16} color={theme.chart.chart3} strokeWidth={STROKE} />
      <Text size={13} color={theme.colors.mut} style={{ flexShrink: 1 }}>
        {children}
      </Text>
    </View>
  );
}

function Empty({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={15} color={theme.colors.mut} style={{ paddingVertical: 16, textAlign: 'center' }}>
      {children}
    </Text>
  );
}

function Btn({
  label,
  solid = false,
  disabled = false,
  onPress,
}: {
  label: string;
  solid?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback={solid ? 'fade' : 'wash'}
      ringRadius={10}
      style={{
        minHeight: 44,
        paddingHorizontal: 14,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: solid ? 0 : 1,
        borderColor: theme.colors.line2,
        backgroundColor: solid ? theme.colors.btn : 'transparent',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text size={14} weight={600} color={solid ? theme.colors.btnfg : theme.colors.ink}>
        {label}
      </Text>
    </Touchable>
  );
}

function Panel({
  visible,
  title,
  onClose,
  children,
}: {
  visible: boolean;
  title: string;
  onClose: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet visible={visible} onClose={onClose} label={title} surface="sf">
      <SheetScrollView
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
          {title}
        </Text>
        {children}
      </SheetScrollView>
    </Sheet>
  );
}

function Para({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={15} lh={1.55} color={theme.colors.mut}>
      {children}
    </Text>
  );
}

function Steps({ children }: { children: ReactNode }) {
  return <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>{children}</View>;
}

/** The home's clock, read again each minute so a window open long enough turns into an alert. */
function useMinute(): Date {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(id);
  }, []);
  return now;
}

/* A tile --------------------------------------------------------------------------------------------------------- */

function TileCard({ widget, ctx }: { widget: NonNullable<ReturnType<typeof dashTileWidget>>; ctx: DashCtx }) {
  const theme = useTheme();
  const toneOf = useTone();
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms }), [ctx.o, ctx.widgetRooms]);
  const t = useMemo(() => dashTileView(widget, ctx.view, o), [widget, ctx.view, o]);
  const w = dashControlsWords(ctx.o.locale).tile;
  const [sheet, setSheet] = useState<'details' | 'ask' | null>(null);
  const pressKey = dashControlsKey('tile', t.key, 'tap');
  const sending = ctx.press?.key === pressKey && ctx.press.state === 'sending';
  const failed =
    ctx.press?.key === pressKey && (ctx.press.state === 'failed' || ctx.press.state === 'paused');
  const send = () => {
    if (!t.send || ctx.still) return;
    ctx.act(pressKey, { kind: 'control', target: t.send.target, value: t.send.value });
    setSheet(null);
  };
  const tap = () => {
    if (t.tap === 'details' || !t.send) return setSheet('details');
    if (t.send.ask) return setSheet('ask');
    send();
  };
  const lit = t.on === true;
  const tone = toneOf(lit ? t.tone : null);
  const Glyph = t.tap === 'details' ? ChevronRight : GLYPH_ICON[t.glyph];
  const TileIcon = TILE_ICON[t.icon];
  const control = t.tap === 'control';
  return (
    <View
      testID="dash-widget-tile"
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: lit ? wash(tone, 0.26) : theme.colors.line,
        backgroundColor: lit ? wash(tone, 0.09) : theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={t.title}
        accessibilityState={{
          selected: control ? lit : undefined,
          disabled: control && (ctx.still || sending),
          busy: sending,
        }}
        disabled={control && (ctx.still || sending)}
        onPress={tap}
        feedback="wash"
        style={{
          paddingTop: 13,
          paddingHorizontal: 12,
          paddingBottom: 6,
          gap: 13,
          opacity: control && ctx.still ? 0.55 : 1,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
          <TileIcon size={25} color={tone} strokeWidth={STROKE} />
          {Glyph ? (
            <Glyph size={19} color={tone} strokeWidth={STROKE} />
          ) : (
            <View
              style={{
                width: 34,
                height: 21,
                borderRadius: 11,
                padding: 3,
                alignItems: lit ? 'flex-end' : 'flex-start',
                backgroundColor: lit ? tone : theme.colors.line2,
              }}
            >
              <View style={{ width: 15, height: 15, borderRadius: 8, backgroundColor: theme.colors.knob }} />
            </View>
          )}
        </View>
        <Text size={15} weight={600} tracking={-0.02} lh={1.28}>
          {t.title}
        </Text>
      </Touchable>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={fillWords(w.details, { name: t.title })}
        onPress={() => setSheet('details')}
        feedback="none"
        style={{
          minHeight: 44,
          paddingHorizontal: 12,
          paddingBottom: 10,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 4,
        }}
      >
        <Text
          size={12}
          color={failed ? theme.colors.bad : lit ? mixColor(tone, theme.colors.ink, 0.68) : theme.colors.mut}
          style={{ flexShrink: 1 }}
        >
          {sending
            ? w.sending
            : failed && ctx.press
              ? ctx.press.state === 'paused'
                ? ctx.w.page.paused
                : ctx.w.page.failedAct
              : t.line}
        </Text>
        <ChevronRight size={14} color={theme.colors.mut} strokeWidth={STROKE} />
      </Touchable>
      <Panel visible={sheet === 'details'} title={t.title} onClose={() => setSheet(null)}>
        <TileDetails
          t={t}
          ctx={ctx}
          sending={sending}
          onSend={() => (t.send?.ask ? setSheet('ask') : send())}
        />
      </Panel>
      <Panel visible={sheet === 'ask'} title={t.send?.ask ?? t.title} onClose={() => setSheet(null)}>
        <Para>{w.askLine}</Para>
        <Steps>
          <Btn label={t.send?.label ?? ''} solid disabled={ctx.still || sending} onPress={send} />
          <Btn label={w.cancel} onPress={() => setSheet(null)} />
        </Steps>
      </Panel>
    </View>
  );
}

function TileDetails({
  t,
  ctx,
  sending,
  onSend,
}: {
  t: DashControlTileView;
  ctx: DashCtx;
  sending: boolean;
  onSend: () => void;
}) {
  const theme = useTheme();
  const toneOf = useTone();
  const w = dashControlsWords(ctx.o.locale).tile;
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Mini icon={TILE_ICON[t.icon]} color={toneOf(t.tone)} />
        <View style={{ flex: 1, minWidth: 0 }}>
          {t.room ? (
            <Text size={15} weight={600}>
              {t.room}
            </Text>
          ) : null}
          <Text size={13} color={theme.colors.mut}>
            {t.status}
          </Text>
        </View>
      </View>
      {t.note ? <Para>{t.note}</Para> : null}
      {ctx.still && t.send ? <Para>{w.still}</Para> : null}
      <Steps>
        {t.send ? (
          <Btn
            label={sending ? w.sending : t.send.label}
            solid
            disabled={ctx.still || sending}
            onPress={onSend}
          />
        ) : null}
        {ctx.configureWidget ? <Btn label={w.customise} onPress={ctx.configureWidget} /> : null}
      </Steps>
    </>
  );
}

/* Smart alerts --------------------------------------------------------------------------------------------------- */

function AlertsCard({
  widget,
  ctx,
}: {
  widget: NonNullable<ReturnType<typeof dashAlertsWidget>>;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const toneOf = useTone();
  const now = useMinute();
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms, now }), [ctx.o, ctx.widgetRooms, now]);
  const v = useMemo(() => dashAlertsView(widget, ctx.view, o), [widget, ctx.view, o]);
  const w = dashControlsWords(ctx.o.locale).alerts;
  const [open, setOpen] = useState<DashAlertRow | 'rules' | null>(null);
  const row = open && open !== 'rules' ? open : null;
  const rules = (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={w.rules}
      onPress={() => setOpen('rules')}
      style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}
      feedback="fade"
    >
      <Text size={13} weight={600} color={theme.colors.brand}>
        {w.rules}
      </Text>
    </Touchable>
  );
  return (
    <Card kind="alerts" icon={BellRing} title={v.title} side={rules}>
      <View style={{ gap: 9 }}>
        {v.rows.map((r) => {
          const color = toneOf(r.tone);
          return (
            <Touchable
              key={r.key}
              accessibilityRole="button"
              accessibilityLabel={fillWords(w.rowSpoken, { name: r.name })}
              onPress={() => setOpen(r)}
              feedback="fade"
              style={{
                minHeight: 57,
                padding: 12,
                gap: 11,
                borderRadius: 13,
                flexDirection: 'row',
                alignItems: 'center',
                borderWidth: 1,
                borderColor: wash(color, 0.2),
                backgroundColor: wash(color, 0.08),
              }}
            >
              <Mini icon={r.kind === 'contact' ? PanelsTopLeft : Droplets} color={color} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={600} lh={1.3}>
                  {r.name}
                </Text>
                {r.line ? (
                  <Text size={13} color={theme.colors.mut}>
                    {r.line}
                  </Text>
                ) : null}
              </View>
              <ChevronRight size={16} color={color} strokeWidth={STROKE} />
            </Touchable>
          );
        })}
      </View>
      {v.empty ? <Empty>{v.empty}</Empty> : null}
      {v.foot ? <Foot icon={ShieldCheck}>{v.foot}</Foot> : null}
      <Panel visible={row !== null} title={row?.detailTitle ?? ''} onClose={() => setOpen(null)}>
        <Para>{row?.detail ?? ''}</Para>
        <Steps>
          <Btn label={w.done} solid onPress={() => setOpen(null)} />
        </Steps>
      </Panel>
      <Panel visible={open === 'rules'} title={w.rulesTitle} onClose={() => setOpen(null)}>
        {v.ruleLines.length ? (
          v.ruleLines.map((line) => <Para key={line}>{line}</Para>)
        ) : (
          <Para>{w.noRules}</Para>
        )}
        <Steps>
          {ctx.configureWidget ? (
            <Btn
              label={w.change}
              solid
              onPress={() => {
                setOpen(null);
                ctx.configureWidget?.();
              }}
            />
          ) : null}
          <Btn label={w.done} onPress={() => setOpen(null)} />
        </Steps>
      </Panel>
    </Card>
  );
}

/* Using power ---------------------------------------------------------------------------------------------------- */

function PowerCard({
  widget,
  ctx,
}: {
  widget: NonNullable<ReturnType<typeof dashPowerFilterWidget>>;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const toneOf = useTone();
  const o = useMemo(() => ({ ...ctx.o, rooms: ctx.widgetRooms }), [ctx.o, ctx.widgetRooms]);
  const [filter, setFilter] = useState<DashPowerFilter>(() => dashPowerFilterStart(widget));
  // A change in the editor starts the viewer's filter again from the widget's own.
  useEffect(() => setFilter(dashPowerFilterStart(widget)), [widget]);
  const v = useMemo(() => dashPowerView(widget, ctx.view, filter, o), [widget, ctx.view, filter, o]);
  const w = dashControlsWords(ctx.o.locale).power;
  const [open, setOpen] = useState<DashPowerRow | 'filter' | null>(null);
  const row = open && open !== 'filter' ? open : null;
  const chip = (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={v.chipSpoken}
      onPress={() => setOpen('filter')}
      style={{ minHeight: 44, minWidth: 44, justifyContent: 'center', alignItems: 'center' }}
      feedback="wash"
      ringRadius={9}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 5,
          paddingHorizontal: 8,
          paddingVertical: 4,
          borderWidth: 1,
          borderColor: theme.colors.line,
          borderRadius: 9,
        }}
      >
        <ListFilter size={15} color={theme.colors.mut} strokeWidth={STROKE} />
        <Text size={13} color={theme.colors.mut}>
          {v.chip}
        </Text>
      </View>
    </Touchable>
  );
  return (
    <Card kind="power_filter" icon={Plug} title={v.title} side={chip}>
      {v.rows.map((r, i) => {
        const color = toneOf(r.tone);
        return (
          <Touchable
            key={r.key}
            accessibilityRole="button"
            accessibilityLabel={r.spoken}
            onPress={() => setOpen(r)}
            feedback="wash"
            style={{
              minHeight: 57,
              paddingVertical: 10,
              gap: 14,
              flexDirection: 'row',
              alignItems: 'center',
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <Mini icon={Zap} color={color} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15} weight={600} numberOfLines={1}>
                {r.name}
              </Text>
              <View
                style={{
                  height: 5,
                  borderRadius: 4,
                  marginTop: 7,
                  backgroundColor: theme.colors.sf2,
                  overflow: 'hidden',
                }}
              >
                <View style={{ height: 5, borderRadius: 4, width: `${r.fill}%`, backgroundColor: color }} />
              </View>
            </View>
            <Text size={14} mono tracking={-0.045}>
              {r.figure}
            </Text>
          </Touchable>
        );
      })}
      {v.empty ? <Empty>{v.empty}</Empty> : null}
      <Foot icon={Zap}>{v.foot}</Foot>
      <Panel visible={row !== null} title={row?.name ?? ''} onClose={() => setOpen(null)}>
        {row ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Mini icon={Zap} color={toneOf(row.tone)} />
            <View style={{ flex: 1, minWidth: 0 }}>
              <Text size={15} weight={600}>
                {row.room ?? w.noRoom}
              </Text>
              <Text size={13} color={theme.colors.mut}>
                {row.detail}
              </Text>
            </View>
          </View>
        ) : null}
        <Steps>
          <Btn label={w.done} solid onPress={() => setOpen(null)} />
        </Steps>
      </Panel>
      <Panel visible={open === 'filter'} title={w.filterTitle} onClose={() => setOpen(null)}>
        {open === 'filter' ? (
          <PowerFilterForm
            v={v}
            onApply={(next) => {
              setFilter(next);
              setOpen(null);
            }}
            onCancel={() => setOpen(null)}
            locale={ctx.o.locale}
          />
        ) : null}
      </Panel>
    </Card>
  );
}

function PowerFilterForm({
  v,
  onApply,
  onCancel,
  locale,
}: {
  v: DashPowerView;
  onApply: (filter: DashPowerFilter) => void;
  onCancel: () => void;
  locale?: string | null;
}) {
  const theme = useTheme();
  const w = dashControlsWords(locale).power;
  const [mode, setMode] = useState(v.filter.mode);
  const [watts, setWatts] = useState(String(v.filter.watts));
  const parsed = dashPowerWatts(watts);
  const bad = mode === 'above' && parsed === null;
  return (
    <>
      <View style={{ gap: 8 }}>
        <Text size={14} weight={600}>
          {w.show}
        </Text>
        {v.modes.map((m) => {
          const on = m.mode === mode;
          return (
            <Touchable
              key={m.mode}
              accessibilityRole="button"
              accessibilityLabel={m.label}
              accessibilityState={{ selected: on }}
              onPress={() => setMode(m.mode)}
              feedback="wash"
              ringRadius={10}
              style={{
                minHeight: 44,
                paddingHorizontal: 12,
                justifyContent: 'center',
                borderRadius: 10,
                borderWidth: 1,
                borderColor: on ? theme.colors.ink : theme.colors.line2,
                backgroundColor: on ? theme.colors.sel : 'transparent',
              }}
            >
              <Text size={15} weight={on ? 600 : 400}>
                {m.label}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {mode === 'above' ? (
        <View style={{ gap: 6 }}>
          <Text size={14} weight={600}>
            {w.limit}
          </Text>
          <TextInput
            value={watts}
            onChangeText={setWatts}
            keyboardType="number-pad"
            accessibilityLabel={w.limit}
            cursorColor={theme.colors.ink}
            selectionColor={theme.colors.brand}
            style={{
              minHeight: 44,
              paddingHorizontal: 12,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: bad ? theme.colors.bad : theme.colors.line2,
              backgroundColor: theme.colors.sf,
              color: theme.colors.ink,
              fontSize: 16,
            }}
          />
        </View>
      ) : null}
      <Steps>
        <Btn
          label={w.apply}
          solid
          disabled={bad}
          onPress={() => onApply({ mode, watts: parsed ?? v.filter.watts })}
        />
        <Btn label={w.cancel} onPress={onCancel} />
      </Steps>
    </>
  );
}
