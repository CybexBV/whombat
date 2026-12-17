/**
 * The frame every screen of the move from Home Assistant has on the phone (MigratePage.tsx, MigrateRun.tsx): what each is
 * given, the app's bar with Back and Later, what scrolls, the foot with the step's one button, and the kicker and title;
 * a step's frame and a row's glyph, as the steps share them.
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  type HomeMigrateFlowStep,
  type HomeMigrateWords,
  homeMigratePrevStep,
  homeMigrateProblemText,
  homeMigrateStepsView,
  type MigrationStep,
} from '@whombat/client/home-box-app';
import { useHomeMigrationSet } from '@whombat/client/home-box-app/react';
import type { ReactNode } from 'react';
import { ScrollView, View } from 'react-native';
import { toasts } from '../data/toast';
import { HOME_SIDE } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { BackBar, Screen } from '../ui/headers';
import type { LucideIcon } from '../ui/icons';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';
import type { HomeBoxHere } from './here';
import { HaMark } from './migrateParts';

/** What every step and screen of the move is given. */
export interface MoveCtx {
  here: HomeBoxHere;
  home: string;
  o: HomeViewOptions;
  w: HomeMigrateWords;
  /** What the bar says to leave the page (the page it was opened from). */
  back: string;
  /** Leaves the page: Later, or Back on the first step. */
  leave: () => void;
  /** Sort it out, Home's AI answering the move's questions, is a step here (owners and admins, Home API 2.14). */
  sort?: boolean;
  /**
   * The move is past Sort it out's place (Shadow, or choosing): where it stands, for Back. Sort it out then shows
   * without the move's steps and leads back there.
   */
  after?: string;
  /** A different previous page within the wizard, with the step bars still shown. */
  stepBackLabel?: string;
  /** A readiness check is a return visit, independent of the current migration step. */
  returnToStatus?: () => void;
}

/**
 * The move's page: the bar (Back, by the previous step's name or the page it came from, and Later at the right on the
 * steps), what scrolls, and the foot with the step's note and its one button, full width at the bottom.
 */
export function MoveFrame({
  ctx,
  backLabel,
  onBack,
  later = false,
  foot,
  children,
  testID,
}: {
  ctx: MoveCtx;
  backLabel?: string;
  onBack: () => void;
  /** Later at the right of the bar: the four steps. */
  later?: boolean;
  foot?: ReactNode;
  children: ReactNode;
  testID?: string;
}) {
  const theme = useTheme();
  const bottomRoom = useBottomRoom();
  return (
    <Screen>
      <BackBar
        label={backLabel ?? ctx.back}
        onPress={onBack}
        right={
          later ? (
            <Touchable
              onPress={ctx.leave}
              feedback="fade"
              ringRadius={10}
              accessibilityRole="button"
              accessibilityLabel={ctx.w.later}
              accessibilityHint={ctx.w.laterNote}
              testID="home-migrate-later"
              style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 4, justifyContent: 'center' }}
            >
              <Text size={17} color={theme.colors.brand}>
                {ctx.w.later}
              </Text>
            </Touchable>
          ) : undefined
        }
      />
      <ScrollView
        style={{ flex: 1 }}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: HOME_SIDE,
          paddingTop: 6,
          paddingBottom: foot ? 20 : 28 + bottomRoom,
          gap: 14,
        }}
        testID={testID}
      >
        {children}
      </ScrollView>
      {foot ? (
        <View
          style={{
            paddingHorizontal: HOME_SIDE,
            paddingTop: 12,
            paddingBottom: 12 + bottomRoom,
            gap: 10,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
            backgroundColor: theme.colors.bg,
          }}
        >
          {foot}
        </View>
      ) : null}
    </Screen>
  );
}

/** The small Home Assistant line over every screen's title: its mark and “Migrate from Home Assistant”. */
export function Kicker({ w }: { w: HomeMigrateWords }) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
      <HaMark size={14} />
      <Text size={11.5} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut}>
        {w.kick}
      </Text>
    </View>
  );
}

/** A screen's title and the line under it. */
export function MoveTitle({ title, lead }: { title: string; lead?: string | null }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 6 }}>
      <Text size={25} weight={700} lh={1.2} tracking={-0.02} accessibilityRole="header">
        {title}
      </Text>
      {lead ? (
        <Text size={15} lh={1.5} color={theme.colors.ink2}>
          {lead}
        </Text>
      ) : null}
    </View>
  );
}

/** A step's head: the kicker, its title and lead, and “Step 2 of 4 · Bring in” over its bars (five with Sort it out). */
export function StepHead({
  ctx,
  step,
  title,
  lead,
}: {
  ctx: MoveCtx;
  step: HomeMigrateFlowStep;
  title: string;
  lead?: string | null;
}) {
  const v = homeMigrateStepsView(step, ctx.o, !!ctx.sort);
  return (
    <View style={{ gap: 12 }}>
      <Kicker w={ctx.w} />
      <MoveTitle title={title} lead={lead} />
      {ctx.after ? null : <StepBars v={v} />}
    </View>
  );
}

function StepBars({ v }: { v: ReturnType<typeof homeMigrateStepsView> }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 7, marginTop: 2 }} accessible accessibilityLabel={`${v.stepOf}: ${v.now}`}>
      <Text size={13} color={theme.colors.mut}>
        {`${v.stepOf} · `}
        <Text size={13} weight={600} color={theme.colors.ink}>
          {v.now}
        </Text>
      </Text>
      <View style={{ flexDirection: 'row', gap: 5 }}>
        {v.steps.map((s) => (
          <View
            key={s.step}
            style={{
              flex: 1,
              height: 4,
              borderRadius: 2,
              backgroundColor:
                s.state === 'done'
                  ? theme.colors.ok
                  : s.state === 'now'
                    ? theme.colors.ink
                    : theme.colors.line2,
            }}
          />
        ))}
      </View>
    </View>
  );
}

/** The foot's quiet line over the step's button. */
export function FootNote({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <Text size={13} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
      {text}
    </Text>
  );
}

/** A step's frame: Back to the step before (on the first, out of the page), Later, and the foot. */
export function StepFrame({
  ctx,
  step,
  foot,
  onBack,
  children,
}: {
  ctx: MoveCtx;
  step: MigrationStep;
  foot: ReactNode;
  /** Back goes elsewhere than the Home box's step before: Rooms and devices back to Sort it out. */
  onBack?: () => void;
  children: ReactNode;
}) {
  const set = useHomeMigrationSet(ctx.here.app);
  const prev = homeMigratePrevStep(step);
  const back = () => {
    if (ctx.returnToStatus) return ctx.returnToStatus();
    if (onBack) return onBack();
    if (!prev) return ctx.leave();
    if (set.isPending) return;
    set.mutate({ do: 'step', step: prev }, { onError: (e) => toasts.show(homeMigrateProblemText(e, ctx.o)) });
  };
  return (
    <MoveFrame
      ctx={ctx}
      backLabel={
        ctx.stepBackLabel ?? ctx.after ?? (onBack ? ctx.w.steps.sort : prev ? ctx.w.steps[prev] : ctx.back)
      }
      onBack={back}
      later
      foot={foot}
      testID={`home-migrate-step-${step}`}
    >
      {children}
    </MoveFrame>
  );
}

/** A row's glyph: its icon on a small tile, amber for what needs a look and green for what went well. */
export function RowGlyph({ icon: Icon, tone }: { icon: LucideIcon; tone: 'ok' | 'warn' | null }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 30,
        height: 30,
        borderRadius: 8,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor:
          tone === 'warn'
            ? tint(theme.colors.warn, 0.13)
            : tone === 'ok'
              ? tint(theme.colors.ok, 0.13)
              : theme.colors.sf2,
      }}
    >
      <Icon
        size={16}
        color={
          tone === 'warn' ? theme.colors.warnText : tone === 'ok' ? theme.colors.okText : theme.colors.ink2
        }
        strokeWidth={1.75}
      />
    </View>
  );
}
