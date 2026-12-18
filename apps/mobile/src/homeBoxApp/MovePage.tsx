/**
 * Migrate from Home Assistant on the phone (Home API 2.23; `docs/design-handoff/home-migrate/`, the iPhone app's
 * pictures): Connect, Bring in and Take over, then What still needs Home Assistant. A pushed page of the Home box: the
 * app's bar says Back by the step before's name and Later at the right, and the step's one button stays at the bottom,
 * full width. Where it stands lives on the Home box, so any owner or admin leaves it with Later and finds it there
 * again. A member reads that the move isn't theirs; a Home box below 2.23 updates itself first. What each page says is
 * the shared `@whombat/client/home-box-app`'s, as on the web.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import { useHomeBoxSettings } from '@whombat/client/home-box/react';
import {
  homeMoveMayRun,
  homeMoveMemberLine,
  homeMoveOldView,
  homeMoveScreen,
  homeMoveSpoken,
  homeMoveWords,
  type Migration,
} from '@whombat/client/home-box-app';
import { useHomeMigration, useHomePeople } from '@whombat/client/home-box-app/react';
import { useMemo } from 'react';
import { View } from 'react-native';
import { toasts } from '../data/toast';
import { useI18n } from '../i18n';
import { useAppNavigation } from '../navigation/appNavigation';
import { HomeCard, useHomeOptions } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { House, Info } from '../ui/icons';
import { HomeConnectionLine } from './ConnectionLine';
import { type HomeBoxHere, useHomeBoxScope } from './here';
import { BringInScreen, BroughtInScreen } from './MoveBringIn';
import { ConnectScreen } from './MoveConnect';
import { StatusScreen } from './MoveStatus';
import { TakeOverScreen } from './MoveTakeOver';
import { MoveFrame } from './moveFrame';
import { type MoveCtx, type MoveGo, MoveHead, MoveNote, MoveQuiet, MoveReading } from './moveParts';

export type { MoveGo } from './moveParts';

export function HomeBoxMovePage({
  back,
  at,
  onGo,
}: {
  /** What Back says on the move's first page: the page it was opened from. */
  back?: string;
  /** A page of the move opened over where it stands. */
  at: MoveGo;
  onGo: (to: MoveGo) => void;
}) {
  const here = useHomeBoxScope();
  if (!here) return null;
  return <Move here={here} from={back ?? here.name} at={at} onGo={onGo} />;
}

function Move({
  here,
  from,
  at,
  onGo,
}: {
  here: HomeBoxHere;
  from: string;
  at: MoveGo;
  onGo: (to: MoveGo) => void;
}) {
  const { rawLocale } = useI18n();
  const navigation = useAppNavigation();
  const theme = useTheme();
  const o = useHomeOptions();
  const w = useMemo(() => homeMoveWords(rawLocale), [rawLocale]);
  const open = here.state.phase === 'open';
  const version = here.version ?? (here.state.phase === 'open' ? here.state.api : null);
  const spoken = homeMoveSpoken(version);
  const can = homeMoveMayRun(here.role);
  const migration = useHomeMigration(here.app, can && spoken && open);
  const people = useHomePeople(here.app, can && spoken && open);
  const owner = people.data?.people.find((p) => p.role === 'owner')?.name ?? null;
  const later = () =>
    navigation.canGoBack() ? navigation.goBack() : navigation.navigate('HomeBox', { box: here.box });
  const bar = { back: from, onBack: later, later: null };

  if (!open && !here.role)
    return (
      <MoveFrame w={w} bar={bar} testID="home-move-away">
        <MoveHead kick={w.kick} title={here.name} />
        <HomeConnectionLine here={here} />
      </MoveFrame>
    );
  if (!here.role)
    return (
      <MoveFrame w={w} bar={bar} testID="home-move-reading">
        <MoveHead kick={w.kick} title={here.name} />
        <MoveReading text="" />
      </MoveFrame>
    );
  if (!can)
    return (
      <MoveFrame w={w} bar={bar} testID="home-move-member">
        <MoveHead kick={w.kick} title={here.name} />
        <HomeCard>
          <View style={{ padding: 16 }}>
            <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
              {homeMoveMemberLine(here.name, o)}
            </Text>
          </View>
        </HomeCard>
      </MoveFrame>
    );
  // The Home API the box speaks comes with its session: an old box's page only once it is known to be old.
  if (!version)
    return (
      <MoveFrame w={w} bar={bar} testID="home-move-reading">
        <MoveHead kick={w.kick} title={here.name} />
        {open ? null : <HomeConnectionLine here={here} />}
        <MoveReading text="" />
      </MoveFrame>
    );
  if (!spoken) return <OldBox here={here} o={o} back={from} leave={later} />;
  if (!migration.data)
    return (
      <MoveFrame w={w} bar={bar} testID="home-move-reading">
        <MoveHead kick={w.kick} title={here.name} />
        {open ? null : <HomeConnectionLine here={here} />}
        {migration.isError ? <MoveNote warn icon={Info} text={w.failed} /> : <MoveReading text="" />}
      </MoveFrame>
    );

  const ctx: MoveCtx = {
    here,
    home: here.name,
    o,
    w,
    m: migration.data,
    owner,
    role: here.role === 'owner' ? 'owner' : 'admin',
    go: onGo,
    later,
    from,
    fail: () => toasts.show(w.failed),
  };
  const screen = screenOf(migration.data, at);
  switch (screen) {
    case 'connect':
      return <ConnectScreen key={at.manual ? 'manual' : 'list'} ctx={ctx} manual={!!at.manual} />;
    case 'bring_in':
      return <BringInScreen ctx={ctx} />;
    case 'brought_in':
      return <BroughtInScreen ctx={ctx} />;
    case 'status':
      return <StatusScreen ctx={ctx} />;
    default:
      return <TakeOverScreen ctx={ctx} />;
  }
}

/**
 * The page the move opens on: where it stands on the Home box, or a page opened from the move itself (Back, Bring in
 * again, Open on What still needs Home Assistant). A step the move hasn't reached yet opens where it stands instead.
 */
function screenOf(mig: Migration, at: MoveGo): ReturnType<typeof homeMoveScreen> | 'status' {
  const broughtIn = mig.takeOver !== null;
  if (at.status && broughtIn) return 'status';
  if (at.step === 'connect' || at.manual) return 'connect';
  if (at.step === 'bring_in' && mig.homeAssistant) return 'bring_in';
  if (at.step === 'brought_in' && broughtIn) return 'brought_in';
  return homeMoveScreen(mig);
}

/**
 * A Home box below 2.23: it updates itself first, and nothing needs doing. Its settings (owners and admins) add the
 * Whombat Home it runs and the update it takes.
 */
function OldBox({
  here,
  o,
  back,
  leave,
}: {
  here: HomeBoxHere;
  o: ReturnType<typeof useHomeOptions>;
  back: string;
  leave: () => void;
}) {
  const theme = useTheme();
  const settings = useHomeBoxSettings(here.api, here.state.phase === 'open').data;
  const u = settings?.updates;
  const key = here.entry?.fingerprint.split('-').slice(0, 3).join(' ') ?? '';
  const v = homeMoveOldView(
    here.name,
    settings
      ? {
          version: settings.homeBox.version ?? null,
          key,
          ready: u?.state === 'available' && u.available ? u.available : null,
        }
      : null,
    o,
  );
  const b = homeBoxWords(o.locale).box;
  const w = homeMoveWords(o.locale);
  return (
    <MoveFrame w={w} bar={{ back, onBack: leave, later: null }} testID="home-move-old">
      <MoveHead kick={v.kick} title={v.title} lead={v.line} />
      <HomeCard>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 16 }}>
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
            <House size={18} color={theme.colors.ink2} strokeWidth={1.75} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={15} weight={600}>
              {here.name}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {v.about}
            </Text>
          </View>
        </View>
        {v.updates ? (
          <View style={{ padding: 16, gap: 4, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
            <Text size={14} weight={600}>
              {v.updates.label}
            </Text>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {v.updates.line}
            </Text>
            <Text size={13} color={theme.colors.mut}>
              {u?.channel === 'beta' ? b.updatesFromBeta : b.updatesFromStable}
            </Text>
          </View>
        ) : null}
      </HomeCard>
      <MoveQuiet icon={Info} text={v.nothing} />
    </MoveFrame>
  );
}
