/**
 * The move from Home Assistant on the phone, outside its own page (docs/decisions/home.md, the iPhone app's pictures in
 * `docs/design-handoff/home-migrate/`): its card on Home's Rooms, the line under Home's rooms while Home listens,
 * Settings' Home Assistant and Migrate rows, and Add a box's line when a Whombat of the person's reaches a Home
 * Assistant; with the small parts the wizard shares (the Home Assistant mark, a state chip).
 *
 * The move starts by itself once: on the first open of a Home box after an owner or admin added it on this phone, when
 * one of their Whombats reaches a Home Assistant that works. Add a box marks the Home box; Home reads the mark once and
 * goes on to the move, or forgets the mark when nothing is offered. The mark lives as long as the app does.
 */
import { whombatHomeApi, whombatSpeaksHaHandOver } from '@whombat/client/home-box/v2';
import {
  type HomeMigrateSplit,
  type HomeOverview,
  type HomeRole,
  homeMigrateCardView,
  homeMigrateHaRow,
  homeMigrateJoinedLine,
  homeMigrateMayRun,
  homeMigratePickView,
  homeMigrateSettingsRow,
  homeMigrateShadowNote,
  homeMigrateWords,
  homeMigrationSpoken,
} from '@whombat/client/home-box-app';
import {
  type HomeMigrateWhombat,
  useHomeAssistantConnection,
  useHomeHaCandidates,
  useHomeMigration,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import { useI18n } from '../i18n';
import { Card } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { HomeCard, HomeQuietLine, HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { tint } from '../ui/glanceColors';
import { ArrowLeftRight, Check, Ear, Info, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { useHomeDevice } from './device';
import { useHomeBoxes } from './entries';
import type { HomeBoxHere } from './here';

/** The Home Assistant mark, in its maker's blue. Decorative: Home Assistant is named beside it. */
export function HaMark({ size }: { size: number }) {
  return <BrandMark mark="homeassistant" size={size} />;
}

/** A state as the design draws it: works (a green dot), a warning (its triangle), or plain; `busy` while it goes. */
export function MoveChip({
  tone,
  text,
  busy = false,
}: {
  tone: 'ok' | 'warn' | 'plain';
  text: string;
  busy?: boolean;
}) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.ink2;
  const ground =
    tone === 'ok'
      ? tint(theme.colors.ok, 0.13)
      : tone === 'warn'
        ? tint(theme.colors.warn, 0.13)
        : theme.colors.sf2;
  return (
    <View
      style={{
        alignSelf: 'flex-start',
        flexDirection: 'row',
        alignItems: 'center',
        gap: 6,
        paddingVertical: 3,
        paddingHorizontal: 9,
        borderRadius: 999,
        backgroundColor: ground,
      }}
    >
      {busy ? <ActivityIndicator size="small" color={color} style={{ transform: [{ scale: 0.7 }] }} /> : null}
      {tone === 'ok' && !busy ? (
        <View style={{ width: 7, height: 7, borderRadius: 4, backgroundColor: theme.colors.ok }} />
      ) : null}
      {tone === 'warn' && !busy ? <TriangleAlert size={13} color={color} strokeWidth={2} /> : null}
      <Text size={12.5} weight={600} color={color}>
        {text}
      </Text>
    </View>
  );
}

/** A sentence with one part set apart in mono (an address, an entity). */
export function SplitText({
  s,
  size = 13,
  color,
  lh = 1.45,
}: {
  s: HomeMigrateSplit;
  size?: number;
  color?: string;
  lh?: number;
}) {
  const theme = useTheme();
  const c = color ?? theme.colors.mut;
  return (
    <Text size={size} lh={lh} color={c}>
      {s.before}
      {s.hole ? (
        <Text size={size - 0.5} lh={lh} mono color={c}>
          {s.hole}
        </Text>
      ) : null}
      {s.after}
    </Text>
  );
}

/* The person's Whombats that reach a Home Assistant ----------------------------------------------------------- */

/**
 * The person's Whombats among `via` (those linking the Home box) that answer the move's own calls (`ha.candidates`,
 * `ha.handOver`): their own, while the phone holds an open session to it at session minor 125 or later, so an older
 * Whombat is never asked them. In the demo world the demo's Whombat answers with the made-up ones.
 */
export function useMigrateWhombats(via: readonly { device: string; name: string }[]): HomeMigrateWhombat[] {
  const device = useHomeDevice();
  const boxes = useHomeBoxes();
  const { rawLocale } = useI18n();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;
  const ways = via.map((v) => v.device).join(',');
  const owners = boxes.whombats
    .filter((w) => w.owner)
    .map((w) => `${w.device}:${w.online}`)
    .join(',');
  // `ways` and `owners` stand for `via` and the Whombats: the list is made again only when one changes.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys cover `via` and `boxes.whombats`
  return useMemo(
    () =>
      via.flatMap((v) => {
        const demo = device?.demo;
        if (demo && v.device === demo.whombat.device)
          return [{ device: v.device, name: v.name, api: demoWhombatHomeApi(demo.app) }];
        const whombat = boxes.whombats.find((w) => w.device === v.device);
        const session = boxes.sessionOf(v.device);
        const state = session?.state();
        if (!session || !whombat?.owner || state?.status !== 'open') return [];
        if (!whombatSpeaksHaHandOver(state.info.protocol)) return [];
        return [{ device: v.device, name: v.name, api: whombatHomeApi(session, () => locale.current) }];
      }),
    [ways, owners, device, boxes.sessionOf],
  );
}

/**
 * The name of a Whombat of the person's that reaches a Home Assistant that works; null when none does; undefined while
 * they are still asked, or when `enabled` is false.
 */
export function useHomeMigrateOffer(
  via: readonly { device: string; name: string }[],
  home: string,
  enabled: boolean,
): string | null | undefined {
  const { rawLocale } = useI18n();
  const whombats = useMigrateWhombats(via);
  const { answers, testing } = useHomeHaCandidates(whombats, enabled);
  if (!enabled) return undefined;
  const row = homeMigratePickView(answers, home, { locale: rawLocale }).rows.find((r) => r.state === 'works');
  if (row) return row.via.find((v) => v.works)?.whombat ?? row.via[0]?.whombat ?? null;
  return testing ? undefined : null;
}

/* The first open after adding a Home box -------------------------------------------------------------------- */

const firstOpen = new Set<string>();

/** Add a box: this phone just added the Home box as its owner or admin, so its first open may start the move. */
export function markHomeMigrateFirstOpen(box: string): void {
  firstOpen.add(box);
}

/** Whether the first open still waits, and taking it (once). */
function hasFirstOpen(box: string): boolean {
  return firstOpen.has(box);
}
function takeFirstOpen(box: string): boolean {
  return firstOpen.delete(box);
}

/** Whether a Home box speaks the move (Home API 2.4) and this person runs it there. */
export function useMayMigrate(here: HomeBoxHere | null): boolean {
  if (here?.state.phase !== 'open') return false;
  return homeMigrateMayRun(here.role) && homeMigrationSpoken(here.state.api);
}

/* On Home ------------------------------------------------------------------------------------------------------- */

/**
 * The move's card at the top of Home's Rooms, and the first open's start: owners and admins open the wizard from it;
 * members read Shadow's and Take over's card in their own words, without a button.
 */
export function HomeMigrateCard({
  here,
  overview,
}: {
  here: HomeBoxHere;
  overview: HomeOverview | undefined;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const card = overview?.migration ?? null;
  const can = useMayMigrate(here);
  const notStarted = card?.state === 'not_started';
  const offer = useHomeMigrateOffer(here.entry?.via ?? NO_VIA, here.name, can && notStarted);
  // Today's score is in the move itself, which only owners and admins read.
  const migration = useHomeMigration(here.app, can && card?.state === 'shadow');
  const view = card
    ? homeMigrateCardView(card, {
        locale: rawLocale,
        role: here.role,
        offer: offer ?? undefined,
        matched: migration.data?.shadow?.today?.matched ?? null,
      })
    : null;
  const box = here.box;
  const back = here.name;

  // The first open after adding the Home box goes on to the move when a Home Assistant that works is offered, once.
  useEffect(() => {
    if (!card || !hasFirstOpen(box)) return;
    if (!can || !notStarted || offer === null) {
      takeFirstOpen(box);
      return;
    }
    if (offer === undefined) return;
    if (takeFirstOpen(box)) navigation.navigate('HomeBoxMigrate', { box, back });
  }, [card, can, notStarted, offer, box, back, navigation]);

  if (!view) return null;
  const Icon = view.icon === 'ear' ? Ear : view.icon === 'check' ? Check : ArrowLeftRight;
  return (
    <HomeCard>
      <View
        accessibilityLiveRegion="polite"
        testID={`home-migrate-card-${view.kind}`}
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
              backgroundColor: view.kind === 'ready' ? tint(theme.colors.ok, 0.13) : theme.colors.sf2,
            }}
          >
            <Icon
              size={18}
              color={view.kind === 'ready' ? theme.colors.okText : theme.colors.ink2}
              strokeWidth={1.75}
            />
          </View>
          <View style={{ flex: 1, gap: 3 }} accessible accessibilityLabel={`${view.title}. ${view.line}`}>
            <Text size={15} weight={600}>
              {view.title}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {view.line}
            </Text>
            {view.dots ? <Dots dots={view.dots} /> : null}
          </View>
        </View>
        {view.action ? (
          <Button
            label={view.action}
            variant={view.primary ? 'primary' : 'secondary'}
            onPress={() =>
              navigation.navigate('HomeBoxMigrate', {
                box,
                back,
                ...(view.kind === 'ready' && { take: true }),
              })
            }
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

const NO_VIA: readonly { device: string; name: string }[] = [];

/** Seven small bars, one a good day; today's outlined while it can still be good. */
function Dots({ dots }: { dots: { good: number; of: number; today: boolean } }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{ flexDirection: 'row', gap: 5, marginTop: 6 }}
    >
      {Array.from({ length: dots.of }, (_, i) => {
        const good = i < dots.good;
        const today = i === dots.good && dots.today;
        return (
          <View
            // biome-ignore lint/suspicious/noArrayIndexKey: seven bars, one per day, never reordered
            key={i}
            style={{
              width: 22,
              height: 6,
              borderRadius: 3,
              backgroundColor: good ? theme.colors.ok : today ? 'transparent' : theme.colors.line,
              borderWidth: today ? 1 : 0,
              borderColor: theme.colors.ink2,
            }}
          />
        );
      })}
    </View>
  );
}

/** The line under Home's rooms while Home listens: it only watches. */
export function HomeMigrateShadowLine({ overview }: { overview: HomeOverview | undefined }) {
  const { rawLocale } = useI18n();
  const text = homeMigrateShadowNote(overview?.migration, { locale: rawLocale });
  return text ? <HomeQuietLine icon={Info} text={text} /> : null;
}

/* In Settings --------------------------------------------------------------------------------------------------- */

/** A row of Settings' card: its title and words at the left, its button at the right. */
function SettingsRow({
  title,
  children,
  action,
  first = false,
  testID,
}: {
  title: string;
  children: ReactNode;
  action: ReactNode;
  first?: boolean;
  testID?: string;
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
 * Settings' two rows for owners and admins, after Control: the Home Assistant the Home box moves from (Change picks
 * another, through the move's first step, never while Home runs part of the home) and where the move stands, with the
 * way back into it.
 */
export function HomeMigrateSettingsRows({
  here,
  back,
  first = false,
  card = false,
}: {
  here: HomeBoxHere;
  /** What the wizard's back says: Settings' own title. */
  back: string;
  first?: boolean;
  /** In a card of their own (an admin's Settings, which has no Control card to share). */
  card?: boolean;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const w = useMemo(() => homeMigrateWords(rawLocale), [rawLocale]);
  const can = useMayMigrate(here);
  const migration = useHomeMigration(here.app, can);
  const conn = useHomeAssistantConnection(here.app, can);
  if (!can || !migration.data) return null;
  const o = { locale: rawLocale };
  const ha = homeMigrateHaRow(migration.data, conn.data ?? null, here.name, o);
  const row = homeMigrateSettingsRow(migration.data, {
    ...o,
    matched: migration.data.shadow?.today?.matched ?? null,
  });
  const started = migration.data.state !== 'not_started';
  const open = (extra: { take?: true; pick?: true }) =>
    navigation.navigate('HomeBoxMigrate', { box: here.box, back, ...extra });
  const rows = (
    <>
      <SettingsRow
        first={first || card}
        title={ha.title}
        testID="home-migrate-ha-row"
        action={
          <HomeSmallButton
            label={ha.text ? w.change : w.start}
            accessibilityLabel={`${ha.text ? w.change : w.start}: ${ha.title}`}
            // Home runs part of the home: Hand back must reach the Home Assistant it took over from.
            disabled={ha.changeWaits !== null}
            onPress={() => open(ha.text && started ? { pick: true } : {})}
          />
        }
      >
        {ha.text ? (
          <SplitText s={ha.text} size={13.5} color={theme.colors.ink2} lh={1.5} />
        ) : (
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {ha.none ?? ''}
          </Text>
        )}
        {ha.state ? <MoveChip tone={ha.state.tone} text={ha.state.text} /> : null}
        {ha.changeWaits ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {ha.changeWaits}
          </Text>
        ) : null}
      </SettingsRow>
      <SettingsRow
        title={row.title}
        testID={`home-migrate-row-${migration.data.state}`}
        action={
          <HomeSmallButton
            label={row.action === 'start' ? w.start : row.action === 'take' ? w.takeOver.take : w.open}
            accessibilityLabel={`${row.action === 'start' ? w.start : row.action === 'take' ? w.takeOver.take : w.open}: ${row.title}`}
            onPress={() => open(row.action === 'take' ? { take: true } : {})}
          />
        }
      >
        {row.strong || row.text ? (
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {row.strong ? (
              <Text size={13.5} lh={1.5} weight={600} color={theme.colors.ink}>
                {row.strong}
              </Text>
            ) : null}
            {row.strong && row.text ? ' ' : null}
            {row.text ?? null}
          </Text>
        ) : null}
        {row.note ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {row.note}
          </Text>
        ) : null}
      </SettingsRow>
    </>
  );
  return card ? <Card>{rows}</Card> : rows;
}

/* Add a box ----------------------------------------------------------------------------------------------------- */

/**
 * Add a box's line when the person added a Home box as its owner or admin and a Whombat of theirs that links it reaches
 * a Home Assistant that works (only those may hand it over); Open then goes into the move. It marks the Home box for its
 * first open either way. `null` while nothing is offered.
 */
export function useHomeMigrateJoined(
  joined: { box: string; home: string; role: HomeRole } | null,
): string | null {
  const { rawLocale } = useI18n();
  const boxes = useHomeBoxes();
  const can = joined !== null && homeMigrateMayRun(joined.role);
  const via = (joined && boxes.entries.find((e) => e.box === joined.box)?.via) || NO_VIA;
  const offer = useHomeMigrateOffer(via, joined?.home ?? '', can);
  const box = joined?.box ?? null;
  useEffect(() => {
    if (can && box) markHomeMigrateFirstOpen(box);
  }, [can, box]);
  if (!offer || !joined) return null;
  return homeMigrateJoinedLine(offer, joined.home, { locale: rawLocale });
}
