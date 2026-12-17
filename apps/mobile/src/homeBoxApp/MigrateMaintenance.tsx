/**
 * The maintenance review on the phone (Home API 2.35, `migration.maintenance`), inside where the move stands: the jobs
 * Bring in found in Home Assistant, judged by what a resident would notice if they stopped. Its totals account for every
 * automation and script brought in, a job that is off in Home Assistant still counts, and each job shows its steps with
 * the reason Home gives for each. Owners and admins read it; only the owner confirms, on the home network or the box's
 * own Link, at the revision they read. Confirming changes nothing else.
 *
 * Nothing is sent again by itself: a refusal or a lost answer reads the review again and says so, and the owner presses
 * again against what they now see.
 */

import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeMaintenanceAccess,
  type HomeMaintenanceReviewWords,
  homeMaintenanceAccessText,
  homeMaintenanceDoneText,
  homeMaintenanceErrorText,
  homeMaintenanceRefusalText,
  homeMaintenanceReviewAccess,
  homeMaintenanceReviewWords,
  homeMaintenanceRowView,
  homeMaintenanceTotalsView,
  type MaintenanceRow,
} from '@whombat/client/home-box-app';
import {
  type HomeMaintenanceConfirmState,
  useHomeMaintenanceConfirm,
  useHomeMaintenanceReview,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { ErrorLine } from '../managed/ui';
import { HomeCard, HomeCardHead, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ChevronDown, ChevronUp, History, Wrench } from '../ui/icons';
import { Button } from '../ui/primitives';
import type { MoveCtx } from './migrateFrame';
import { MoveChip } from './migrateParts';

function versionOf(ctx: MoveCtx) {
  const s = ctx.here.state;
  return s.phase === 'open' ? s.api : (ctx.here.version ?? null);
}

/** Whether where the move stands offers the review: a Home box from 2.35, to its owner and admins. */
export function maintenanceOffered(ctx: MoveCtx): boolean {
  return (
    homeMaintenanceReviewAccess(versionOf(ctx), { role: ctx.here.role, route: null, connected: false })
      .view === 'shown'
  );
}

/** What the last confirmation says, once. */
function outcomeText(
  s: HomeMaintenanceConfirmState,
  o: HomeViewOptions,
): { alert: boolean; text: string } | null {
  switch (s.status) {
    case 'done':
      return { alert: false, text: homeMaintenanceDoneText(s.row.name, s.confirm, o) };
    case 'refused':
      return { alert: true, text: homeMaintenanceRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: homeMaintenanceReviewWords(o.locale).lost };
    case 'failed':
      return { alert: true, text: homeMaintenanceErrorText(s.error, o) };
    default:
      return null;
  }
}

/** The review, for a Home box that speaks 2.35, to its owner and admins. */
export function MaintenanceBody({ ctx }: { ctx: MoveCtx }) {
  const { here, o } = ctx;
  const theme = useTheme();
  const w = useMemo(() => homeMaintenanceReviewWords(o.locale), [o.locale]);
  const connected = here.state.phase === 'open';
  const review = useHomeMaintenanceReview(here.app, {
    version: versionOf(ctx),
    role: here.role,
    route: here.state.phase === 'open' ? here.state.route : null,
    connected,
  });
  const confirm = useHomeMaintenanceConfirm(here.app, here.box);
  const { access } = review;
  if (access.view !== 'shown') return null;
  const said = outcomeText(confirm.state, o);
  const why = homeMaintenanceAccessText(access, o);
  const readAgain = (
    <HomeSmallButton
      label={w.access.readAgain}
      onPress={review.readAgain}
      disabled={review.reading || !connected}
    />
  );
  if (!review.review) {
    const state =
      !connected && !review.none ? 'offline' : review.error ? 'failed' : review.none ? 'none' : 'loading';
    return (
      <HomeCard>
        <View style={{ padding: 16, gap: 12 }} testID={`home-maintenance-${state}`}>
          {state === 'offline' ? (
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {w.access.offline}
            </Text>
          ) : state === 'failed' ? (
            <>
              <ErrorLine text={homeMaintenanceErrorText(review.error, o)} />
              {readAgain}
            </>
          ) : state === 'none' ? (
            <>
              <Text size={14} lh={1.5} color={theme.colors.ink2}>
                {w.access.none}
              </Text>
              {readAgain}
            </>
          ) : review.changing ? (
            <>
              <Text size={14} lh={1.5} color={theme.colors.warnText} testID="home-maintenance-changing">
                {w.access.restarted}
              </Text>
              {readAgain}
            </>
          ) : (
            <MoveChip tone="plain" text={w.access.loading} busy />
          )}
        </View>
      </HomeCard>
    );
  }
  const totals = homeMaintenanceTotalsView(review.review, o);
  // Confirming waits while one is sent or the review is read, so each names the revision as it is now.
  const busy = confirm.sending || review.reading || review.revision === null;
  const warnNote = access.why === 'route' || access.why === 'offline';
  return (
    <View style={{ gap: 12 }} testID={`home-maintenance-review-${review.revision ?? ''}`}>
      <HomeCard>
        <HomeCardHead icon={Wrench} title={w.title} sub={totals.headline} />
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 4 }} testID="home-maintenance-totals">
          <Text size={13.5} lh={1.5} color={theme.colors.ink2} style={{ marginBottom: 6 }}>
            {w.lead}
          </Text>
          {totals.sources.map((t) => (
            <Text key={t} size={13.5} lh={1.5} color={theme.colors.ink2}>
              {t}
            </Text>
          ))}
          {totals.outcomes.map((t) => (
            <Text
              key={t.key}
              size={13.5}
              lh={1.5}
              color={theme.colors.ink2}
              testID={`home-maintenance-outcome-${t.key}`}
            >
              {t.text}
            </Text>
          ))}
          <Text size={13.5} lh={1.5} color={theme.colors.ink2} testID="home-maintenance-confirmed">
            {totals.confirmed}
          </Text>
          {totals.skipped ? (
            <Text size={13.5} lh={1.5} color={theme.colors.warnText} testID="home-maintenance-skipped">
              {totals.skipped}
            </Text>
          ) : null}
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {totals.version}
          </Text>
        </View>
      </HomeCard>
      <View
        style={{
          flexDirection: 'row',
          gap: 10,
          padding: 12,
          borderRadius: 12,
          backgroundColor: warnNote ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
        }}
      >
        <History size={16} color={warnNote ? theme.colors.warnText : theme.colors.mut} strokeWidth={1.75} />
        <View style={{ flex: 1, gap: 4 }}>
          {why ? (
            <Text
              size={13.5}
              lh={1.45}
              color={theme.colors.ink2}
              accessibilityLiveRegion="polite"
              testID={`home-maintenance-why-${access.why ?? ''}`}
            >
              {why}
            </Text>
          ) : null}
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {w.nothingChanges}
          </Text>
        </View>
      </View>
      {readAgain}
      {review.restarted ? (
        <Text
          size={13.5}
          lh={1.45}
          color={theme.colors.ink2}
          accessibilityLiveRegion="polite"
          testID="home-maintenance-restarted"
        >
          {w.access.restarted}
        </Text>
      ) : null}
      {said ? (
        <View
          accessibilityRole={said.alert ? 'alert' : undefined}
          accessibilityLiveRegion="polite"
          testID={`home-maintenance-said-${confirm.state.status}`}
          style={{
            padding: 12,
            borderRadius: 12,
            backgroundColor: said.alert ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
          }}
        >
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {said.text}
          </Text>
        </View>
      ) : null}
      <HomeCard>
        {review.rows.map((row, i) => (
          <Job
            key={row.ref}
            row={row}
            first={i === 0}
            access={access}
            now={review.now}
            o={o}
            w={w}
            busy={busy}
            sending={confirm.state.status === 'sending' && confirm.state.ref === row.ref}
            onConfirm={(yes) => {
              if (review.revision !== null) void confirm.send(row.ref, yes, review.revision);
            }}
          />
        ))}
        {review.hasMore ? (
          <View style={{ padding: 16, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            <Button
              label={w.access.more}
              variant="quiet"
              disabled={review.readingMore}
              onPress={review.more}
            />
          </View>
        ) : null}
      </HomeCard>
    </View>
  );
}

function Job({
  row,
  first,
  access,
  now,
  o,
  w,
  busy,
  sending,
  onConfirm,
}: {
  row: MaintenanceRow;
  first: boolean;
  access: HomeMaintenanceAccess;
  now: number;
  o: HomeViewOptions;
  w: HomeMaintenanceReviewWords;
  busy: boolean;
  sending: boolean;
  onConfirm: (confirm: boolean) => void;
}) {
  const theme = useTheme();
  const v = homeMaintenanceRowView(row, access, now, o);
  const [open, setOpen] = useState(false);
  const may = access.view === 'shown' && access.confirm && v.needsOwner;
  const action = v.confirmed ? w.act.withdraw : w.act.confirm;
  const stateColor =
    v.tone === 'warn' ? theme.colors.warnText : v.tone === 'ok' ? theme.colors.okText : theme.colors.mut;
  return (
    <View
      style={[
        { padding: 16, gap: 8 },
        first ? null : { borderTopWidth: 1, borderTopColor: theme.colors.line },
      ]}
      testID={`home-maintenance-row-${v.ref}`}
    >
      <View style={{ gap: 2 }}>
        <Text size={14.5} weight={600} accessibilityRole="header">
          {v.name}
        </Text>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {v.disabled ? `${v.source} · ${v.disabled}` : v.source}
        </Text>
      </View>
      <MoveChip tone={v.tone} text={v.outcomeText} />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {v.outcomeLine}
      </Text>
      <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
        {v.effects}
      </Text>
      {v.ask && !v.confirmed ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {v.ask}
        </Text>
      ) : null}
      <Text
        size={13}
        lh={1.4}
        color={stateColor}
        testID={`home-maintenance-state-${v.needsOwner ? (v.confirmed ? 'confirmed' : 'waiting') : 'none'}`}
      >
        {v.state}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {may ? (
          <Button
            label={sending ? w.act.sending : action}
            accessibilityLabel={fillWords(w.act.of, { action, name: v.name })}
            variant={v.confirmed ? 'secondary' : 'primary'}
            disabled={busy}
            onPress={() => onConfirm(!v.confirmed)}
          />
        ) : null}
        <Button
          label={open ? w.act.hide : w.act.details}
          icon={open ? ChevronUp : ChevronDown}
          variant="quiet"
          accessibilityLabel={fillWords(w.act.of, {
            action: open ? w.act.hide : w.act.details,
            name: v.name,
          })}
          accessibilityState={{ expanded: open }}
          onPress={() => setOpen((x) => !x)}
        />
      </View>
      {open ? (
        <View
          style={{ gap: 8, padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}
          testID={`home-maintenance-steps-${v.ref}`}
        >
          {v.steps.map((s) => (
            <View key={s.key} style={{ gap: 2 }}>
              <Text size={12.5} mono color={theme.colors.ink}>
                {`${s.path} · ${s.service}`}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.ink2}>
                {s.outcome}
              </Text>
              <Text size={13} lh={1.4} color={theme.colors.ink2}>
                {s.reason}
              </Text>
            </View>
          ))}
          {v.more ? (
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {v.more}
            </Text>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
