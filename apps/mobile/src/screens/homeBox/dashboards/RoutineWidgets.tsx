/**
 * The Automation activity and Temporary changes widgets of a Home dashboard on the phone (Home API 2.38, the mock in
 * docs/design-handoff/home-dashboard-widgets/), as the web draws them (`apps/web/.../RoutineWidgets.tsx`):
 *
 * - **Automation activity**: the automations' latest runs, newest first, each with the line the Automations tab says
 *   for it. A run opens a sheet with what it did, read from the automation's own runs.
 * - **Temporary changes**: what Home holds away from its automations now, with Resume and Extend only where Home allows
 *   them for this person, each beside the hold it concerns with Home's question about it. Workflows only rehearse: the
 *   card says so, or each workflow's own row does when live holds are listed with it.
 *
 * Every word and decision comes from `@whombat/client/home-box-app` (`dashRoutines.ts`, `dashRoutinesReact.ts`). Every
 * control a finger touches is at least 44 tall; controls are greyed while control is paused or the box is away.
 */
import { type HomeRulesOptions, homeRulesSpoken } from '@whombat/client/home-box';
import {
  type DashboardSection,
  type DashHoldGlyph,
  type DashHoldRow,
  type DashRunGlyph,
  type DashRunRow,
  dashActivityView,
  dashRoutinesWords,
  fillWords,
} from '@whombat/client/home-box-app';
import { useDashHolds, useDashRunDetail, useHomeRules } from '@whombat/client/home-box-app/react';
import EvCharger from 'lucide-react-native/icons/ev-charger';
import Sprout from 'lucide-react-native/icons/sprout';
import Sunrise from 'lucide-react-native/icons/sunrise';
import Sunset from 'lucide-react-native/icons/sunset';
import Timer from 'lucide-react-native/icons/timer';
import { Fragment, type ReactNode, useMemo, useState } from 'react';
import { View } from 'react-native';
import { useHomeBoxScope } from '../../../homeBoxApp/here';
import { useHomeWorkflowsPlace } from '../../../homeBoxApp/workflowsHere';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import {
  Activity,
  BellRing,
  Blinds,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleDot,
  Clock,
  Fan,
  Gauge,
  House,
  Info,
  Lightbulb,
  type LucideIcon,
  Plug,
  Power,
  Repeat,
  Thermometer,
  Users,
  Zap,
} from '../../../ui/icons';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { useHomeRuleNames, useHomeRulesHere } from '../rulesHere';
import type { DashCtx } from './sections';

/** The Automation activity or Temporary changes widget, as its kind says. */
export function RoutineWidgets({ widget, ctx }: { widget: DashboardSection; ctx: DashCtx }) {
  if (widget.kind === 'activity') return <ActivityCard title={widget.title ?? null} ctx={ctx} />;
  if (widget.kind === 'holds') return <HoldsCard title={widget.title ?? null} ctx={ctx} />;
  return null;
}

/* The card ------------------------------------------------------------------------------------------------------ */

function Card({
  icon: HeadIcon,
  title,
  side,
  kind,
  children,
}: {
  icon: LucideIcon;
  title: string;
  side?: string | null;
  kind: string;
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
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 9, minHeight: 28, marginBottom: 15 }}>
        <HeadIcon size={21} color={theme.colors.brand} strokeWidth={1.8} />
        <Text
          size={18}
          weight={600}
          tracking={-0.025}
          numberOfLines={1}
          accessibilityRole="header"
          style={{ flex: 1 }}
        >
          {title}
        </Text>
        {side ? (
          <Text size={13} color={theme.colors.mut}>
            {side}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function Quiet({
  icon: QuietIcon,
  text,
  alert = false,
}: {
  icon: LucideIcon;
  text: string;
  alert?: boolean;
}) {
  const theme = useTheme();
  const color = alert ? theme.colors.bad : theme.colors.mut;
  return (
    <View
      accessibilityRole={alert ? 'alert' : undefined}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 8,
        paddingVertical: 10,
        paddingHorizontal: 12,
        borderRadius: 10,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <QuietIcon size={16} color={color} strokeWidth={1.8} />
      <Text size={13} lh={1.4} color={color} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** An outline button, 44 tall; `solid` for the one a sheet or a question leads with. */
function Button({
  label,
  accessibilityLabel,
  hint,
  solid = false,
  busy = false,
  disabled = false,
  onPress,
  testID,
}: {
  label: string;
  accessibilityLabel?: string;
  /** What a screen reader says after the label: that a rehearsed hold's button switches nothing. */
  hint?: string;
  solid?: boolean;
  busy?: boolean;
  disabled?: boolean;
  onPress: () => void;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityHint={hint}
      accessibilityState={{ busy, disabled }}
      disabled={disabled}
      onPress={onPress}
      feedback={solid ? 'fade' : 'wash'}
      ringRadius={10}
      testID={testID}
      style={{
        minHeight: 44,
        paddingHorizontal: 13,
        alignItems: 'center',
        justifyContent: 'center',
        borderRadius: 10,
        borderWidth: 1,
        borderColor: solid ? 'transparent' : theme.colors.line2,
        backgroundColor: solid ? theme.colors.btn : 'transparent',
        opacity: disabled ? 0.5 : 1,
      }}
    >
      <Text size={14} weight={600} numberOfLines={1} color={solid ? theme.colors.btnfg : theme.colors.ink}>
        {label}
      </Text>
    </Touchable>
  );
}

/* Automation activity ------------------------------------------------------------------------------------------- */

const RUN_ICON: Record<DashRunGlyph, LucideIcon> = {
  sunrise: Sunrise as LucideIcon,
  sunset: Sunset as LucideIcon,
  clock: Clock,
  repeat: Repeat,
  start: Power,
  reading: Gauge,
  mode: House,
  people: Users,
  alert: BellRing,
  button: CircleDot,
  program: Zap,
};

/** The automations and the names their lines use, as the Automations tab reads them. */
function useActivityRules(ctx: DashCtx) {
  const here = useHomeRulesHere();
  const { names } = useHomeRuleNames(here);
  const spoken = here !== null && homeRulesSpoken({ major: 2, minor: here.minor });
  const rules = useHomeRules(spoken ? ctx.app : null, { enabled: spoken });
  const o: HomeRulesOptions = useMemo(() => ({ ...ctx.o, names }), [ctx.o, names]);
  return { spoken, rules, o };
}

function ActivityCard({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const theme = useTheme();
  const w = dashRoutinesWords(ctx.o.locale).activity;
  const { spoken, rules, o } = useActivityRules(ctx);
  const [open, setOpen] = useState<DashRunRow | null>(null);
  const view = useMemo(() => (rules.data ? dashActivityView(rules.data.rules, o) : null), [rules.data, o]);
  let body: ReactNode;
  if (!spoken) body = <Quiet icon={Info} text={w.unsupported} />;
  else if (view?.rows.length)
    body = view.rows.map((row, i) => {
      const RowIcon = RUN_ICON[row.glyph];
      return (
        <Touchable
          key={row.key}
          accessibilityRole="button"
          accessibilityLabel={fillWords(w.open, { name: row.name })}
          accessibilityHint={`${row.time}, ${row.line}`}
          onPress={() => setOpen(row)}
          feedback="wash"
          ringRadius={8}
          testID={`dash-run-${row.run}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            minHeight: 60,
            paddingTop: 12,
            paddingBottom: i === view.rows.length - 1 ? 4 : 12,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <RowIcon size={21} color={row.warn ? theme.colors.warn : theme.colors.brand} strokeWidth={1.8} />
          <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
            <Text size={15} weight={600} numberOfLines={1}>
              {row.name}
            </Text>
            <Text
              size={13}
              lh={1.38}
              color={row.warn ? theme.colors.warnText : theme.colors.mut}
              numberOfLines={2}
            >
              {row.line}
            </Text>
          </View>
          <Text size={14} mono tracking={-0.045} color={theme.colors.ink2}>
            {row.time}
          </Text>
          <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.8} />
        </Touchable>
      );
    });
  else if (view) body = <Quiet icon={Activity} text={w.empty} />;
  else if (rules.isError) body = <Quiet icon={CircleAlert} text={w.failed} alert />;
  else body = <Quiet icon={Clock} text={w.loading} />;
  return (
    <Card icon={Activity} title={title ?? w.title} side={view?.today ? w.today : null} kind="activity">
      {body}
      <RunSheet ctx={ctx} o={o} row={open} onClose={() => setOpen(null)} />
    </Card>
  );
}

/** One run: when and how it went, what the automation does, and what this run sent. */
function RunSheet({
  ctx,
  o,
  row,
  onClose,
}: {
  ctx: DashCtx;
  o: HomeRulesOptions;
  row: DashRunRow | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const w = dashRoutinesWords(ctx.o.locale).activity.detail;
  const detail = useDashRunDetail(ctx.app, row ? { rule: row.rule, run: row.run } : null, o);
  const v = detail.view;
  const label = (text: string) => (
    <Text size={11} weight={500} mono uppercase tracking={0.065} color={theme.colors.mut}>
      {text}
    </Text>
  );
  return (
    <Sheet visible={row !== null} onClose={onClose} label={row?.name ?? ''} surface="sf">
      <SheetScrollView
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        {row ? (
          <>
            <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
              {row.name}
            </Text>
            <Text
              size={15}
              weight={600}
              color={(v?.warn ?? row.warn) ? theme.colors.warnText : theme.colors.ink}
            >
              {v?.head ?? `${row.time} · ${row.line}`}
            </Text>
            {v ? (
              <>
                <View style={{ gap: 4 }}>
                  {label(w.says)}
                  <Text size={15} lh={1.55} color={theme.colors.mut}>
                    {v.says}
                  </Text>
                </View>
                <View style={{ gap: 4 }}>
                  {label(w.sent)}
                  {v.sent.length ? (
                    v.sent.map((s, i) => (
                      <View
                        key={`${s.text}|${s.state}`}
                        style={{
                          flexDirection: 'row',
                          justifyContent: 'space-between',
                          gap: 12,
                          paddingVertical: 10,
                          borderTopWidth: i === 0 ? 0 : 1,
                          borderTopColor: theme.colors.line,
                        }}
                      >
                        <Text
                          size={14}
                          color={s.warn ? theme.colors.warnText : theme.colors.ink}
                          style={{ flex: 1 }}
                        >
                          {s.text}
                        </Text>
                        <Text size={14} color={theme.colors.mut}>
                          {s.state}
                        </Text>
                      </View>
                    ))
                  ) : (
                    <Text size={15} color={theme.colors.mut}>
                      {w.nothing}
                    </Text>
                  )}
                </View>
              </>
            ) : detail.failed ? (
              <Quiet icon={CircleAlert} text={w.failed} alert />
            ) : (
              <Text size={15} color={theme.colors.mut} accessibilityLiveRegion="polite">
                {detail.gone ? w.gone : w.loading}
              </Text>
            )}
            <Button label={w.done} solid onPress={onClose} />
          </>
        ) : null}
      </SheetScrollView>
    </Sheet>
  );
}

/* Temporary changes --------------------------------------------------------------------------------------------- */

const HOLD_ICON: Record<DashHoldGlyph, LucideIcon> = {
  light: Lightbulb,
  blind: Blinds,
  climate: Thermometer,
  charging: EvCharger as LucideIcon,
  plug: Plug,
  ventilation: Fan,
  water: Sprout as LucideIcon,
  other: CircleDot,
};

function HoldsCard({ title, ctx }: { title: string | null; ctx: DashCtx }) {
  const theme = useTheme();
  const w = dashRoutinesWords(ctx.o.locale).holds;
  const place = useHomeWorkflowsPlace(useHomeBoxScope());
  const holds = useDashHolds(place, ctx.o);
  const off = ctx.still;
  const [first, ...rest] = holds.rows;
  // Live and rehearsed holds listed together: each rehearsed row says so itself, as one note for the card would also
  // cover the live ones.
  const mixed = holds.rehearsal && holds.rows.some((row) => !row.rehearsal);
  // Home's question shows with the hold it asks about, in place of that hold's buttons; its key is `<row>:<choice>`.
  const asks = (row: DashHoldRow) =>
    holds.ask !== null && (holds.ask.key === `${row.key}:resume` || holds.ask.key === `${row.key}:extend`);
  const note = (row: DashHoldRow) =>
    mixed && row.rehearsal ? (
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 6 }}>
        <Info size={14} color={theme.colors.ok} strokeWidth={1.8} style={{ marginTop: 2 }} />
        <Text size={13} lh={1.38} color={theme.colors.mut} style={{ flex: 1 }}>
          {w.rehearsal}
        </Text>
      </View>
    ) : null;
  const actions = (row: DashHoldRow) => (
    <>
      {row.resume ? (
        <Button
          label={w.resume}
          accessibilityLabel={fillWords(w.resumeOf, { name: row.name })}
          hint={row.rehearsal ? w.rehearsal : undefined}
          busy={holds.busy === `${row.key}:resume`}
          disabled={off || holds.busy !== null}
          onPress={() => row.resume && holds.press(row, row.resume)}
          testID={`dash-hold-resume-${row.key}`}
        />
      ) : null}
      {row.extend ? (
        <Button
          label={w.extend}
          accessibilityLabel={fillWords(w.extendOf, { name: row.name })}
          hint={row.rehearsal ? w.rehearsal : undefined}
          busy={holds.busy === `${row.key}:extend`}
          disabled={off || holds.busy !== null}
          onPress={() => row.extend && holds.press(row, row.extend)}
          testID={`dash-hold-extend-${row.key}`}
        />
      ) : null}
    </>
  );
  const question = (style?: { marginTop: number; marginBottom: number }) =>
    holds.ask ? (
      <View
        accessibilityLabel={holds.ask.text}
        testID={`dash-hold-ask-${holds.ask.key}`}
        style={{
          marginTop: 12,
          padding: 12,
          gap: 10,
          borderRadius: 10,
          backgroundColor: theme.colors.sf2,
          ...style,
        }}
      >
        <Text size={14}>{holds.ask.text}</Text>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          <Button label={holds.ask.confirm} solid disabled={off} onPress={() => void holds.confirm()} />
          <Button label={holds.ask.cancel} onPress={holds.cancel} />
        </View>
      </View>
    ) : null;
  const iconColor = (row: DashHoldRow) => (row.lit ? theme.chart.chart2 : theme.colors.brand);
  let body: ReactNode;
  if (holds.status === 'older') body = <Quiet icon={Info} text={w.unsupported} />;
  else if (first) {
    const FirstIcon = HOLD_ICON[first.glyph];
    body = (
      <>
        <View
          style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}
          testID={`dash-hold-${first.key}`}
        >
          <FirstIcon size={22} color={iconColor(first)} strokeWidth={1.8} />
          <View style={{ flex: 1, minWidth: 0 }}>
            <Text size={15} weight={600} numberOfLines={1}>
              {first.name}
            </Text>
            <Text size={13} lh={1.38} color={theme.colors.mut}>
              {first.line}
            </Text>
            {note(first)}
          </View>
        </View>
        <Text size={29} weight={600} tracking={-0.055} style={{ marginTop: 15 }}>
          {first.until}
        </Text>
        {first.resumes ? (
          <Text size={13} lh={1.38} color={theme.colors.mut}>
            {first.resumes}
          </Text>
        ) : null}
        {asks(first) ? (
          question()
        ) : first.resume || first.extend ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10, paddingTop: 14 }}>
            {actions(first)}
          </View>
        ) : null}
        {rest.length ? (
          <View style={{ marginTop: 10, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            {rest.map((row, i) => {
              const RowIcon = HOLD_ICON[row.glyph];
              return (
                <Fragment key={row.key}>
                  <View
                    testID={`dash-hold-${row.key}`}
                    style={{
                      flexDirection: 'row',
                      alignItems: 'center',
                      gap: 12,
                      minHeight: 60,
                      paddingVertical: 12,
                      borderTopWidth: i === 0 ? 0 : 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <RowIcon size={21} color={iconColor(row)} strokeWidth={1.8} />
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text size={15} weight={600} numberOfLines={1}>
                        {row.name}
                      </Text>
                      <Text size={13} lh={1.38} color={theme.colors.mut}>
                        {`${row.line} · ${row.until}`}
                      </Text>
                      {note(row)}
                    </View>
                    {!asks(row) && (row.resume || row.extend) ? (
                      <View style={{ gap: 8 }}>{actions(row)}</View>
                    ) : null}
                  </View>
                  {asks(row)
                    ? question({ marginTop: 0, marginBottom: i === rest.length - 1 ? 0 : 12 })
                    : null}
                </Fragment>
              );
            })}
          </View>
        ) : null}
      </>
    );
  } else if (holds.status === 'failed') body = <Quiet icon={CircleAlert} text={w.failed} alert />;
  else if (holds.status === 'loading') body = <Quiet icon={Clock} text={w.loading} />;
  else
    body = (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 60, paddingTop: 12 }}>
        <CircleCheck size={21} color={theme.colors.ok} strokeWidth={1.8} />
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={15} weight={600}>
            {w.none}
          </Text>
          <Text size={13} lh={1.38} color={theme.colors.mut}>
            {w.noneLine}
          </Text>
        </View>
      </View>
    );
  return (
    <Card icon={Timer as LucideIcon} title={title ?? w.title} kind="holds">
      {body}
      {holds.notice ? (
        <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite" style={{ marginTop: 8 }}>
          {holds.notice}
        </Text>
      ) : null}
      {holds.rehearsal && !mixed ? (
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 7,
            marginTop: 14,
            paddingTop: 12,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Info size={16} color={theme.colors.ok} strokeWidth={1.8} />
          <Text size={13} color={theme.colors.mut} style={{ flex: 1 }}>
            {w.rehearsal}
          </Text>
        </View>
      ) : null}
    </Card>
  );
}
