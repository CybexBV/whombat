/**
 * Copy the open automation into another room. Home supplies every choice and the complete review; after saving, the
 * copy is read back from Home, which confirms what it controls in the new room or says it differs from the review.
 * A screen reader starts each step at its top and goes back to Copy to another room when the card closes; without one
 * the focus is never moved.
 */
import type { HomeAppApi } from '@whombat/client/home-box-app';
import { useHomeRuleReuse } from '@whombat/client/home-box-app/react';
import { type RefObject, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, findNodeHandle, Platform, type ScrollView, View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import { Copy, Undo2 } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { RadioCards } from '../../ui/radioCards';
import { Touchable } from '../../ui/Touchable';
import { useSaidOnIphone } from './Everyday';
import { HomeCard, HomeCardHead, HomeSmallButton } from './parts';
import { HomeRuleNote } from './rules';

type Reuse = ReturnType<typeof useHomeRuleReuse>;

/** How long the card takes to draw its next step before a screen reader's focus can land in it. */
const FOCUS_AFTER_MS = 300;
/** Seconds left at which the review's countdown turns to the warning's colour and is said once. */
const REVIEW_LOW_SECONDS = 10;

/**
 * A screen reader starts each step at its top, a saved or undone copy at what happened, and a closed card back on the
 * button that opened it: the button pressed goes with the step it was on, and the focus would land anywhere. Opening
 * the copy leaves for its page, so nothing is given back then. Nothing moves without a screen reader.
 */
function useFocusOnPhase(
  start: RefObject<View | null>,
  opener: RefObject<View | null>,
  giveBack: RefObject<boolean>,
  phase: Reuse['phase'],
) {
  const was = useRef(phase);
  useEffect(() => {
    const before = was.current;
    was.current = phase;
    if (before === phase) return;
    const target = phase !== 'closed' ? start : giveBack.current ? opener : null;
    giveBack.current = true;
    if (!target) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    void AccessibilityInfo.isScreenReaderEnabled().then((on) => {
      if (!on || !alive) return;
      timer = setTimeout(() => {
        const node = findNodeHandle(target.current);
        if (node) AccessibilityInfo.setAccessibilityFocus(node);
      }, FOCUS_AFTER_MS);
    });
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
    };
  }, [start, opener, giveBack, phase]);
}

export function HomeRuleReuse({
  app,
  rule,
  locale,
  scroll,
  onOpen,
}: {
  app: HomeAppApi;
  rule: string;
  locale: string;
  scroll: RefObject<ScrollView | null>;
  onOpen: (created: string) => void;
}) {
  const flow = useHomeRuleReuse(app, rule, locale);
  const { phase, words: w, busy, created } = flow;
  const theme = useTheme();
  const top = useRef<number | null>(null);
  const start = useRef<View>(null);
  const opener = useRef<View>(null);
  const giveBack = useRef(true);
  useFocusOnPhase(start, opener, giveBack, phase);
  // A long list of choices can leave the phone scrolled past the start of the review.
  useEffect(() => {
    if (top.current !== null && phase !== 'closed' && phase !== 'loading') {
      scroll.current?.scrollTo({ y: Math.max(0, top.current - 12), animated: false });
    }
  }, [phase, scroll]);

  // Live regions reach TalkBack; an error is said to VoiceOver too. A new step, saved, undone or unavailable, is
  // read where the focus lands (above) and is no live region, so TalkBack doesn't say it twice.
  const status = flow.error;
  useEffect(() => {
    if (Platform.OS === 'ios' && status) AccessibilityInfo.announceForAccessibility(status);
  }, [status]);
  // What Home holds once it is read back, said once it is known: “checking” would talk over the focus landing on Saved.
  const check =
    phase !== 'saved'
      ? null
      : flow.check === 'confirmed'
        ? flow.confirmed
        : flow.check === 'differs'
          ? w.differs
          : flow.check === 'unknown'
            ? w.unchecked
            : flow.check === 'checking'
              ? w.checking
              : null;
  useEffect(() => {
    if (Platform.OS === 'ios' && check && flow.check !== 'checking')
      AccessibilityInfo.announceForAccessibility(check);
  }, [check, flow.check]);

  const finished = phase === 'saved' || phase === 'undone';
  const room = flow.rooms.find((r) => r.room === flow.room)?.name;
  return (
    <View
      onLayout={(e) => {
        top.current = e.nativeEvent.layout.y;
      }}
    >
      {phase === 'closed' ? (
        <CopyOpener ref={opener} label={w.copy} onPress={flow.open} />
      ) : (
        <HomeCard>
          <HomeCardHead
            icon={Copy}
            title={phase === 'review' ? w.review : w.title}
            right={
              <HomeSmallButton
                ghost
                label={finished || phase === 'unavailable' ? w.close : w.cancel}
                disabled={busy && (phase === 'review' || phase === 'saved')}
                onPress={flow.close}
              />
            }
          />
          <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 14 }}>
            {phase === 'loading' && (
              <View ref={start} accessible>
                <Text>{w.loading}</Text>
              </View>
            )}
            {phase === 'unavailable' && !flow.error && (
              <View ref={start} accessible>
                <HomeRuleNote text={w.unavailable} />
              </View>
            )}
            {(phase === 'select' || phase === 'review') && (
              // The step's start, read as one: what it asks, and the automation it copies.
              <View key={phase} ref={start} accessible style={{ gap: 5 }}>
                {phase === 'select' && <Text lh={1.45}>{w.intro}</Text>}
                <Text size={13} color={theme.colors.mut}>{`${w.from} · ${flow.origin}`}</Text>
                <Text weight={600}>{flow.source}</Text>
                {flow.evidence ? (
                  <Text size={13.5} color={theme.colors.mut} lh={1.45}>
                    {flow.evidence}
                  </Text>
                ) : null}
              </View>
            )}
            {phase === 'select' && <Choices flow={flow} room={room ?? w.chooseRoom} />}
            {phase === 'review' && <Review flow={flow} room={room ?? ''} />}
            {finished && (
              <View style={{ gap: 5 }}>
                <View key={phase} ref={start} accessible style={{ gap: 5 }}>
                  <Text weight={600}>{phase === 'saved' ? w.saved : w.undone}</Text>
                  {phase === 'saved' && <Text lh={1.45}>{flow.name}</Text>}
                </View>
                {check ? (
                  flow.check === 'differs' || flow.check === 'unknown' ? (
                    <View accessibilityLiveRegion="polite" testID="home-rule-reuse-check">
                      <HomeRuleNote text={check} />
                    </View>
                  ) : (
                    <Text
                      size={13.5}
                      lh={1.45}
                      color={flow.check === 'confirmed' ? theme.colors.okText : theme.colors.mut}
                      accessibilityLiveRegion={flow.check === 'checking' ? 'none' : 'polite'}
                      testID="home-rule-reuse-check"
                    >
                      {check}
                    </Text>
                  )
                ) : null}
              </View>
            )}
            <FormMessage text={flow.error} />
            {phase === 'unavailable' && <Button wrap label={w.retry} busy={busy} onPress={flow.open} />}
            {phase === 'select' && flow.rooms.length > 0 && (
              <Button wrap label={w.review} busy={busy} disabled={!flow.canReview} onPress={flow.review} />
            )}
            {phase === 'review' && (
              <View style={{ gap: 8 }}>
                <Button
                  wrap
                  label={w.save}
                  busy={busy}
                  disabled={!flow.canSave || flow.seconds <= 0}
                  onPress={flow.save}
                />
                <Button wrap variant="secondary" label={w.back} disabled={busy} onPress={flow.back} />
              </View>
            )}
            {phase === 'saved' && created && (
              <View style={{ gap: 8 }}>
                <Button
                  wrap
                  label={w.openCopy}
                  disabled={busy}
                  onPress={() => {
                    giveBack.current = false;
                    flow.close();
                    onOpen(created);
                  }}
                />
                <Button
                  wrap
                  variant="secondary"
                  icon={Undo2}
                  label={w.undo}
                  busy={busy}
                  onPress={flow.undo}
                />
              </View>
            )}
          </View>
        </HomeCard>
      )}
    </View>
  );
}

/**
 * Copy to another room, drawn as the app's secondary button with its icon, on a touchable that a screen reader's focus
 * can be given back to when the card closes.
 */
function CopyOpener({
  ref,
  label,
  onPress,
}: {
  ref: RefObject<View | null>;
  label: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      ref={ref}
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={12}
      onPress={onPress}
      testID="home-rule-reuse-open"
      style={{
        minHeight: 44,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        paddingHorizontal: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, maxWidth: '100%' }}>
        <Copy size={17} color={theme.colors.ink} strokeWidth={1.9} />
        <Text
          size={15}
          weight={500}
          color={theme.colors.ink}
          style={{ flexShrink: 1, textAlign: 'center', paddingVertical: 8 }}
        >
          {label}
        </Text>
      </View>
    </Touchable>
  );
}

function Choices({ flow, room }: { flow: Reuse; room: string }) {
  const { words: w, busy } = flow;
  const theme = useTheme();
  // Once a room's choices are there, a screen reader hears whether anything in it matches; on an iPhone too.
  const matches =
    !flow.room || busy || flow.slots.length === 0
      ? ''
      : flow.slots.every((slot) => slot.candidates.length === 0)
        ? w.empty
        : w.chooseTarget;
  useSaidOnIphone(matches);
  if (!flow.rooms.length) return <HomeRuleNote text={w.noRooms} />;
  return (
    <>
      <View style={{ marginHorizontal: -16 }}>
        <PickerRow
          label={w.room}
          value={room}
          spoken={`${w.room}, ${room}`}
          enabled={!busy}
          menu={{
            title: w.chooseRoom,
            reactions: null,
            more: null,
            sections: [flow.rooms.map((r) => ({ id: r.room, title: r.name, checked: r.room === flow.room }))],
          }}
          onPick={flow.chooseRoom}
        />
      </View>
      {flow.room ? (
        <FormField
          label={w.name}
          maxLength={80}
          editable={!busy}
          value={flow.name}
          onChangeText={flow.setName}
        />
      ) : null}
      {flow.room ? (
        // There from the moment a room is chosen, so its words are read as they come.
        <View
          accessible={matches !== ''}
          accessibilityLabel={matches || undefined}
          accessibilityLiveRegion="polite"
          testID="home-rule-reuse-matches"
        >
          {flow.slots.length > 0 && (
            <Text size={14} color={theme.colors.ink2}>
              {w.chooseTarget}
            </Text>
          )}
        </View>
      ) : null}
      {flow.slots.map(({ from, role, selected, candidates }) => {
        const label = `${from.name} · ${role}`;
        return (
          <View key={from.value} style={{ gap: 6 }}>
            <Text size={14.5} weight={600}>
              {label}
            </Text>
            {candidates.length ? (
              <RadioCards
                label={label}
                disabled={busy}
                value={selected}
                options={candidates.map((c) => ({
                  value: c.value,
                  title: c.name,
                  disabled: c.conflict,
                  line: c.conflict ? w.conflict : null,
                }))}
                onChange={(to) => flow.choose(from.value, to)}
              />
            ) : (
              <HomeRuleNote text={w.empty} />
            )}
          </View>
        );
      })}
    </>
  );
}

function Review({ flow, room }: { flow: Reuse; room: string }) {
  const { words: w } = flow;
  const theme = useTheme();
  // The countdown is said once when it runs low, never every second. There is no quiet line on screen to hold it, so
  // both systems are told directly.
  const low = flow.seconds > 0 && flow.seconds <= REVIEW_LOW_SECONDS;
  const [warned, setWarned] = useState(false);
  useEffect(() => {
    if (!low || warned) return;
    setWarned(true);
    AccessibilityInfo.announceForAccessibility(`${w.expires} ${flow.seconds}s`);
  }, [low, warned, w.expires, flow.seconds]);
  return (
    <>
      <View style={{ gap: 5 }}>
        <Text size={13} color={theme.colors.mut}>{`${w.to} · ${room}`}</Text>
        <Text weight={600}>{flow.name}</Text>
      </View>
      <View style={{ gap: 8 }}>
        <Text weight={600} accessibilityRole="header">
          {w.targets}
        </Text>
        {flow.slots.map(({ from, role, selected, candidates }) => {
          const to = candidates.find((c) => c.value === selected);
          return (
            <View key={from.value} style={{ gap: 2 }}>
              <Text size={13} color={theme.colors.mut}>
                {role}
              </Text>
              <Text
                size={14.5}
                lh={1.45}
                accessibilityLabel={`${w.from} ${from.name}, ${w.to} ${to?.name ?? w.empty}`}
              >
                {from.name} → {to?.name ?? w.empty}
              </Text>
              {to?.conflict && <HomeRuleNote text={w.conflict} />}
            </View>
          );
        })}
      </View>
      <View style={{ gap: 8 }}>
        <Text weight={600} accessibilityRole="header">
          {w.steps}
        </Text>
        <Text size={14.5} lh={1.55} color={theme.colors.ink2}>
          {flow.lines.join('\n')}
        </Text>
        {flow.timing ? (
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {flow.timing}
          </Text>
        ) : null}
      </View>
      <View style={{ gap: 6 }}>
        <Text weight={600} size={14}>
          {w.off}
        </Text>
        <Text
          accessibilityRole="timer"
          size={13.5}
          color={flow.seconds <= REVIEW_LOW_SECONDS ? theme.colors.warnText : theme.colors.mut}
        >
          {`${w.expires} ${flow.seconds}s`}
        </Text>
      </View>
    </>
  );
}
