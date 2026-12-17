/**
 * Step 3 of Migrate from Home Assistant on the phone: Take over, one button. Control first, then each room's routines,
 * then the energy manager, each row saying how it went; a row that needs a look doesn't undo the others, and the button
 * becomes Take over the rest. Once Home runs the home, each room has Hand back, Take over the rest takes back what
 * isn't Home's now, and Hand back everything asks once, in a sheet. An admin reads that control is the owner's, in
 * place of every Take over.
 */
import {
  type HomeMoveTakeRow,
  homeMoveHandBackView,
  homeMoveHead,
  homeMoveRunsRest,
  homeMoveRunsView,
  homeMoveShowsRuns,
  homeMoveTakeButton,
  homeMoveTakeOverView,
  homeMoveTakeRows,
} from '@whombat/client/home-box-app';
import { useHomeMoveReach, useHomeMoveTakeOver, useHomeRules } from '@whombat/client/home-box-app/react';
import { type ReactNode, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { HomeCard } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ArrowRight, Check, ChevronDown, Lock, RefreshCw, TriangleAlert, Undo2 } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { MoveFrame } from './moveFrame';
import { HaMark, MoveCard, type MoveCtx, MoveHead, MoveRow } from './moveParts';

type TakeOver = ReturnType<typeof useHomeMoveTakeOver>;
type Rules = NonNullable<ReturnType<typeof useHomeRules>['data']>['rules'];

export function TakeOverScreen({ ctx }: { ctx: MoveCtx }) {
  const take = useHomeMoveTakeOver(ctx.here.app);
  const rules = useHomeRules(ctx.here.app).data?.rules ?? [];
  // While a run goes, or a row of it needs a look, Take over's own rows show it; else the Home box's word decides.
  if (homeMoveShowsRuns(ctx.m, take.marks, take.running)) return <Runs ctx={ctx} take={take} rules={rules} />;
  return <Take ctx={ctx} take={take} rules={rules} />;
}

function Take({ ctx, take, rules }: { ctx: MoveCtx; take: TakeOver; rules: Rules }) {
  const { home, o, w, m: mig } = ctx;
  const theme = useTheme();
  const [open, setOpen] = useState<string | null>(null);
  const view = homeMoveTakeOverView(mig, home, ctx.role, ctx.owner, o);
  const rows = homeMoveTakeRows(mig, rules, take.marks, 'take', o);
  const button = homeMoveTakeButton(rows, take.running, o);
  const note = take.running ? button.stayOpen : button.note;
  return (
    <MoveFrame
      w={w}
      // While it runs there is no Back or Later: leaving stops after the row it is on.
      bar={
        take.running
          ? null
          : { back: w.steps.bringIn, onBack: () => ctx.go({ step: 'brought_in' }), later: ctx.later }
      }
      testID="home-move-take-over"
      foot={
        <>
          {note ? (
            <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ textAlign: 'center' }}>
              {note}
            </Text>
          ) : null}
          {view.onlyOwner ? (
            <OwnerOnly text={view.onlyOwner} />
          ) : (
            <Button label={button.label} size="lg" busy={button.busy} onPress={() => void take.run()} />
          )}
        </>
      }
    >
      <MoveHead head={homeMoveHead(3, o)} kick={w.kick} title={view.title} sub={view.sub} lead={view.lead} />
      <MoveCard icon="home" title={view.what} sub={view.whatSub} testID="home-move-take-rows">
        {rows.map((r, i) => (
          <TakeRow
            key={r.key}
            row={r}
            first={i === 0}
            ctx={ctx}
            open={open === r.key}
            onOpen={() => setOpen((k) => (k === r.key ? null : r.key))}
            below={
              r.show === 'look' && r.retry && !take.running && !view.onlyOwner ? (
                <Button
                  label={w.tryAgain}
                  variant="secondary"
                  icon={RefreshCw}
                  accessibilityLabel={`${w.tryAgain}: ${r.name}`}
                  onPress={() => void take.retry(r.key)}
                  style={{ alignSelf: 'flex-start', paddingHorizontal: 14 }}
                />
              ) : null
            }
          />
        ))}
      </MoveCard>
      {view.stays ? (
        <MoveCard icon="ha" title={view.stays.title} testID="home-move-stays">
          <MoveRow first title={view.stays.row} line={view.stays.line} />
        </MoveCard>
      ) : null}
    </MoveFrame>
  );
}

/** In place of a Take over button, for an admin: only the owner takes control over. */
function OwnerOnly({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      testID="home-move-owner-only"
      style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44 }}
    >
      <Lock size={16} color={theme.colors.mut} strokeWidth={1.75} />
      <Text size={13.5} weight={600} lh={1.45} color={theme.colors.ink2} style={{ flexShrink: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/** A row's circle: its number before the run, a check once done, a spinner while it switches, amber when it needs a look. */
function Circle({ r }: { r: HomeMoveTakeRow }) {
  const theme = useTheme();
  const warn = r.show === 'look' || r.show === 'not_back';
  const done = r.show === 'done' || r.show === 'runs' || r.show === 'handing';
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: 26,
        height: 26,
        marginTop: 1,
        borderRadius: 13,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: done ? theme.colors.ok : warn ? tint(theme.colors.warn, 0.13) : 'transparent',
        borderWidth: done ? 0 : 1.5,
        borderColor: warn ? tint(theme.colors.warn, 0.5) : theme.colors.line2,
      }}
    >
      {done ? (
        <Check size={14} color={theme.colors.btnfg} strokeWidth={2.5} />
      ) : warn ? (
        <TriangleAlert size={13} color={theme.colors.warnText} strokeWidth={2} />
      ) : r.show === 'handed' ? (
        <Undo2 size={13} color={theme.colors.ink2} strokeWidth={2} />
      ) : r.show === 'switching' ? (
        <ActivityIndicator size="small" color={theme.colors.mut} style={{ transform: [{ scale: 0.6 }] }} />
      ) : (
        <Text size={11.5} mono color={theme.colors.ink2}>
          {String(r.n)}
        </Text>
      )}
    </View>
  );
}

/** One step of Take over: its circle, its name and line, what stands at its right, and what goes over when opened. */
function TakeRow({
  row: r,
  first,
  ctx,
  open = false,
  onOpen,
  right,
  below,
}: {
  row: HomeMoveTakeRow;
  first: boolean;
  ctx: MoveCtx;
  open?: boolean;
  onOpen?: () => void;
  right?: ReactNode;
  below?: ReactNode;
}) {
  const { w } = ctx;
  const theme = useTheme();
  const warn = r.show === 'look' || r.show === 'not_back';
  const wait = r.show === 'waiting' || r.show === 'energy_waits';
  const state = (text: string, ok = false, busy = false) => (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      {busy ? <ActivityIndicator size="small" color={theme.colors.mut} /> : null}
      {ok ? <Check size={14} color={theme.colors.okText} strokeWidth={2.25} /> : null}
      <Text size={13} weight={ok ? 600 : 400} color={ok ? theme.colors.okText : theme.colors.mut}>
        {text}
      </Text>
    </View>
  );
  const side =
    right ??
    (r.show === 'ready' && r.pairs.length && onOpen ? (
      <Touchable
        onPress={onOpen}
        feedback="wash"
        ringRadius={9}
        accessibilityRole="button"
        accessibilityLabel={`${w.takeOver.show}: ${r.name}`}
        accessibilityState={{ expanded: open }}
        style={{ minWidth: 44, minHeight: 44, alignItems: 'center', justifyContent: 'center' }}
      >
        <ChevronDown
          size={18}
          color={theme.colors.mut}
          strokeWidth={2}
          style={open ? { transform: [{ rotate: '180deg' }] } : undefined}
        />
      </Touchable>
    ) : r.show === 'done' ? (
      state(w.takeOver.done, true)
    ) : r.show === 'switching' ? (
      state(w.takeOver.switching)
    ) : wait ? (
      state(w.takeOver.waiting)
    ) : r.show === 'handing' ? (
      state(w.takeOver.handing, false, true)
    ) : null);
  return (
    <View
      testID={`home-move-take-${r.key}-${r.show}`}
      style={{
        paddingHorizontal: 16,
        paddingVertical: 11,
        minHeight: 58,
        gap: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
        backgroundColor: open ? theme.colors.sel : 'transparent',
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ alignSelf: 'flex-start' }}>
          <Circle r={r} />
        </View>
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={14.5} weight={600} color={wait ? theme.colors.mut : theme.colors.ink}>
            {r.name}
          </Text>
          <Text size={13} lh={1.45} color={warn ? theme.colors.warnText : theme.colors.mut}>
            {r.line}
          </Text>
        </View>
        {side}
      </View>
      {below ? <View style={{ paddingLeft: 38 }}>{below}</View> : null}
      {open && r.pairs.length ? (
        <View style={{ gap: 8 }}>
          {r.pairs.map((p) => (
            <View
              key={p.key}
              style={{
                gap: 6,
                padding: 12,
                borderRadius: 12,
                borderWidth: 1,
                borderColor: theme.colors.line,
                backgroundColor: theme.colors.sf,
              }}
            >
              <View style={{ gap: 1 }}>
                <Text size={13.5} weight={600}>
                  {p.ha}
                </Text>
                <Text size={12} mono color={theme.colors.mut}>
                  {p.entity}
                </Text>
                <Text size={12.5} color={theme.colors.mut}>
                  {w.takeOver.goesOff}
                </Text>
              </View>
              <ArrowRight size={16} color={theme.colors.mut} strokeWidth={1.75} />
              <View style={{ gap: 1 }}>
                <Text size={13.5} weight={600}>
                  {p.name}
                </Text>
                <Text size={13} lh={1.45} color={theme.colors.ink2}>
                  {p.says}
                </Text>
              </View>
            </View>
          ))}
        </View>
      ) : null}
    </View>
  );
}

/** Home runs the home: each room with Hand back, what still needs Home Assistant, and Hand back everything. */
function Runs({ ctx, take, rules }: { ctx: MoveCtx; take: TakeOver; rules: Rules }) {
  const { here, home, o, w, m: mig } = ctx;
  const theme = useTheme();
  const [asking, setAsking] = useState(false);
  const reach = useHomeMoveReach(here.app).data;
  const view = homeMoveRunsView(mig, home, (reach?.devices ?? 0) + (reach?.cloud ?? 0), o);
  const rows = homeMoveTakeRows(mig, rules, take.marks, 'runs', o);
  const rest = homeMoveRunsRest(rows, ctx.role, ctx.owner, o);
  return (
    <MoveFrame w={w} bar={{ back: ctx.from, onBack: ctx.later, later: null }} testID="home-move-runs">
      <MoveHead kick={w.kick} title={view.title} sub={view.sub} />
      <MoveCard icon="check" tone="ok" title={view.runs} sub={view.runsSub} testID="home-move-runs-rows">
        {rows.map((r, i) => (
          <TakeRow
            key={r.key}
            row={r}
            first={i === 0}
            ctx={ctx}
            right={
              r.show === 'runs' && r.stage.stage !== 'control' ? (
                <Button
                  label={w.takeOver.handBack}
                  variant="secondary"
                  icon={Undo2}
                  disabled={take.handBack.isPending}
                  accessibilityLabel={`${w.takeOver.handBack}: ${r.name}`}
                  onPress={() => take.handBack.mutate(r.key, { onError: ctx.fail })}
                  style={{ paddingHorizontal: 14 }}
                />
              ) : null
            }
          />
        ))}
      </MoveCard>
      {rest ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 14 }} testID="home-move-rest">
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {rest.line}
            </Text>
            {rest.take ? (
              <Button label={rest.take} onPress={() => void take.run()} />
            ) : rest.onlyOwner ? (
              <OwnerOnly text={rest.onlyOwner} />
            ) : null}
          </View>
        </HomeCard>
      ) : null}
      <HomeCard>
        <View style={{ padding: 16, gap: 14 }} testID="home-move-still">
          <View style={{ flexDirection: 'row', gap: 12 }}>
            <View
              style={{
                width: 36,
                height: 36,
                borderRadius: 10,
                backgroundColor: theme.colors.sf2,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <HaMark size={20} />
            </View>
            <View style={{ flex: 1, gap: 2 }}>
              <Text size={14.5} weight={600}>
                {view.still.title}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {view.still.line}
              </Text>
            </View>
          </View>
          <Button
            label={w.open}
            variant="secondary"
            accessibilityLabel={`${w.open}: ${view.still.title}`}
            onPress={() => ctx.go({ status: true })}
          />
        </View>
      </HomeCard>
      <HomeCard>
        <View style={{ padding: 16, gap: 14 }}>
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {view.everything.line}
          </Text>
          <Button
            label={view.everything.label}
            variant="secondary"
            icon={Undo2}
            onPress={() => setAsking(true)}
          />
        </View>
      </HomeCard>
      <HandBackAll ctx={ctx} take={take} visible={asking} onClose={() => setAsking(false)} />
    </MoveFrame>
  );
}

/** Hand back everything, asked once: the rooms, the energy manager and control, each with where it goes. */
function HandBackAll({
  ctx,
  take,
  visible,
  onClose,
}: {
  ctx: MoveCtx;
  take: TakeOver;
  visible: boolean;
  onClose: () => void;
}) {
  const theme = useTheme();
  const view = homeMoveHandBackView(ctx.m, ctx.o);
  const busy = take.handBackAll.isPending;
  return (
    <Sheet visible={visible} onClose={busy ? () => {} : onClose} label={view.title} surface="sf">
      <SheetScrollView>
        <View
          style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 14 }}
          testID="home-move-hand-back-sheet"
        >
          <Text size={21} weight={700} lh={1.3} tracking={-0.01} accessibilityRole="header">
            {view.title}
          </Text>
          <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
            {view.text}
          </Text>
          <View
            style={{ borderWidth: 1, borderColor: theme.colors.line, borderRadius: 12, overflow: 'hidden' }}
          >
            {view.rows.map((r, i) => (
              <View
                key={r.key}
                accessible
                accessibilityLabel={`${r.title}: ${r.to}`}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  gap: 10,
                  minHeight: 44,
                  paddingHorizontal: 14,
                  paddingVertical: 8,
                  borderTopWidth: i === 0 ? 0 : 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                <Text size={14.5} weight={600} style={{ flex: 1 }}>
                  {r.title}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {r.to}
                </Text>
              </View>
            ))}
          </View>
          <Button
            label={view.submit}
            size="lg"
            busy={busy}
            accessibilityLabel={`${view.submit}: ${view.title}`}
            onPress={() => take.handBackAll.mutate(undefined, { onSuccess: onClose, onError: ctx.fail })}
          />
          <Button label={view.cancel} variant="secondary" size="lg" disabled={busy} onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
