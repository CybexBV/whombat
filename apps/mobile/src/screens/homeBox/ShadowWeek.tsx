/**
 * Compare's shadow week on the phone (docs/decisions/home.md, Home API 1.1): the final check's verdict as a chip, how
 * far it is, what it needs and each day with how much was read and its longest gap; for an owner, the check before it
 * starts (each part ready or what is missing, each maker's readings) with Check again. A Home box that doesn't have
 * them yet (`unknown_call`), or a read that fails, shows neither: Compare's own card says the week already.
 */
import {
  type HomeBoxApi,
  type HomeViewOptions,
  homeSetupWords,
  homeShadowCheckView,
  homeShadowWeekView,
} from '@whombat/client/home-box';
import { useHomeShadowCheck, useHomeShadowWeek } from '@whombat/client/home-box/react';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Check, ListChecks, ShieldCheck, X } from '../../ui/icons';
import { HomeCard, HomeCardHead, HomeDot, HomeSmallButton } from './parts';

type Tone = 'ok' | 'warn' | 'mute';

/** A verdict or a day's state: its dot and word, in the status's text colour. */
function ToneChip({ tone, text }: { tone: Tone; text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        height: 26,
        paddingLeft: 9,
        paddingRight: 11,
        borderRadius: 999,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <HomeDot tone={tone === 'mute' ? 'off' : tone} size={7} />
      <Text
        size={12.5}
        weight={600}
        color={
          tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.mut
        }
      >
        {text}
      </Text>
    </View>
  );
}

export function ShadowWeekCard({ api, o }: { api: HomeBoxApi | null; o: HomeViewOptions }) {
  const theme = useTheme();
  const w = homeSetupWords(o.locale).shadow;
  const week = useHomeShadowWeek(api);
  if (!week.data) return null;
  const view = homeShadowWeekView(week.data, o);
  return (
    <HomeCard>
      <HomeCardHead
        icon={ShieldCheck}
        title={w.title}
        right={<ToneChip tone={view.tone} text={view.verdictText} />}
      />
      <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 4 }}>
        <Text size={14.5} lh={1.5} weight={500}>
          {view.line}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {[view.needs, view.needsMakers].filter(Boolean).join(' ')}
        </Text>
      </View>
      {view.days.map((day) => {
        const color =
          day.tone === 'ok'
            ? theme.colors.okText
            : day.tone === 'warn'
              ? theme.colors.warnText
              : theme.colors.mut;
        return (
          <View
            key={day.day}
            accessible
            accessibilityLabel={[day.label, day.stateText, day.facts, day.toExplain]
              .filter(Boolean)
              .join(', ')}
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 12,
              minHeight: 52,
              paddingVertical: 9,
              paddingHorizontal: 16,
              borderTopWidth: 1,
              borderTopColor: theme.colors.line,
            }}
          >
            <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
              <Text size={14.5} weight={600}>
                {day.label}
              </Text>
              <Text size={12.5} mono color={theme.colors.mut}>
                {day.facts}
              </Text>
            </View>
            <View style={{ alignItems: 'flex-end', gap: 2 }}>
              <Text size={13.5} weight={600} color={color}>
                {day.stateText}
              </Text>
              {day.toExplain ? (
                <Text size={12} color={theme.colors.warnText}>
                  {day.toExplain}
                </Text>
              ) : null}
            </View>
          </View>
        );
      })}
    </HomeCard>
  );
}

/** Owners: Before it starts, each part with a tick or what is missing, each maker's readings, and Check again. */
export function ShadowCheckCard({ api, o }: { api: HomeBoxApi | null; o: HomeViewOptions }) {
  const theme = useTheme();
  const w = homeSetupWords(o.locale).shadow;
  const check = useHomeShadowCheck(api);
  if (!check.data) return null;
  const view = homeShadowCheckView(check.data, o);
  const busy = check.isFetching;
  return (
    <HomeCard>
      <HomeCardHead icon={ListChecks} title={w.checkTitle} sub={view.checkedAt} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 6 }} accessibilityLiveRegion="polite">
        <Text
          size={14.5}
          lh={1.5}
          weight={500}
          color={view.ready ? theme.colors.okText : theme.colors.warnText}
        >
          {view.title}
        </Text>
      </View>
      {view.rows.map((row) => (
        <View
          key={row.check}
          accessible
          accessibilityLabel={[row.label, row.missing].filter(Boolean).join(', ')}
          style={{
            flexDirection: 'row',
            gap: 10,
            paddingVertical: 9,
            paddingHorizontal: 16,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <View style={{ paddingTop: 2 }}>
            {row.ok ? (
              <Check size={15} color={theme.colors.okText} strokeWidth={2} />
            ) : (
              <X size={15} color={theme.colors.warnText} strokeWidth={2} />
            )}
          </View>
          <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
            <Text size={14}>{row.label}</Text>
            {row.missing ? (
              <Text size={12.5} lh={1.4} color={theme.colors.warnText}>
                {row.missing}
              </Text>
            ) : null}
          </View>
        </View>
      ))}
      <View
        style={{
          paddingHorizontal: 16,
          paddingVertical: 10,
          gap: 6,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        {view.makers.map((m) => (
          <View
            key={m.maker}
            accessible
            accessibilityLabel={`${m.name}, ${m.text}`}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
          >
            <HomeDot tone={m.ok ? 'ok' : 'warn'} size={7} />
            <Text size={13.5} weight={500} style={{ flexShrink: 0 }}>
              {m.name}
            </Text>
            <Text
              size={12.5}
              color={theme.colors.mut}
              style={{ flex: 1, textAlign: 'right' }}
              numberOfLines={1}
            >
              {m.text}
            </Text>
          </View>
        ))}
      </View>
      <View style={{ paddingHorizontal: 16, paddingBottom: 14, paddingTop: 4, alignItems: 'flex-start' }}>
        <HomeSmallButton
          label={busy ? w.checking : w.checkAgain}
          disabled={busy}
          onPress={() => void check.refetch()}
        />
      </View>
    </HomeCard>
  );
}
