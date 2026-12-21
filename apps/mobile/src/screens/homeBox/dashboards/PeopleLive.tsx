/** The phone reports for one person. Only a fresh read from Home tells us who can see that point. */
import { fillWords } from '@whombat/client/home-box-app';
import type { useDashPeople } from '@whombat/client/home-box-app/react';
import { useLayoutEffect, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { startLive, stopLive } from '../../../homePresence/live';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormMessage } from '../../../ui/formField';
import { ChevronRight, ExternalLink, Lock, Radio } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Sheet, SheetScrollView } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { Recipient } from './PeopleSheet';
import type { DashCtx } from './sections';

type Data = ReturnType<typeof useDashPeople>;
type Words = DashCtx['w']['people'];
type Phone = { box: string; person: string };
type Props = { data: Data; w: Words; enabled: boolean };
export type Fix = NonNullable<Data['live']>['locations'][number];

export function liveAge(fix: Fix, w: Words) {
  return fix.ageMinutes ? fillWords(w.liveAge, { n: String(fix.ageMinutes) }) : w.liveNow;
}

function status(data: Data, w: Words) {
  const live = data.liveError ? null : data.live;
  const mine = live?.locations.find((fix) => fix.person === data.person);
  const names = data.rows.filter((row) => live?.recipients.includes(row.person)).map((row) => row.name);
  const audience =
    !live || names.length !== live.recipients.length
      ? null
      : names.length
        ? fillWords(w.sharedWith, { names: names.join(', ') })
        : w.livePrivate;
  return { mine, audience };
}

export function PeopleLiveRow({ data, w, enabled, open }: Props & { open: () => void }) {
  const { colors } = useTheme();
  const { mine, audience } = status(data, w);
  const label = enabled || mine ? w.liveTitle : w.liveStart;
  const line = [
    enabled && w.liveOn,
    data.liveError ? w.liveError : audience,
    mine ? liveAge(mine, w) : enabled && !data.liveError && w.liveWaiting,
  ]
    .filter(Boolean)
    .join(' · ');
  return (
    <Touchable
      accessibilityLabel={label}
      accessibilityHint={line || undefined}
      feedback="wash"
      onPress={open}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 10,
        paddingHorizontal: 16,
        paddingVertical: 13,
        minHeight: 56,
        borderTopWidth: 1,
        borderTopColor: colors.line,
      }}
    >
      <Radio size={18} color={enabled ? colors.okText : colors.ink2} strokeWidth={1.75} />
      <View style={{ flex: 1, gap: 3 }}>
        <Text size={14} weight={600}>
          {label}
        </Text>
        {line ? (
          <Text size={13} lh={1.4} color={colors.ink2} numberOfLines={2}>
            {line}
          </Text>
        ) : null}
      </View>
      <ChevronRight size={16} color={colors.mut} />
    </Touchable>
  );
}

export function MapAction({ point, w }: { point: Fix['point']; w: Words }) {
  const { colors } = useTheme();
  const [failed, setFailed] = useState(false);
  const open = async () => {
    if (AppState.currentState !== 'active') return;
    setFailed(false);
    try {
      await Linking.openURL(
        `https://www.openstreetmap.org/?mlat=${point.latitude}&mlon=${point.longitude}#map=16/${point.latitude}/${point.longitude}`,
      );
    } catch {
      setFailed(true);
    }
  };
  return (
    <View style={{ gap: 9 }}>
      <Text size={13.5} color={colors.mut} lh={1.45}>
        {w.mapNote}
      </Text>
      <Button
        icon={ExternalLink}
        label={w.map}
        variant="secondary"
        accessibilityHint={w.mapNote}
        onPress={() => void open()}
      />
      <FormMessage text={failed ? w.mapError : null} />
    </View>
  );
}

export function LivePoint({ fix, w }: { fix: Fix; w: Words }) {
  const { colors } = useTheme();
  return (
    <View style={{ gap: 8, padding: 14, borderRadius: 14, backgroundColor: colors.sf2 }}>
      <View style={{ flexDirection: 'row', gap: 7, alignItems: 'center' }}>
        <Radio size={17} color={colors.ink2} strokeWidth={1.75} />
        <Text weight={600} style={{ flex: 1 }}>
          {w.liveLabel}
        </Text>
      </View>
      <Text size={13.5} color={colors.ink2}>
        {[liveAge(fix, w), fillWords(w.accuracy, { n: String(Math.ceil(fix.point.accuracyM)) })].join(' · ')}
      </Text>
      <MapAction point={fix.point} w={w} />
    </View>
  );
}

function Audience({
  data,
  w,
  disabled,
  attempted,
}: {
  data: Data;
  w: Words;
  disabled: boolean;
  attempted: () => void;
}) {
  const { colors } = useTheme();
  const [ids, setIds] = useState<string[]>([]);
  const options = data.rows.filter((r) => !r.you);
  const missing = ids.some((id) => !options.some((row) => row.person === id));
  useLayoutEffect(() => {
    if (missing || !data.sharing) setIds([]);
  }, [missing, data.sharing]);
  const change = async (recipients: string[]) => {
    if (disabled || AppState.currentState !== 'active') return;
    attempted();
    if (await data.setLiveRecipients?.(recipients)) setIds([]);
  };
  return (
    <View style={{ gap: 10 }}>
      <Text accessibilityRole="header" size={15.5} weight={600}>
        {w.liveAudience}
      </Text>
      {data.live?.recipients.length ? (
        <Button
          label={w.liveClear}
          icon={Lock}
          variant="secondary"
          disabled={disabled}
          onPress={() => void change([])}
          wrap
        />
      ) : null}
      {!options.length ? (
        <Text size={14} lh={1.45} color={colors.ink2}>
          {w.liveInvite}
        </Text>
      ) : !data.sharing ? (
        <>
          <Text size={14} lh={1.45} color={colors.ink2}>
            {w.presenceNote}
          </Text>
          <Button
            label={w.sharePresence}
            disabled={disabled}
            wrap
            onPress={() => {
              if (AppState.currentState !== 'active') return;
              attempted();
              void data.setSharing(true);
            }}
          />
        </>
      ) : (
        <>
          <Text size={14} lh={1.45} color={colors.ink2}>
            {w.liveSharedInfo}
          </Text>
          {options.map((row) => (
            <Recipient
              key={row.person}
              row={row}
              checked={ids.includes(row.person)}
              disabled={disabled}
              toggle={() =>
                setIds((chosen) =>
                  chosen.includes(row.person)
                    ? chosen.filter((id) => id !== row.person)
                    : [...chosen, row.person],
                )
              }
            />
          ))}
          <Button
            label={w.liveSave}
            wrap
            disabled={disabled || missing || !ids.length}
            onPress={() => void change(ids)}
          />
        </>
      )}
    </View>
  );
}

export function PeopleLiveSheet({
  data,
  w,
  enabled,
  phone,
  available,
  close,
}: Props & {
  phone: Phone;
  available: boolean;
  close: () => void;
}) {
  const { colors } = useTheme();
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<
    'liveFailed' | 'liveDenied' | 'liveUnavailable' | 'liveStopFailed' | null
  >(null);
  const { mine, audience } = status(data, w);
  const disabled = busy || data.pending;
  const toggle = async () => {
    if (disabled || AppState.currentState !== 'active') return;
    setError(null);
    setAttempted(false);
    setBusy(true);
    try {
      if (enabled) {
        if (!(await stopLive(phone.box, phone.person))) setError('liveStopFailed');
      } else {
        const result = await startLive(phone.box, phone.person, {
          title: w.liveNoticeTitle,
          body: w.liveNoticeBody,
        });
        if (result === 'denied') setError('liveDenied');
        if (result === 'unavailable') setError('liveUnavailable');
        if (result === 'failed') setError('liveFailed');
      }
      data.refresh();
    } catch {
      setError(enabled ? 'liveStopFailed' : 'liveFailed');
    } finally {
      setBusy(false);
    }
  };
  // The permission dialog can background Home. Keep the outcome, but unmount the point and the audience draft.
  if (!available) return null;
  return (
    <Sheet visible label={w.liveTitle} onClose={close} dismissible={!disabled} surface="sf">
      <SheetScrollView
        contentContainerStyle={{ paddingHorizontal: 22, paddingTop: 6, paddingBottom: 24, gap: 16 }}
      >
        <Text size={21} weight={600} tracking={-0.025} accessibilityRole="header">
          {w.liveTitle}
        </Text>
        <Text size={14.5} color={colors.ink2} lh={1.5}>
          {w.liveInfo}
        </Text>
        {enabled || audience ? (
          <Text size={14} weight={600} accessibilityLiveRegion="polite">
            {[enabled && w.liveOn, audience].filter(Boolean).join(' · ')}
          </Text>
        ) : null}
        <Button
          label={enabled ? w.liveStop : w.liveStart}
          variant={enabled ? 'secondary' : 'primary'}
          icon={Radio}
          busy={busy}
          disabled={data.pending}
          wrap
          onPress={() => void toggle()}
        />
        <FormMessage text={error ? w[error] : null} />
        {error === 'liveDenied' ? (
          <Button
            label={w.liveSettings}
            variant="secondary"
            wrap
            onPress={() => void Linking.openSettings().catch(() => setError('liveDenied'))}
          />
        ) : null}
        {data.liveError ? (
          <>
            <FormMessage text={w.liveError} />
            <Button label={w.retry} variant="secondary" onPress={data.refresh} disabled={disabled} />
          </>
        ) : mine ? (
          <LivePoint fix={mine} w={w} />
        ) : enabled ? (
          <Text size={14} color={colors.mut} accessibilityLiveRegion="polite">
            {w.liveWaiting}
          </Text>
        ) : null}
        {mine && data.setLiveRecipients ? (
          <Audience data={data} w={w} disabled={disabled} attempted={() => setAttempted(true)} />
        ) : null}
        <FormMessage
          text={attempted && data.failure ? (data.failure === 'failed' ? w.failed : w.notAllowed) : null}
        />
        <Button label={w.close} variant="secondary" disabled={disabled} onPress={close} />
      </SheetScrollView>
    </Sheet>
  );
}
