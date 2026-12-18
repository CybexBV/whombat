/**
 * Migrate from Home Assistant on the phone outside its own page (Home API 2.23; `docs/design-handoff/home-migrate/`):
 * the card on Home's Rooms in each state, the line on the Automations tab and the row in the Home box's Settings (Rooms'
 * closing line while Home only reads is `useHomeMoveReadsNote`'s). Kept apart from the move's pages, so Rooms,
 * Automations and Settings don't load them.
 */
import type { HomeRulesMoveLineView, HomeRulesStand } from '@whombat/client/home-box';
import {
  type HomeOverview,
  homeMoveCardView,
  homeMoveConnectView,
  homeMoveMayRun,
  homeMoveSettingsRow,
  homeMoveSpoken,
  homeMoveWords,
} from '@whombat/client/home-box-app';
import { useHomeHaCandidates, useHomeMigration, useHomePeople } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import type { KeyValueStore } from '../lib/kv';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeCard, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { Check, Eye, TriangleAlert, X } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { hitSlopFor } from '../ui/touchTarget';
import type { HomeBoxHere } from './here';
import { HaMark, useMoveWhombats } from './moveParts';

/** The phone's secure store, loaded only when the card asks (the tests have none). */
function store(): KeyValueStore | null {
  try {
    return (require('../lib/storage') as typeof import('../lib/storage')).secureStore;
  } catch {
    return null;
  }
}

/** Where this phone remembers that the person closed the card after Take over, per Home box. */
const closedKey = (box: string) => `whombat.homeMove.doneClosed.${box}`;
/** Closed this run, for a phone (or a test) without the store. */
const closedHere = new Map<string, string>();

function useClosed(box: string): [string | null, (at: string) => void] {
  const [closed, setClosed] = useState<string | null>(() => closedHere.get(box) ?? null);
  useEffect(() => {
    let live = true;
    void store()
      ?.get(closedKey(box))
      .then((at) => {
        if (live && at) setClosed(at);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [box]);
  const close = (at: string) => {
    closedHere.set(box, at);
    setClosed(at);
    // Without the store the card closes for now and comes back next time.
    void store()
      ?.set(closedKey(box), at)
      .catch(() => {});
  };
  return [closed, close];
}

/** Whether the move speaks on this Home box (Home API 2.23), by its last known version. */
function spokenHere(here: HomeBoxHere): boolean {
  return homeMoveSpoken(here.version ?? (here.state.phase === 'open' ? here.state.api : null));
}

/**
 * The move's card at the top of Rooms: owners and admins open the move from it; members read where it stands in their
 * own words, without a button. Before the move starts it shows only while a Whombat of the person's reaches a Home
 * Assistant that works.
 */
export function HomeMoveCard({ here, overview }: { here: HomeBoxHere; overview: HomeOverview | undefined }) {
  const card = overview?.migration ?? null;
  if (!spokenHere(here) || !card) return null;
  return <MoveCardHere here={here} card={card} />;
}

function MoveCardHere({ here, card }: { here: HomeBoxHere; card: NonNullable<HomeOverview['migration']> }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const open = here.state.phase === 'open';
  const runs = homeMoveMayRun(here.role);
  const migration = useHomeMigration(here.app, runs && open);
  const people = useHomePeople(here.app, open && card.state !== 'not_started');
  const owner = people.data?.people.find((x) => x.role === 'owner')?.name ?? null;
  const starting = runs && card.state === 'not_started';
  const { whombats } = useMoveWhombats();
  const candidates = useHomeHaCandidates(starting ? whombats : [], starting);
  const reaches = starting
    ? (homeMoveConnectView(candidates.answers, here.name, { locale: rawLocale }).rows.find(
        (r) => r.state === 'works',
      )?.whombat ?? null)
    : null;
  const [closed, close] = useClosed(here.box);
  const mig = migration.data ?? null;
  const view = homeMoveCardView(
    { card, migration: mig, role: here.role, home: here.name, owner, reaches },
    { locale: rawLocale },
  );
  if (!view) return null;
  // Closed for the move's own end once it has loaded (an owner's or admin's), else for where the card stands: a close
  // before that would come back once it loads.
  const at = mig?.done ?? (runs && open && !mig ? null : card.state);
  if (view.closable && at !== null && closed === at) return null;
  const tone = view.tone;
  const icon =
    view.icon === 'ha' ? (
      <HaMark size={18} />
    ) : view.icon === 'eye' ? (
      <Eye size={18} color={theme.colors.ink2} strokeWidth={1.75} />
    ) : view.icon === 'check' ? (
      <Check size={18} color={theme.colors.okText} strokeWidth={2} />
    ) : (
      <TriangleAlert size={18} color={theme.colors.warnText} strokeWidth={1.75} />
    );
  return (
    <HomeCard>
      <View
        accessibilityLiveRegion="polite"
        testID={`home-move-card-${view.kind}`}
        style={{ padding: 14, gap: 12 }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor:
                tone === 'ok'
                  ? tint(theme.colors.ok, 0.13)
                  : tone === 'warn'
                    ? tint(theme.colors.warn, 0.13)
                    : theme.colors.sf2,
            }}
          >
            {icon}
          </View>
          <View
            style={{ flex: 1, gap: 3 }}
            accessible
            accessibilityLabel={[view.title, view.line].filter(Boolean).join('. ')}
          >
            <Text size={15} weight={600}>
              {view.title}
            </Text>
            {view.line ? (
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {view.line}
              </Text>
            ) : null}
            {view.bars ? (
              <View
                accessibilityElementsHidden
                importantForAccessibility="no-hide-descendants"
                style={{ flexDirection: 'row', gap: 4, marginTop: 6 }}
              >
                {view.bars.map((b, i) => (
                  <View
                    // biome-ignore lint/suspicious/noArrayIndexKey: one bar per step of Take over, in order
                    key={i}
                    style={{
                      flex: 1,
                      height: 4,
                      borderRadius: 999,
                      backgroundColor:
                        b === 'done'
                          ? theme.colors.ok
                          : b === 'look'
                            ? theme.colors.warn
                            : b === 'busy'
                              ? theme.colors.ink2
                              : theme.colors.line2,
                    }}
                  />
                ))}
              </View>
            ) : null}
          </View>
          {view.closable && at !== null ? (
            <Touchable
              onPress={() => close(at)}
              feedback="wash"
              ringRadius={8}
              hitSlop={hitSlopFor(32)}
              accessibilityRole="button"
              accessibilityLabel={homeMoveWords(rawLocale).close}
              testID="home-move-card-close"
              style={{
                width: 32,
                height: 32,
                borderRadius: 8,
                alignItems: 'center',
                justifyContent: 'center',
              }}
            >
              <X size={16} color={theme.colors.mut} strokeWidth={2} />
            </Touchable>
          ) : null}
        </View>
        {view.button ? (
          <Button
            label={view.button.label}
            variant={view.button.primary ? 'primary' : 'secondary'}
            accessibilityLabel={`${view.button.label}: ${view.title}`}
            onPress={() => navigation.navigate('HomeBoxMigrate', { box: here.box, back: here.name })}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

/** The Automations line's bar: Home runs, needs a look, Home Assistant runs, neither; each as wide as its count. */
function StandingBar({ counts, label }: { counts: Record<HomeRulesStand, number>; label: string }) {
  const theme = useTheme();
  const parts: { key: HomeRulesStand; fill: string; edge: boolean }[] = [
    { key: 'taken', fill: theme.colors.ok, edge: false },
    { key: 'look', fill: theme.colors.warn, edge: false },
    { key: 'still', fill: theme.colors.line2, edge: false },
    { key: 'both', fill: 'transparent', edge: true },
  ];
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      testID="home-move-rules-bar"
      style={{ flexDirection: 'row', gap: 3, height: 5, marginTop: 6 }}
    >
      {parts
        .filter((p) => counts[p.key] > 0)
        .map((p) => (
          <View
            key={p.key}
            style={{
              flex: counts[p.key],
              minWidth: 8,
              height: '100%',
              borderRadius: 999,
              backgroundColor: p.fill,
              borderWidth: p.edge ? 1.5 : 0,
              borderColor: theme.colors.line2,
            }}
          />
        ))}
    </View>
  );
}

/**
 * The Automations tab's line while Home Assistant still runs an automation Home brought in, or one needs a look: where
 * they stand, and Open into the move for owners and admins, which takes everything over in its own order. A Home box
 * below 2.23 gets the move's page that it updates itself first.
 */
export function HomeMoveRulesLine({
  box,
  back,
  view,
}: {
  box: string;
  /** What the move's Back says: the tab's own name. */
  back: string;
  view: HomeRulesMoveLineView;
}) {
  const theme = useTheme();
  const navigation = useAppNavigation();
  return (
    <HomeCard>
      <View testID="home-move-rules" style={{ padding: 14, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{
              width: 36,
              height: 36,
              borderRadius: 10,
              alignItems: 'center',
              justifyContent: 'center',
              backgroundColor: theme.colors.sf2,
            }}
          >
            <HaMark size={18} />
          </View>
          <View style={{ flex: 1, gap: 3 }}>
            <View
              accessible
              accessibilityLabel={[view.title, view.line, view.look].filter(Boolean).join(' ')}
            >
              <Text size={15} weight={600}>
                {view.title}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ marginTop: 3 }}>
                {view.line}
                {view.look ? (
                  <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
                    {` ${view.look}`}
                  </Text>
                ) : null}
              </Text>
            </View>
            <StandingBar counts={view.counts} label={view.barLabel} />
          </View>
        </View>
        {view.open ? (
          <Button
            label={view.open}
            variant="secondary"
            accessibilityLabel={`${view.open}: ${view.title}`}
            onPress={() => navigation.navigate('HomeBoxMigrate', { box, back })}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

/** A row of Settings' card: its title and words at the left, its button at the right. */
function SettingsRow({
  title,
  children,
  action,
  first,
  testID,
}: {
  title: string;
  children: ReactNode;
  action: ReactNode;
  first: boolean;
  testID: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text size={14} weight={600} accessibilityRole="header">
          {title}
        </Text>
        {children}
      </View>
      {action}
    </View>
  );
}

/**
 * Settings' one row for owners and admins, after Control: where the move stands, with the way back into it. A Home box
 * below 2.23 says it updates itself first.
 */
export function HomeMoveSettingsRow({
  here,
  back,
  card,
}: {
  here: HomeBoxHere;
  /** What the move's Back says: Settings' own title. */
  back: string;
  /** Puts the row in a card of its own (an admin's Settings, which has no Control card to share), only when it shows. */
  card?: (row: ReactNode) => ReactNode;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const spoken = spokenHere(here);
  const can = homeMoveMayRun(here.role) && here.state.phase === 'open';
  const migration = useHomeMigration(here.app, can && spoken);
  if (!can || (spoken && !migration.data)) return null;
  const row = homeMoveSettingsRow(migration.data, here.role, here.name, spoken, { locale: rawLocale });
  if (!row) return null;
  const line = (
    <SettingsRow
      first={card !== undefined}
      title={row.title}
      testID={`home-move-row-${migration.data?.state ?? 'old'}`}
      action={
        row.button ? (
          <HomeSmallButton
            label={row.button.label}
            accessibilityLabel={`${row.button.label}: ${row.title}`}
            onPress={() => navigation.navigate('HomeBoxMigrate', { box: here.box, back })}
          />
        ) : null
      }
    >
      <Text
        size={13.5}
        lh={1.5}
        weight={row.strong ? 600 : 400}
        color={row.strong ? theme.colors.ink : theme.colors.ink2}
      >
        {row.text}
      </Text>
      {row.note ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {row.note}
        </Text>
      ) : null}
    </SettingsRow>
  );
  return card ? card(line) : line;
}
