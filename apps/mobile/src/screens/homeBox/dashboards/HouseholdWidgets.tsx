/**
 * A dashboard's household widgets in the phone app: the household's Calendar, the shared Groceries and Tasks lists and
 * Timers (the Household page of the dashboard mockups, Home API 2.39). They are kept on the Home box for this
 * dashboard and written by hand; nothing comes from a personal calendar or the phone's contacts. What each shows comes
 * from `@whombat/client/home-box-app` (`dashHousehold.ts`); every change is sent once and the Home box's answer
 * replaces the card. Controls stay greyed while control is paused or the Home box can't be reached.
 */
import {
  type DashHouseholdDate,
  type DashHouseholdList,
  type DashHouseholdPerson,
  type DashHouseholdTone,
  type DashTimerIcon,
  type DashTimerRow,
  type DashWidgetSection,
  dashCalendarView,
  dashHouseholdNow,
  dashHouseholdWords,
  dashListView,
  dashTimerSeconds,
  dashTimersView,
} from '@whombat/client/home-box-app';
import { type DashHouseholdPlace, useDashHousehold, useDashTick } from '@whombat/client/home-box-app/react';
import Baby from 'lucide-react-native/icons/baby';
import ChefHat from 'lucide-react-native/icons/chef-hat';
import Dog from 'lucide-react-native/icons/dog';
import Timer from 'lucide-react-native/icons/timer';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { Alert, View } from 'react-native';
import Svg, { Circle } from 'react-native-svg';
import { useHomeAlarmPlace } from '../../../homeBoxApp/alarmHere';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import {
  Bath,
  CalendarDays,
  Check,
  CookingPot,
  Ellipsis,
  House,
  ListChecks,
  type LucideIcon,
  Pause,
  Play,
  RotateCcw,
  WashingMachine,
} from '../../../ui/icons';
import { Button, Chip } from '../../../ui/primitives';
import { Segmented } from '../../../ui/Segmented';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import type { DashCtx } from './sections';

const STROKE = 1.75;

type HouseholdKind = 'calendar' | 'list' | 'timers';
type Household = ReturnType<typeof useDashHousehold>;

const KIND_ICON: Record<HouseholdKind, LucideIcon> = {
  calendar: CalendarDays,
  list: ListChecks,
  timers: Timer as LucideIcon,
};

const TIMER_ICON: Record<DashTimerIcon, LucideIcon> = {
  timer: Timer as LucideIcon,
  'cooking-pot': CookingPot,
  'washing-machine': WashingMachine,
  oven: ChefHat as LucideIcon,
  bath: Bath,
  baby: Baby as LucideIcon,
  dog: Dog as LucideIcon,
};

/** The Calendar, Shared lists and Timers widgets; any other kind draws nothing here. */
export function HouseholdWidgets({ widget, ctx }: { widget: DashWidgetSection; ctx: DashCtx }) {
  switch (widget.kind) {
    case 'calendar':
    case 'list':
    case 'timers':
      return <HouseholdCard kind={widget.kind} title={widget.title?.trim() || null} ctx={ctx} />;
    default:
      return null;
  }
}

function useTone() {
  const theme = useTheme();
  return (t: DashHouseholdTone) => theme.chart[t];
}

/* The card ------------------------------------------------------------------------------------------------------- */

function Card({
  kind,
  title,
  side,
  children,
}: {
  kind: HouseholdKind;
  title: string;
  side?: ReactNode;
  children: ReactNode;
}) {
  const theme = useTheme();
  const Glyph = KIND_ICON[kind];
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
        {side ? (
          <View style={{ marginLeft: 'auto', flexDirection: 'row', alignItems: 'center' }}>{side}</View>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Small({ children, color }: { children: ReactNode; color?: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.38} color={color ?? theme.colors.mut}>
      {children}
    </Text>
  );
}

function Quiet({ children, testID }: { children: string; testID?: string }) {
  const theme = useTheme();
  return (
    <Text size={14} lh={1.45} color={theme.colors.mut} testID={testID}>
      {children}
    </Text>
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

function HeadLink({
  label,
  spoken,
  disabled,
  onPress,
}: {
  label: string;
  spoken?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? label}
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback="fade"
      ringRadius={6}
      hitSlop={{ top: 8, bottom: 8, left: 8, right: 8 }}
      style={{ minHeight: 28, justifyContent: 'center', opacity: disabled ? 0.5 : 1 }}
    >
      <Text size={14} weight={500} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}

function Foot({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <View style={{ marginTop: 'auto', paddingTop: 13 }}>
      <View
        style={{
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
          paddingTop: 12,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 6,
        }}
      >
        <House size={16} color={theme.colors.ok} strokeWidth={STROKE} />
        <View style={{ flex: 1 }}>
          <Small>{children}</Small>
        </View>
      </View>
    </View>
  );
}

function Who({ person }: { person: DashHouseholdPerson }) {
  const theme = useTheme();
  const tone = useTone()(person.tone);
  return (
    <View
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden
      style={{
        minWidth: 27,
        height: 27,
        borderRadius: 14,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: `${tone}24`,
      }}
    >
      <Text size={12} weight={600} color={theme.colors.ink}>
        {person.initial}
      </Text>
    </View>
  );
}

function HouseholdCard({ kind, title, ctx }: { kind: HouseholdKind; title: string | null; ctx: DashCtx }) {
  const place = useHomeAlarmPlace(useHomeBoxScope());
  const w = dashHouseholdWords(ctx.o.locale);
  if (!place)
    return (
      <Card kind={kind} title={title ?? w[kind].title}>
        <Quiet>{w[kind].older}</Quiet>
      </Card>
    );
  return <HouseholdLive kind={kind} title={title} place={place} ctx={ctx} />;
}

function HouseholdLive({
  kind,
  title,
  place,
  ctx,
}: {
  kind: HouseholdKind;
  title: string | null;
  place: DashHouseholdPlace;
  ctx: DashCtx;
}) {
  const theme = useTheme();
  const w = dashHouseholdWords(ctx.o.locale);
  const h = useDashHousehold(place, ctx.view.dashboard.id, ctx.o);
  if (h.state !== 'shown' || !h.read) {
    const text = h.state === 'older' ? w[kind].older : h.state === 'failed' ? w.failed : w.loading;
    return (
      <Card kind={kind} title={title ?? w[kind].title}>
        <Quiet testID={`dash-household-${h.state}`}>{text}</Quiet>
        {h.state === 'failed' ? (
          <View style={{ marginTop: 14, alignItems: 'flex-start' }}>
            <Button label={w.readAgain} variant="secondary" onPress={h.readAgain} />
          </View>
        ) : null}
      </Card>
    );
  }
  const can = h.live && !ctx.still && !h.sending;
  const notes = (
    <>
      {!place.connected ? (
        <View style={{ marginTop: 10 }} accessibilityLiveRegion="polite">
          <Small>{w.offline}</Small>
        </View>
      ) : null}
      {h.notice ? (
        <View
          style={{ marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 8 }}
          accessibilityLiveRegion={h.notice.alert ? 'assertive' : 'polite'}
          accessibilityRole={h.notice.alert ? 'alert' : undefined}
        >
          <View style={{ flex: 1 }}>
            <Small color={h.notice.alert ? theme.colors.bad : undefined}>{h.notice.text}</Small>
          </View>
          <HeadLink label={w.hide} onPress={h.dismiss} />
        </View>
      ) : null}
    </>
  );
  if (kind === 'calendar') return <CalendarCard title={title} h={h} can={can} ctx={ctx} notes={notes} />;
  if (kind === 'list')
    return <ListCard title={title} h={h} can={can} you={place.person} ctx={ctx} notes={notes} />;
  return <TimersCard title={title} h={h} can={can} ctx={ctx} notes={notes} />;
}

interface PartProps {
  title: string | null;
  h: Household;
  can: boolean;
  ctx: DashCtx;
  notes: ReactNode;
}

/** A sheet with a form: its title, fields, then Cancel and the change itself. */
function FormSheet({
  open,
  title,
  save,
  canSave,
  cancel,
  onClose,
  onSave,
  children,
}: {
  open: boolean;
  title: string;
  save: string;
  canSave: boolean;
  cancel: string;
  onClose: () => void;
  onSave: () => void;
  children: ReactNode;
}) {
  return (
    <Sheet visible={open} onClose={onClose} label={title} surface="sf">
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
          {title}
        </Text>
        {children}
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label={cancel} variant="secondary" onPress={onClose} style={{ flex: 1 }} />
          <Button label={save} onPress={onSave} disabled={!canSave} style={{ flex: 1 }} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

/** One of a few people, as chips. */
function PeoplePick({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { id: string; name: string }[];
  value: string;
  onChange: (id: string) => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text size={13} weight={500} color={theme.colors.ink2}>
        {label}
      </Text>
      <View
        accessibilityRole="tablist"
        accessibilityLabel={label}
        style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
      >
        {options.map((p) => (
          <Chip key={p.id || 'none'} label={p.name} active={p.id === value} onPress={() => onChange(p.id)} />
        ))}
      </View>
    </View>
  );
}

/* Calendar ------------------------------------------------------------------------------------------------------- */

const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;

function CalendarCard({ title, h, can, ctx, notes }: PartProps) {
  const theme = useTheme();
  const tone = useTone();
  const w = dashHouseholdWords(ctx.o.locale);
  const board = h.read?.board;
  const [chosen, setChosen] = useState<DashHouseholdDate | null>(null);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [time, setTime] = useState('18:00');
  const [who, setWho] = useState('');
  const v = useMemo(() => (board ? dashCalendarView(board, chosen, ctx.o) : null), [board, chosen, ctx.o]);
  if (!board || !v)
    return (
      <Card kind="calendar" title={title ?? w.calendar.title}>
        <Quiet>{w.calendar.older}</Quiet>
      </Card>
    );
  const f = w.calendar.form;
  const open = () => {
    setName('');
    setTime('18:00');
    setWho('');
    setAdding(true);
  };
  const ok = !!name.trim() && (!time || CLOCK.test(time)) && can;
  const save = async () => {
    if (!ok) return;
    const sent = await h.send({
      op: 'event.add',
      date: v.chosen,
      title: name.trim(),
      ...(time ? { time } : {}),
      ...(who ? { for: who } : {}),
    });
    if (sent) setAdding(false);
  };
  return (
    <Card
      kind="calendar"
      title={title ?? v.month}
      side={<HeadLink label={w.calendar.add} spoken={v.addSpoken} disabled={!can} onPress={open} />}
    >
      <View style={{ flexDirection: 'row', gap: 3, marginTop: 6, marginBottom: 12 }}>
        {v.days.map((d) => {
          const on = d.date === v.chosen;
          return (
            <Touchable
              key={d.date}
              accessibilityRole="button"
              accessibilityLabel={d.spoken}
              accessibilityState={{ selected: on }}
              onPress={() => setChosen(d.date)}
              feedback="fade"
              ringRadius={12}
              testID={`dash-day-${d.date}`}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 44,
                alignItems: 'center',
                gap: 3,
                paddingVertical: 8,
                borderRadius: 12,
                backgroundColor: on ? theme.colors.btn : 'transparent',
              }}
            >
              <Text size={12} color={on ? theme.colors.btnfg : theme.colors.mut}>
                {d.weekday}
              </Text>
              <Text size={15} weight={600} color={on ? theme.colors.btnfg : theme.colors.ink}>
                {d.day}
              </Text>
              <View
                style={{
                  width: 4,
                  height: 4,
                  borderRadius: 2,
                  backgroundColor: theme.chart.chart2,
                  opacity: d.planned ? 1 : 0,
                }}
              />
            </Touchable>
          );
        })}
      </View>
      <Text size={11} mono tracking={0.065} color={theme.colors.mut}>
        {v.caption.toLocaleUpperCase()}
      </Text>
      {v.events.length ? (
        v.events.map((e) => (
          <Touchable
            key={e.key}
            disabled={!can || !e.removable}
            feedback="fade"
            accessibilityRole={e.removable ? 'button' : 'text'}
            onPress={() =>
              Alert.alert(w.removeEvent, e.spoken, [
                { text: w.cancel, style: 'cancel' },
                {
                  text: w.remove,
                  style: 'destructive',
                  onPress: () => void h.send({ op: 'event.remove', event: e.key }),
                },
              ])
            }
            accessibilityLabel={e.spoken}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              marginTop: 15,
              paddingVertical: 3,
              paddingLeft: 11,
              borderLeftWidth: 3,
              borderLeftColor: tone(e.who.tone),
            }}
          >
            <Text size={13} mono color={theme.colors.mut}>
              {e.time}
            </Text>
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <Text size={15} weight={600}>
                {e.title}
              </Text>
              <Small>{e.who.name}</Small>
            </View>
            <Who person={e.who} />
          </Touchable>
        ))
      ) : (
        <Empty>{w.calendar.empty}</Empty>
      )}
      {notes}
      <FormSheet
        open={adding}
        title={v.formTitle}
        save={f.save}
        canSave={ok && !h.sending}
        cancel={w.cancel}
        onClose={() => setAdding(false)}
        onSave={() => void save()}
      >
        <FormField label={f.name} value={name} onChangeText={setName} maxLength={40} />
        <FormField
          label={f.time}
          value={time}
          onChangeText={setTime}
          mono
          maxLength={5}
          keyboardType="numbers-and-punctuation"
          error={!time || CLOCK.test(time) ? null : f.timeHint}
        />
        <PeoplePick
          label={f.for}
          options={[{ id: '', name: w.everyone }, ...board.people]}
          value={who}
          onChange={setWho}
        />
      </FormSheet>
    </Card>
  );
}

/* Shared lists --------------------------------------------------------------------------------------------------- */

function ListCard({ title, h, can, you, ctx, notes }: PartProps & { you: string | null }) {
  const theme = useTheme();
  const w = dashHouseholdWords(ctx.o.locale);
  const board = h.read?.board;
  const [list, setList] = useState<DashHouseholdList>('groceries');
  const [adding, setAdding] = useState(false);
  const [text, setText] = useState('');
  const [who, setWho] = useState('');
  const v = useMemo(() => (board ? dashListView(board, list, you, ctx.o) : null), [board, list, you, ctx.o]);
  if (!board || !v)
    return (
      <Card kind="list" title={title ?? w.list.title}>
        <Quiet>{w.list.older}</Quiet>
      </Card>
    );
  const f = w.list.form;
  const open = () => {
    setText('');
    setWho(board.people[0]?.id ?? '');
    setAdding(true);
  };
  const ok = !!text.trim() && can;
  const save = async () => {
    if (!ok) return;
    const sent = await h.send({ op: 'item.add', list, text: text.trim(), ...(who ? { assignee: who } : {}) });
    if (sent) setAdding(false);
  };
  return (
    <Card
      kind="list"
      title={title ?? w.list.title}
      side={<HeadLink label={w.list.add} disabled={!can} onPress={open} />}
    >
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: 10,
          marginBottom: 10,
        }}
      >
        <View style={{ flexShrink: 1 }}>
          <Segmented
            label={w.list.which}
            value={list}
            onChange={setList}
            fit
            options={[
              { value: 'groceries', label: w.list.groceries },
              { value: 'tasks', label: w.list.tasks },
            ]}
          />
        </View>
        <Small>{v.left}</Small>
      </View>
      {v.rows.length ? (
        v.rows.map((r) => (
          <Touchable
            key={r.key}
            accessibilityRole="checkbox"
            accessibilityLabel={r.spoken}
            accessibilityState={{ checked: r.done, disabled: !can }}
            disabled={!can}
            onPress={() => void h.send({ op: 'item.done', item: r.key, done: !r.done })}
            feedback="wash"
            ringRadius={7}
            testID={`dash-item-${r.key}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 44, paddingVertical: 4 }}
          >
            <View
              style={{
                width: 20,
                height: 20,
                borderRadius: 6,
                alignItems: 'center',
                justifyContent: 'center',
                borderWidth: r.done ? 0 : 1.5,
                borderColor: theme.colors.line2,
                backgroundColor: r.done ? theme.colors.ok : 'transparent',
              }}
            >
              {r.done ? <Check size={15} color={theme.colors.sf} strokeWidth={2.2} /> : null}
            </View>
            <Text
              size={15}
              color={r.done ? theme.colors.mut : theme.colors.ink}
              style={{ flex: 1, minWidth: 0, textDecorationLine: r.done ? 'line-through' : 'none' }}
            >
              {r.text}
            </Text>
            {r.assignee ? <Who person={r.assignee} /> : null}
          </Touchable>
        ))
      ) : (
        <Empty>{w.list.empty}</Empty>
      )}
      {notes}
      <Foot>{v.foot}</Foot>
      {v.clear ? (
        <HeadLink
          label={v.clear}
          disabled={!can}
          onPress={() =>
            Alert.alert(w.clearAsk, w.list[list], [
              { text: w.cancel, style: 'cancel' },
              {
                text: w.remove,
                style: 'destructive',
                onPress: () => void h.send({ op: 'list.clearDone', list }),
              },
            ])
          }
        />
      ) : null}
      <FormSheet
        open={adding}
        title={v.formTitle}
        save={f.save}
        canSave={ok && !h.sending}
        cancel={w.cancel}
        onClose={() => setAdding(false)}
        onSave={() => void save()}
      >
        <FormField label={f.item} value={text} onChangeText={setText} maxLength={40} />
        <PeoplePick
          label={f.assigned}
          options={[...board.people, { id: '', name: f.nobody }]}
          value={who}
          onChange={setWho}
        />
      </FormSheet>
    </Card>
  );
}

/* Timers --------------------------------------------------------------------------------------------------------- */

const PLAY_ICON = { pause: Pause, play: Play, restart: RotateCcw } as const;
/** The dial's circle, r 42 in a 100 box: react-native-svg has no `pathLength`, so dashes are measured in it. */
const DIAL = 2 * Math.PI * 42;

function Dial({ row, size }: { row: DashTimerRow; size: number }) {
  const theme = useTheme();
  const tone = useTone()(row.tone);
  const Glyph = TIMER_ICON[row.icon];
  const on = row.share * DIAL;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <Svg
        width={size}
        height={size}
        viewBox="0 0 100 100"
        style={{ position: 'absolute', transform: [{ rotate: '-90deg' }] }}
      >
        <Circle cx={50} cy={50} r={42} fill="none" stroke={theme.colors.line} strokeWidth={5} />
        <Circle
          cx={50}
          cy={50}
          r={42}
          fill="none"
          stroke={tone}
          strokeWidth={5}
          strokeLinecap="round"
          strokeDasharray={`${on} ${DIAL - on}`}
        />
      </Svg>
      <Glyph size={21} color={tone} strokeWidth={STROKE} />
    </View>
  );
}

function TimersCard({ title, h, can, ctx, notes }: PartProps) {
  const theme = useTheme();
  const w = dashHouseholdWords(ctx.o.locale);
  const read = h.read;
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState('');
  const [minutes, setMinutes] = useState('5');
  const [options, setOptions] = useState<string | null>(null);
  const running = !!read?.board.timers?.some((t) => t.state === 'running');
  const tick = useDashTick(running ? 1000 : null);
  const rows = useMemo(
    () => (read ? dashTimersView(read.board, dashHouseholdNow(read, tick), ctx.o) : null),
    [read, tick, ctx.o],
  );
  // A timer that ends while the card shows says so once.
  const seen = useRef(new Map<string, string>());
  const { tell } = h;
  useEffect(() => {
    for (const r of rows ?? []) {
      if (seen.current.get(r.key) === 'running' && r.state === 'finished')
        tell(w.timers.finishedOf.replace('{name}', r.name));
      seen.current.set(r.key, r.state);
    }
  }, [rows, tell, w]);
  if (!rows)
    return (
      <Card kind="timers" title={title ?? w.timers.title}>
        <Quiet>{w.timers.older}</Quiet>
      </Card>
    );
  const f = w.timers.form;
  const seconds = dashTimerSeconds(minutes);
  const ok = !!name.trim() && seconds !== null && can;
  const openForm = () => {
    setName('');
    setMinutes('5');
    setAdding(true);
  };
  const save = async () => {
    if (!ok || seconds === null) return;
    if (await h.send({ op: 'timer.add', name: name.trim(), seconds })) setAdding(false);
  };
  const chosen = rows.find((r) => r.key === options) ?? null;
  return (
    <Card
      kind="timers"
      title={title ?? w.timers.title}
      side={<HeadLink label={w.timers.add} disabled={!can} onPress={openForm} />}
    >
      {rows.length ? (
        rows.map((r, i) => {
          const Glyph = PLAY_ICON[r.play.icon];
          return (
            <View
              key={r.key}
              testID={`dash-timer-${r.state}`}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 9,
                paddingVertical: 12,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Dial row={r} size={44} />
              <View style={{ flex: 1, minWidth: 0 }} accessible accessibilityLabel={r.spoken}>
                <Text size={15} weight={600}>
                  {r.name}
                </Text>
                <Text size={19} mono>
                  {r.digits}
                </Text>
              </View>
              <Touchable
                accessibilityRole="button"
                accessibilityLabel={r.play.spoken}
                accessibilityState={{ disabled: !can }}
                disabled={!can}
                onPress={() => void h.send({ op: r.play.op, timer: r.key })}
                feedback="wash"
                ringRadius={22}
                style={{
                  width: 44,
                  height: 44,
                  borderRadius: 22,
                  alignItems: 'center',
                  justifyContent: 'center',
                  backgroundColor: theme.colors.sf2,
                  opacity: can ? 1 : 0.5,
                }}
              >
                <Glyph size={18} color={theme.colors.ink} strokeWidth={STROKE} />
              </Touchable>
              <Touchable
                accessibilityRole="button"
                accessibilityLabel={r.optionsSpoken}
                accessibilityState={{ disabled: !can }}
                disabled={!can}
                onPress={() => setOptions(r.key)}
                hitSlop={hitSlopFor(32)}
                feedback="wash"
                ringRadius={8}
                style={{
                  width: 32,
                  height: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  opacity: can ? 1 : 0.5,
                }}
              >
                <Ellipsis size={18} color={theme.colors.ink} strokeWidth={STROKE} />
              </Touchable>
            </View>
          );
        })
      ) : (
        <Empty>{w.timers.empty}</Empty>
      )}
      {notes}
      <FormSheet
        open={adding}
        title={f.title}
        save={f.save}
        canSave={ok && !h.sending}
        cancel={w.cancel}
        onClose={() => setAdding(false)}
        onSave={() => void save()}
      >
        <FormField label={f.name} value={name} onChangeText={setName} maxLength={25} />
        <FormField
          label={f.minutes}
          value={minutes}
          onChangeText={setMinutes}
          keyboardType="number-pad"
          maxLength={2}
          error={seconds === null ? f.minutesHint : null}
        />
      </FormSheet>
      <Sheet
        visible={chosen !== null}
        onClose={() => setOptions(null)}
        label={chosen?.name ?? ''}
        surface="sf"
      >
        <SheetScrollView
          contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 10 }}
        >
          {chosen ? (
            <>
              <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
                {chosen.name}
              </Text>
              {(
                [
                  ['timer.extend', w.timers.extend],
                  ['timer.restart', w.timers.restartTimer],
                  ['timer.remove', w.timers.remove],
                ] as const
              ).map(([op, label]) => (
                <Button
                  key={op}
                  label={label}
                  variant="secondary"
                  disabled={!can}
                  onPress={async () => {
                    if (await h.send({ op, timer: chosen.key })) setOptions(null);
                  }}
                />
              ))}
            </>
          ) : null}
        </SheetScrollView>
      </Sheet>
    </Card>
  );
}
