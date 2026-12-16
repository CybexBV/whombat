/**
 * The move from Home Assistant on the phone, outside its own page (docs/decisions/home.md): its card on Home's Rooms,
 * the line under Home's rooms while Home listens, and the small parts shared with Settings' rows (`migrateSettings.tsx`).
 */
import { type HaWhombatSource, haHandOverWhombats } from '@whombat/client/home-box/v2';
import {
  type HomeMigrateSplit,
  type HomeOverview,
  homeMigrateCardView,
  homeMigrateMayRun,
  homeMigrateShadowNote,
  homeMigrationSpoken,
  homeMoveInSpoken,
} from '@whombat/client/home-box-app';
import { type HomeMigrateWhombat, useHomeMigration } from '@whombat/client/home-box-app/react';
import { useSessionProtocol } from '@whombat/client/react';
import { useMemo, useRef } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { useBurrowName } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { demoHaFolder, demoWhombatHomeApi } from '../fixtures/homeBoxApp';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { HomeCard, HomeQuietLine } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { BrandMark } from '../ui/BrandMark';
import { tint } from '../ui/glanceColors';
import { ArrowLeftRight, Check, Ear, Info, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { useHomeDevice } from './device';
import type { HomeBoxHere } from './here';

/**
 * The person's own Whombats the move from Home Assistant asks which Home Assistants they reach: the Whombat open now and,
 * with All Whombats on, the others the phone holds a session with, each while that session is open and answers the
 * move's calls. The Whombats and the Home box never talk to each other: the phone asks each and gives the Home box what
 * one hands over. In the demo world the demo's Whombat answers with the made-up ones.
 */
export function useMigrateWhombats(): HomeMigrateWhombat[] {
  const device = useHomeDevice();
  const managed = useManaged();
  const owner = useIsOwner();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const burrowName = useBurrowName();
  const protocol = useSessionProtocol();
  const { rawLocale } = useI18n();
  const locale = useRef(rawLocale);
  locale.current = rawLocale;

  const demo = !managed ? (device?.demo ?? null) : null;
  const current = managed?.applianceId ?? null;
  const name = managed?.applianceName?.trim() || burrowName || current;
  const others = pool
    .filter((p) => p.device !== current)
    .map((p) => `${p.device}:${p.name}:${p.status}:${p.viewerRole ?? ''}`)
    .join(',');
  // `others`, `protocol` and the open Whombat's facts stand for what is asked: the list is made again only when one
  // changes, so each Whombat's question isn't asked again on every render.
  // biome-ignore lint/correctness/useExhaustiveDependencies: the keys cover `pool` and `all`
  return useMemo(() => {
    if (demo)
      return [
        {
          device: demo.whombat.device,
          name: demo.whombat.name,
          api: demoWhombatHomeApi(demo.app),
          folder: demoHaFolder,
        },
      ];
    const sources: HaWhombatSource[] = [];
    if (managed && current && name) sources.push({ device: current, name, owner, session: managed.session });
    for (const p of pool) {
      if (p.device === current) continue;
      const mine = p.viewerRole === 'owner';
      sources.push({
        device: p.device,
        name: p.name,
        owner: mine,
        session: mine && p.status === 'open' ? (all?.scopeOf(p.device)?.session ?? null) : null,
      });
    }
    return haHandOverWhombats(sources, () => locale.current);
  }, [demo, managed?.session, current, name, owner, others, protocol?.minor, all]);
}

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

/** Whether a Home box speaks the move (Home API 2.4) and this person runs it there. */
export function useMayMigrate(here: HomeBoxHere | null): boolean {
  if (here?.state.phase !== 'open') return false;
  return homeMigrateMayRun(here.role) && homeMigrationSpoken(here.state.api);
}

/**
 * The move's card at the top of Home's Rooms: owners and admins open the wizard from it;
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
  const { t } = useMobileT();
  const card = overview?.migration ?? null;
  const can = useMayMigrate(here);
  // From Home API 2.22 Shadow only pauses control: no score and no good days to count.
  const scoreless = here.state.phase === 'open' && homeMoveInSpoken(here.state.api);
  // Today's score is in the move itself, which only owners and admins read.
  const migration = useHomeMigration(here.app, can && card?.state === 'shadow' && !scoreless);
  const view = card
    ? homeMigrateCardView(card, {
        locale: rawLocale,
        role: here.role,
        offer: null,
        matched: scoreless ? null : (migration.data?.shadow?.today?.matched ?? null),
      })
    : null;
  const box = here.box;
  const back = here.name;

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
          <View
            style={{ flex: 1, gap: 3 }}
            accessible
            accessibilityLabel={`${view.title}. ${scoreless && view.kind === 'start' ? t('homeMoveIn.move.startLine') : scoreless && can && (view.kind === 'shadow' || view.kind === 'ready') ? t('homeMoveIn.move.shadowLine') : view.line}`}
          >
            <Text size={15} weight={600}>
              {view.title}
            </Text>
            <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
              {scoreless && view.kind === 'start'
                ? t('homeMoveIn.move.startLine')
                : scoreless && can && (view.kind === 'shadow' || view.kind === 'ready')
                  ? t('homeMoveIn.move.shadowLine')
                  : view.line}
            </Text>
            {view.dots && !scoreless ? <Dots dots={view.dots} /> : null}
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
