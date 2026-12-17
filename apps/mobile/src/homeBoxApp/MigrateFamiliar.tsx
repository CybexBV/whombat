/**
 * The familiar move-in from Home Assistant on the phone (Home API 2.22, `docs/contracts/home-move-in.md`): right after
 * Bring in, each person's start screen made again from the dashboard they opened first in Home Assistant (as it was,
 * improved by Home's AI after its own consent step, or fresh), opened at once before the longer check of rooms and
 * devices; Shadow on a current Home box, which only pauses control (no score, nothing to wait for); and the two links
 * every later screen of the move has: the start screens and what still needs Home Assistant. What each says is the
 * shared `@whombat/client/home-box-app`'s, as on the web; the phone's own lines are its catalog's.
 */
import {
  fillWords,
  type HomeMoveInLayout,
  type HomeMoveInNotCopiedView,
  type HomeMoveInStartsResult,
  homeMigrateStopped,
  homeMoveAiOffer,
  homeMoveInNotCopiedForAsk,
  homeMoveInStartsDone,
  homeMoveInStartsView,
  homeMoveInWords,
  type Migration,
} from '@whombat/client/home-box-app';
import {
  useHomeDashboard,
  useHomeMoveAi,
  useHomeMoveAiProposals,
  useHomeMoveInStarts,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import { useMobileT } from '../i18n';
import { ErrorLine } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { HomeCard, HomeCardHead, HomeLinkRow, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import {
  ArrowLeftRight,
  Check,
  ChevronDown,
  ChevronUp,
  LayoutGrid,
  ListChecks,
  ShieldCheck,
  Sparkle,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { switchColors } from '../ui/switchColors';
import { Touchable } from '../ui/Touchable';
import { StartCompatibility } from './MigrateStatus';
import { MoveAsk } from './MoveQuestion';
import { Kicker, type MoveCtx, MoveFrame, MoveTitle } from './migrateFrame';
import { MoveChip } from './migrateParts';

/* The start screens ----------------------------------------------------------------------------------------------- */

/**
 * Your start screens: how Home should look, the dashboard Home opens on for the asker (Home Assistant's recommendation,
 * or one they pick, also when it recommends none), the household's starts only on their explicit yes, their own copy
 * only theirs unless they share it, and one for a wall tablet. Copy makes each once; then Home offers to open the start
 * at once, and the check of rooms and devices can wait.
 */
export function StartsScreen({
  ctx,
  backLabel,
  onBack,
  onReview,
  onImprove,
  restart = false,
}: {
  restart?: boolean;
  ctx: MoveCtx;
  backLabel: string;
  onBack: () => void;
  /** On to the check of rooms and devices, or back to where the move stands. */
  onReview: () => void;
  /** The AI move's consent step, with only dashboards ticked to begin with. */
  onImprove: () => void;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const { t, tp } = useMobileT();
  const mw = homeMoveInWords(o.locale);
  const starts = useHomeMoveInStarts(here.app, true, restart);
  const [picking, setPicking] = useState(false);
  const { plan, choices, choose, run } = starts;
  const view = plan ? homeMoveInStartsView(plan, choices, o) : null;
  const ha = starts.ha.data;
  const copying = choices.layout !== 'fresh';

  if (run.data && plan)
    return (
      <StartsDone
        ctx={ctx}
        result={run.data}
        names={starts.names}
        ai={plan.ai}
        backLabel={backLabel}
        onBack={onBack}
        onReview={onReview}
        onImprove={onImprove}
      />
    );

  const next = () => {
    if (!plan) return onReview();
    if (plan.steps.length > 0) return run.mutate();
    return plan.ai ? onImprove() : onReview();
  };
  const label = run.isPending
    ? starts.copying
      ? fillWords(mw.starts.copying, { name: starts.copying.title })
      : mw.starts.title
    : (view?.submit ?? mw.starts.submitFresh);
  // The dashboard Home recommends for the asker, marked in the list a person picks another from.
  const recommended = ha?.recommended?.yours ?? ha?.recommended?.home ?? null;
  const chosenPath = choices.dashboard ?? plan?.yours?.path ?? '';
  // Their own copy, made apart from the household's: only theirs unless they share it.
  const ownCopy = plan?.steps.some(
    (s) => s.kind === 'bring_in' && s.for === 'yours' && s.input.startFor !== 'matched',
  );

  return (
    <MoveFrame
      ctx={ctx}
      backLabel={backLabel}
      onBack={onBack}
      testID="home-move-in-starts"
      foot={
        view ? (
          <Button label={label} size="lg" busy={run.isPending} disabled={!plan} onPress={next} />
        ) : (
          <Button label={mw.starts.submitFresh} size="lg" variant="secondary" onPress={onReview} />
        )
      }
    >
      <View style={{ gap: 12 }}>
        <Kicker w={ctx.w} />
        <MoveTitle title={mw.starts.title} lead={mw.starts.lead} />
      </View>
      {!view ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 12 }}>
            {starts.ha.isError || starts.mine.isError ? (
              <>
                <Text size={14} lh={1.5} color={theme.colors.warnText}>
                  {t('homeMoveIn.starts.failed')}
                </Text>
                <Button
                  label={t('homeMoveIn.tryAgain')}
                  variant="secondary"
                  onPress={() => {
                    void starts.ha.refetch();
                    void starts.mine.refetch();
                  }}
                />
              </>
            ) : (
              <MoveChip tone="plain" text={t('homeMoveIn.starts.reading')} busy />
            )}
          </View>
        </HomeCard>
      ) : (
        <>
          <View style={{ gap: 8 }}>
            <Text size={13} weight={500} color={theme.colors.ink2}>
              {view.layoutTitle}
            </Text>
            <RadioCards<HomeMoveInLayout>
              label={view.layoutTitle}
              value={choices.layout}
              disabled={run.isPending}
              onChange={(layout) => choose({ layout })}
              options={view.layouts.map((l) => ({
                value: l.layout,
                title: l.label,
                line: l.line,
                tag: l.layout === 'familiar' ? t('homeMoveIn.starts.recommended') : null,
              }))}
            />
          </View>
          {copying ? (
            <HomeCard>
              <HomeCardHead
                icon={LayoutGrid}
                title={view.yours?.label ?? mw.starts.yours}
                sub={view.yours ? undefined : view.yoursNone}
              />
              {view.yours ? (
                <View
                  style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}
                  testID="home-move-in-yours"
                >
                  <Text size={17} weight={600}>
                    {view.yours.name}
                  </Text>
                  {view.yours.line ? (
                    <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                      {view.yours.line}
                    </Text>
                  ) : null}
                </View>
              ) : null}
              <View
                style={{
                  padding: 12,
                  paddingHorizontal: 16,
                  gap: 10,
                  borderTopWidth: 1,
                  borderTopColor: theme.colors.line,
                }}
              >
                {ha && ha.dashboards.length > 0 ? (
                  <HomeSmallButton
                    label={picking ? t('homeMoveIn.starts.pickDone') : t('homeMoveIn.starts.another')}
                    ghost
                    disabled={run.isPending}
                    onPress={() => setPicking(!picking)}
                  />
                ) : (
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {t('homeMoveIn.starts.noDashboards')}
                  </Text>
                )}
                {picking && ha ? (
                  <View style={{ gap: 8 }} testID="home-move-in-pick">
                    <Text size={13} weight={500} color={theme.colors.ink2}>
                      {t('homeMoveIn.starts.pickTitle')}
                    </Text>
                    <RadioCards<string>
                      label={t('homeMoveIn.starts.pickTitle')}
                      value={chosenPath}
                      disabled={run.isPending}
                      onChange={(path) => {
                        // A start picked by hand: the tablet may not be the same dashboard.
                        choose({ dashboard: path, tablet: null });
                        setPicking(false);
                      }}
                      options={ha.dashboards.map((d) => ({
                        value: d.path,
                        title: d.title,
                        line: tp('homeMoveIn.starts.pages', d.views),
                        tag: d.path === recommended ? t('homeMoveIn.starts.recommended') : null,
                      }))}
                    />
                  </View>
                ) : null}
              </View>
            </HomeCard>
          ) : null}
          {view.household || ownCopy || choices.shareYours ? (
            <HomeCard>
              {view.household ? (
                <ToggleRow
                  title={view.household.title}
                  line={view.household.line}
                  on={view.household.on}
                  disabled={run.isPending}
                  onChange={(household) => choose({ household })}
                  testID="home-move-in-household"
                />
              ) : null}
              {ownCopy || choices.shareYours ? (
                <ToggleRow
                  title={t('homeMoveIn.starts.shareYours')}
                  line={t('homeMoveIn.starts.shareYoursLine')}
                  on={choices.shareYours}
                  disabled={run.isPending}
                  onChange={(shareYours) => choose({ shareYours })}
                  first={!view.household}
                  testID="home-move-in-share"
                />
              ) : null}
              {view.privateNote ? (
                <Text
                  size={13}
                  lh={1.45}
                  color={theme.colors.mut}
                  style={{ paddingHorizontal: 16, paddingBottom: 14 }}
                >
                  {view.privateNote}
                </Text>
              ) : null}
            </HomeCard>
          ) : null}
          {view.tablet ? (
            <View style={{ gap: 8 }}>
              <Text size={13} weight={500} color={theme.colors.ink2}>
                {view.tablet.title}
              </Text>
              <Text size={13} lh={1.45} color={theme.colors.mut}>
                {view.tablet.line}
              </Text>
              <RadioCards<string>
                label={view.tablet.title}
                value={choices.tablet ?? ''}
                disabled={run.isPending}
                onChange={(path) => choose({ tablet: path || null })}
                options={[
                  { value: '', title: view.tablet.none },
                  ...view.tablet.options.map((o) => ({ value: o.path, title: o.title })),
                ]}
              />
            </View>
          ) : null}
          {view.rows.length > 0 ? (
            <HomeCard>
              <HomeCardHead title={t('homeMoveIn.starts.copies')} />
              {view.rows.map((r) => (
                <View
                  key={r.path}
                  accessible
                  accessibilityLabel={[r.name, r.who, r.start].join(', ')}
                  testID={`home-move-in-copy-${r.path}`}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 12,
                    gap: 3,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <Text size={14.5} weight={600} style={{ flex: 1 }}>
                      {r.name}
                    </Text>
                    <MoveChip tone="plain" text={r.who} />
                  </View>
                  <Text size={13} lh={1.45} color={theme.colors.mut}>
                    {r.start}
                  </Text>
                </View>
              ))}
            </HomeCard>
          ) : null}
          {[...view.skipped, view.nothing, view.aiNext].filter(Boolean).map((line) => (
            <Text key={line} size={13.5} lh={1.5} color={theme.colors.ink2}>
              {line}
            </Text>
          ))}
          {run.isError ? <ErrorLine text={t('homeMoveIn.starts.copyFailed')} /> : null}
        </>
      )}
    </MoveFrame>
  );
}

/** A switch with its title and line: explicit choices that start off. */
function ToggleRow({
  title,
  line,
  on,
  disabled,
  onChange,
  first = true,
  testID,
}: {
  title: string;
  line: string;
  on: boolean;
  disabled: boolean;
  onChange: (on: boolean) => void;
  first?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 12,
        padding: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {line}
        </Text>
      </View>
      <Switch
        testID={testID}
        style={{ minHeight: 44 }}
        accessibilityLabel={title}
        value={on}
        disabled={disabled}
        onValueChange={onChange}
        {...switchColors(theme, on)}
      />
    </View>
  );
}

/**
 * After copying: how many, what didn't come over (each copy folded, opened for each part and why), and the start to
 * open now, before any longer check. Help to make it more like the old one goes from its shape and the reasons alone,
 * and Improve goes on to the AI's consent step.
 */
function StartsDone({
  ctx,
  result,
  names,
  ai,
  backLabel,
  onBack,
  onReview,
  onImprove,
}: {
  ctx: MoveCtx;
  result: HomeMoveInStartsResult;
  names: Readonly<Record<string, string>>;
  ai: boolean;
  backLabel: string;
  onBack: () => void;
  onReview: () => void;
  onImprove: () => void;
}) {
  const { here, o } = ctx;
  const theme = useTheme();
  const { t } = useMobileT();
  const navigation = useAppNavigation();
  const mw = homeMoveInWords(o.locale);
  const done = homeMoveInStartsDone(result, names, o);
  const start = result.start === undefined ? result.before : result.start;
  // The copy to open: the asker's start, else the first one made.
  const copy =
    result.copied.find((c) => c.out.dashboard.id === start) ?? (start ? null : (result.copied[0] ?? null));
  const openId = start ?? copy?.out.dashboard.id ?? null;
  const openName = openId ? (names[openId] ?? copy?.out.dashboard.name ?? '') : '';
  const read = useHomeDashboard(here.app, copy?.out.dashboard.id ?? null, !!copy);
  const open = () =>
    openId &&
    navigation.navigate('HomeBoxDashboard', { box: here.box, dashboard: openId, back: mw.starts.title });
  return (
    <MoveFrame
      ctx={ctx}
      backLabel={backLabel}
      onBack={onBack}
      testID="home-move-in-starts-done"
      foot={
        openId ? (
          <Button label={t('homeMoveIn.starts.open', { name: openName })} size="lg" onPress={open} />
        ) : (
          <Button label={t('homeMoveIn.starts.review')} size="lg" onPress={onReview} />
        )
      }
    >
      <View style={{ gap: 12 }}>
        <Kicker w={ctx.w} />
        <MoveTitle title={mw.starts.title} />
      </View>
      <View
        accessibilityRole="alert"
        style={{
          flexDirection: 'row',
          gap: 12,
          padding: 16,
          borderRadius: 16,
          borderWidth: 1,
          borderColor: tint(theme.colors.ok, 0.35),
          backgroundColor: tint(theme.colors.ok, 0.1),
        }}
      >
        <Check size={18} color={theme.colors.okText} strokeWidth={2} style={{ marginTop: 2 }} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text size={15.5} weight={600}>
            {done.done}
          </Text>
          {done.lines.map((line) => (
            <Text key={line} size={13.5} lh={1.5} color={theme.colors.ink2}>
              {line}
            </Text>
          ))}
        </View>
      </View>
      {done.notCopied.length > 0 ? (
        <HomeCard>
          <HomeCardHead title={mw.starts.leftOut.title} sub={mw.starts.leftOut.sub} />
          {done.notCopied.map((c) => (
            <LeftOut key={c.dashboard} copy={c} show={mw.starts.leftOut.show} hide={mw.starts.leftOut.hide} />
          ))}
        </HomeCard>
      ) : null}
      {copy ? (
        <MoveAsk
          start={{ kind: 'dashboard' }}
          layout={{
            pages: copy.out.dashboard.pages,
            madeBy: copy.out.dashboard.madeBy,
            notCopied: homeMoveInNotCopiedForAsk(copy.out.notCopied),
            ...(read.data ? { missing: read.data.missing.length } : {}),
          }}
        />
      ) : null}
      {openId ? <StartCompatibility ctx={ctx} /> : null}
      {ai ? (
        <HomeCard>
          <View style={{ padding: 16, gap: 12 }} testID="home-move-in-improve">
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <Sparkle size={16} color={theme.colors.mut} strokeWidth={1.75} style={{ marginTop: 2 }} />
              <Text size={14} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                {mw.starts.aiNext}
              </Text>
            </View>
            <Button label={mw.starts.layout.improve} variant="secondary" onPress={onImprove} />
          </View>
        </HomeCard>
      ) : null}
      <HomeCard>
        <View style={{ padding: 16, gap: 12 }}>
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {t('homeMoveIn.starts.reviewLine')}
          </Text>
          <Button label={t('homeMoveIn.starts.review')} variant="secondary" onPress={onReview} />
        </View>
      </HomeCard>
    </MoveFrame>
  );
}

/**
 * One copy and what it left out, folded: its name, who sees it and how much stayed behind; opened, each part as Home
 * Assistant names it and why. Names are the home's own data, shown as text only.
 */
function LeftOut({ copy, show, hide }: { copy: HomeMoveInNotCopiedView; show: string; hide: string }) {
  const theme = useTheme();
  const [open, setOpen] = useState(false);
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View
      style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}
      testID={`home-move-in-left-out-${copy.dashboard}`}
    >
      <Touchable
        onPress={() => setOpen(!open)}
        feedback="wash"
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={[copy.name, copy.who, copy.summary, open ? hide : show].join(', ')}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 10,
          minHeight: 56,
          paddingHorizontal: 16,
          paddingVertical: 10,
        }}
      >
        <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
          <Text size={14.5} weight={600} numberOfLines={1}>
            {copy.name}
          </Text>
          <Text size={12.5} color={theme.colors.mut}>
            {copy.summary}
          </Text>
        </View>
        <MoveChip tone="plain" text={copy.who} />
        <Chevron size={16} color={theme.colors.mut} />
      </Touchable>
      {open
        ? copy.items.map((part, i) => (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: one card may be left out twice for different reasons
              key={`${part.what}-${i}`}
              testID={`home-move-in-left-out-part-${part.why}`}
              style={{
                paddingHorizontal: 16,
                paddingVertical: 11,
                gap: 3,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Text size={13} mono>
                {part.what}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.mut}>
                {part.reason}
              </Text>
            </View>
          ))
        : null}
      {open && copy.more ? (
        <Text
          size={13}
          color={theme.colors.mut}
          style={{
            paddingHorizontal: 16,
            paddingVertical: 11,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          {copy.more}
        </Text>
      ) : null}
    </View>
  );
}

/* Links ----------------------------------------------------------------------------------------------------------- */

/** The start screens and what still needs Home Assistant, from every later screen of the move (2.22). */
export function MoveInLinks({ onStarts, onStatus }: { onStarts: () => void; onStatus: () => void }) {
  const { t } = useMobileT();
  return (
    <View style={{ gap: 10 }} testID="home-move-in-links">
      <HomeLinkRow
        icon={LayoutGrid}
        title={t('homeMoveIn.links.starts')}
        line={t('homeMoveIn.links.startsLine')}
        onPress={onStarts}
      />
      <HomeLinkRow
        icon={ListChecks}
        title={t('homeMoveIn.links.status')}
        line={t('homeMoveIn.links.statusLine')}
        onPress={onStatus}
      />
    </View>
  );
}

/* Shadow on a current Home box ------------------------------------------------------------------------------------ */

/**
 * Shadow from Home API 2.22: control is paused, so Home sends nothing and Home Assistant keeps running the home. No
 * score, no week to wait out: Take over is there whenever the person chooses it.
 */
export function MoveInShadowScreen({
  ctx,
  shadow,
  onTakeOver,
  onSort,
  onStarts,
  onStatus,
}: {
  ctx: MoveCtx;
  shadow: Migration['shadow'];
  onTakeOver: () => void;
  onSort: () => void;
  /** The move-in's own pages (2.22); an older Home box whose Shadow needs no good days has neither. */
  onStarts?: () => void;
  onStatus?: () => void;
}) {
  const { here, o, w } = ctx;
  const theme = useTheme();
  const stopped = homeMigrateStopped(shadow, o);
  const { t } = useMobileT();
  const ai = useHomeMoveAi(here.app, !!ctx.sort);
  const proposals = useHomeMoveAiProposals(here.app, !!ctx.sort && ai.data?.state === 'ready');
  const offer = ctx.sort ? homeMoveAiOffer(ai.data, proposals.data, o) : null;
  return (
    <MoveFrame ctx={ctx} onBack={ctx.leave} testID="home-migrate-shadow">
      <View style={{ gap: 12 }}>
        <Kicker w={w} />
        <MoveTitle title={w.shadow.h1} lead={t('homeMoveIn.shadow.lead')} />
        <Text size={14} lh={1.5} color={theme.colors.ink2} testID="home-migrate-free">
          {w.shadow.free}
        </Text>
        <Button
          label={w.shadow.takeNow}
          variant="secondary"
          icon={ArrowLeftRight}
          onPress={onTakeOver}
          style={{ marginTop: 4 }}
        />
      </View>
      {offer ? (
        <View
          testID={`home-move-ai-note-${offer.key}`}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 10,
            padding: 12,
            borderRadius: 12,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <Sparkle size={16} color={theme.colors.mut} strokeWidth={1.75} />
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
            {offer.text}
          </Text>
          <HomeSmallButton label={offer.open} onPress={onSort} />
        </View>
      ) : null}
      <HomeCard>
        <View style={{ flexDirection: 'row', gap: 12, padding: 16 }} testID="home-migrate-sent">
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: tint(theme.colors.ok, 0.13),
            }}
          >
            <ShieldCheck size={18} color={theme.colors.okText} strokeWidth={1.75} />
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <Text size={15} weight={600}>
              {w.shadow.nothingSent}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {t('homeMoveIn.shadow.nothing')}
              {stopped ? ` ${stopped}` : ''}
            </Text>
          </View>
        </View>
      </HomeCard>
      {onStarts && onStatus ? <MoveInLinks onStarts={onStarts} onStatus={onStatus} /> : null}
    </MoveFrame>
  );
}
