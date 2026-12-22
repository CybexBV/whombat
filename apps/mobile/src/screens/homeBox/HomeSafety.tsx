/**
 * The home's safety sensors on the phone (Home API 2.59), for everyone on the Home box: a detector that goes off stands
 * at the top of every page of the home, saying what and where first and then what to do; and on Home a quiet card says
 * how many detectors watch, and which one needs a look. While the session is away a warning stays, with the time Home
 * said it. Every word comes from `@whombat/client/home-box-app` (`safety.ts`).
 */
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  fillWords,
  type HomeSafetyWarning,
  homeAppErrorText,
  homeSafetySetUp,
  homeSafetyView,
  homeSafetyWhen,
  homeSafetyWords,
  type SafetyKind,
} from '@whombat/client/home-box-app';
import {
  type HomeSafetyPlace,
  useHomePeople,
  useHomeSafety,
  useHomeSafetyAsk,
} from '@whombat/client/home-box-app/react';
import { Fragment, type ReactNode, useContext, useMemo } from 'react';
import { View } from 'react-native';
import { type HomeBoxHere, useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ScreenStripContext, StripAboveContext } from '../../ui/headers';
import {
  AlarmSmoke,
  CircleAlert,
  CloudAlert,
  Droplets,
  Flame,
  FlaskConical,
  type LucideIcon,
  Settings,
  TriangleAlert,
  WifiOff,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HouseholdCard, HouseholdNoticeView, HouseholdRowView } from './householdParts';

export const SAFETY_ICONS: Record<SafetyKind, LucideIcon> = {
  smoke: AlarmSmoke,
  heat: Flame,
  carbon_monoxide: TriangleAlert,
  gas: CloudAlert,
  water: Droplets,
};

/** A Home box as the safety parts read it. */
export function homeSafetyPlaceOf(here: HomeBoxHere): HomeSafetyPlace {
  const open = here.state.phase === 'open' ? here.state : null;
  return {
    app: here.app,
    version: open?.api ?? here.version ?? null,
    role: open?.you?.role ?? here.role,
    connected: open !== null,
  };
}

/** What Home says about the detectors, and who said they know, by name. */
export function useHomeSafetyShown(place: HomeSafetyPlace, o: HomeViewOptions) {
  const read = useHomeSafety(place);
  const answered = read.safety?.alarms.some((x) => x.answered !== null) ?? false;
  const people = useHomePeople(place.app, read.spoken && place.connected && answered);
  const names = people.data?.people;
  const safety = read.safety;
  const view = useMemo(
    () => (safety ? homeSafetyView(safety, o, (id) => names?.find((p) => p.person === id)?.name) : null),
    [safety, o, names],
  );
  return { ...read, view };
}

/**
 * The open Home box's pages with its warnings at the top of each: every screen draws them under the status bar and starts
 * below them (`ScreenStripContext`), with whatever strip the app already shows there.
 */
export function HomeSafetyFrame({ here, children }: { here: HomeBoxHere; children: ReactNode }) {
  const { rawLocale } = useI18n();
  const strip = useContext(ScreenStripContext);
  const above = useContext(StripAboveContext);
  const place = homeSafetyPlaceOf(here);
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  const { view } = useHomeSafetyShown(place, o);
  const going = !!view?.warnings.length;
  return (
    <StripAboveContext.Provider value={above && !going}>
      <ScreenStripContext.Provider
        value={
          going ? (
            <>
              {above ? null : strip}
              <View style={{ paddingHorizontal: 12, paddingBottom: 8, gap: 8 }}>
                <HomeSafetyWarnings place={place} o={o} />
              </View>
            </>
          ) : (
            strip
          )
        }
      >
        {children}
      </ScreenStripContext.Provider>
    </StripAboveContext.Provider>
  );
}

export function HomeSafetyWarnings({ place, o }: { place: HomeSafetyPlace; o: HomeViewOptions }) {
  const { view, safety } = useHomeSafetyShown(place, o);
  const ask = useHomeSafetyAsk(place.app, o.locale);
  if (!view?.warnings.length || !safety) return null;
  const w = homeSafetyWords(o.locale);
  return view.warnings.map((x) => {
    const said = ask.state.status !== 'idle' && ask.state.id === x.id ? ask.state : null;
    return (
      <Warning
        key={x.id}
        x={x}
        know={ask.state.status === 'asking' ? w.sending : w.know}
        saidAt={place.connected ? null : fillWords(w.saidAt, { time: homeSafetyWhen(safety.checked, o) })}
        problem={said?.status === 'refused' ? said.text : said?.status === 'lost' ? w.lostAnswer : null}
        asking={ask.state.status === 'asking'}
        onKnow={place.connected && !x.known ? () => void ask.know(x.id) : null}
      />
    );
  });
}

function Warning({
  x,
  know,
  saidAt,
  problem,
  asking,
  onKnow,
}: {
  x: HomeSafetyWarning;
  know: string;
  saidAt: string | null;
  problem: string | null;
  asking: boolean;
  onKnow: (() => void) | null;
}) {
  const theme = useTheme();
  // The theme's own red, read from across the room; a test is an ordinary card.
  const back = x.test ? theme.colors.sf : theme.colors.bad;
  const ink = x.test ? theme.colors.ink : theme.colors.bg;
  const Glyph = x.test ? FlaskConical : SAFETY_ICONS[x.kind];
  const strong = [x.lost, x.untold ? x.told : null, saidAt, problem].filter((t): t is string => !!t);
  return (
    <View
      testID={`safety-warning-${x.kind}`}
      accessibilityRole={x.test ? 'none' : 'alert'}
      accessibilityLiveRegion={x.test ? 'polite' : 'assertive'}
      style={{
        gap: 12,
        padding: 16,
        borderRadius: theme.radii.card,
        borderWidth: 1,
        borderColor: x.test ? theme.colors.line2 : back,
        backgroundColor: back,
      }}
    >
      <View style={{ flexDirection: 'row', gap: 12 }}>
        <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
          <Glyph size={32} color={ink} strokeWidth={2} />
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={24} weight={700} lh={1.15} tracking={-0.02} color={ink} accessibilityRole="header">
            {x.title}
          </Text>
          {x.test ? null : (
            <Text size={17} weight={600} lh={1.35} color={ink} style={{ marginTop: 6 }}>
              {x.act}
            </Text>
          )}
          {strong.map((t) => (
            <Text key={t} size={14.5} weight={700} lh={1.4} color={ink} style={{ marginTop: 6 }}>
              {t}
            </Text>
          ))}
          <Text size={14.5} lh={1.4} color={ink} style={{ marginTop: 6 }}>
            {[x.since, x.untold ? null : x.told, x.known].filter(Boolean).join(' · ')}
          </Text>
        </View>
      </View>
      {onKnow ? (
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={`${know} · ${x.title}`}
          accessibilityState={{ disabled: asking, busy: asking }}
          disabled={asking}
          onPress={onKnow}
          feedback="wash"
          ringRadius={theme.radii.button}
          testID={`safety-know-${x.kind}`}
          style={{
            minHeight: 48,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 16,
            borderRadius: theme.radii.button,
            borderWidth: 1,
            borderColor: x.test ? theme.colors.line2 : theme.colors.bg,
            backgroundColor: theme.colors.bg,
          }}
        >
          <Text size={16} weight={700} color={theme.colors.ink}>
            {know}
          </Text>
        </Touchable>
      ) : null}
    </View>
  );
}

/** The card on the open Home box's Home tab, from 2.59; `onSetup` opens the detectors' settings. */
export function HomeSafetyHere({ o, onSetup }: { o: HomeViewOptions; onSetup?: () => void }) {
  const here = useHomeBoxScope();
  return here ? <HomeSafety place={homeSafetyPlaceOf(here)} o={o} {...(onSetup && { onSetup })} /> : null;
}

export function HomeSafety({
  place,
  o,
  onSetup,
}: {
  place: HomeSafetyPlace;
  o: HomeViewOptions;
  onSetup?: () => void;
}) {
  const theme = useTheme();
  const { spoken, view, error, readAgain } = useHomeSafetyShown(place, o);
  const setUp = homeSafetySetUp(place.role);
  const w = homeSafetyWords(o.locale);
  if (!spoken) return null;
  if (!view)
    return error ? (
      <HouseholdCard title={w.title}>
        <View testID="safety-failed" accessibilityRole="alert">
          <HouseholdNoticeView
            icon={WifiOff}
            tone="warn"
            text={homeAppErrorText(error, o)}
            action={{ label: w.readAgain, onPress: readAgain }}
          />
        </View>
      </HouseholdCard>
    ) : null;
  // A home without detectors has nothing here for a member.
  if (!view.sensors.length && !(setUp && view.found)) return null;
  const small = { size: 14, lh: 1.45, color: theme.colors.ink2 } as const;
  const toSetup = setUp && onSetup ? { label: view.openSetup, icon: Settings, onPress: onSetup } : null;
  return (
    <HouseholdCard title={w.title}>
      <View testID="safety" style={{ gap: 10 }}>
        {view.silent ? (
          <View testID="safety-silent" accessibilityRole="alert">
            <HouseholdNoticeView icon={CircleAlert} tone="warn" text={view.quiet} />
          </View>
        ) : view.sensors.length ? (
          <HouseholdRowView
            row={{ glyph: 'shield', tone: 'sage', title: view.quiet, detail: '', to: null }}
            first
          />
        ) : null}
        {view.reach ? (
          <View testID="safety-reach">
            <HouseholdNoticeView icon={WifiOff} tone="warn" text={view.reach} />
          </View>
        ) : null}
        {view.look.length ? (
          <View testID="safety-look">
            <Text size={14} weight={600} accessibilityRole="header">
              {w.look}
            </Text>
            {view.look.map((s, i) => (
              <Fragment key={s.id}>
                <HouseholdRowView
                  row={{ glyph: 'alert', tone: 'amber', title: s.name, detail: s.detail, to: null }}
                  icon={SAFETY_ICONS[s.kind]}
                  first={i === 0}
                />
                {s.unheard ? <Text {...small}>{s.unheard}</Text> : null}
              </Fragment>
            ))}
          </View>
        ) : null}
        {setUp && view.found ? (
          <View testID="safety-found">
            <HouseholdNoticeView icon={CircleAlert} tone="warn" text={view.found} action={toSetup} />
          </View>
        ) : null}
        {view.earlier.length ? (
          <View testID="safety-earlier" style={{ gap: 4 }}>
            <Text size={14} weight={600} accessibilityRole="header">
              {w.earlier}
            </Text>
            {view.earlier.map((e) => (
              <Text key={e.id} {...small}>
                {e.text}
              </Text>
            ))}
          </View>
        ) : null}
        <Text size={13.5} lh={1.45} color={theme.colors.mut}>
          {w.notCertified}
        </Text>
      </View>
    </HouseholdCard>
  );
}
