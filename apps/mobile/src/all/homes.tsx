/**
 * The person's homes in Whombat's Inbox on the phone, the open Whombat's and All Whombats' alike
 * (docs/contracts/home-inbox.md, product-apps.md PAPP-05): one “At home” section under the Inbox's groups.
 *
 * Off until the person turns it on here; then each home has its own Check. A Check is one read: the person's passkey
 * confirms it, the home answers its name and a few counts, and the channel closes. Nothing is read when the Inbox opens,
 * in the background or on a timer, and nothing a read found stays once the Inbox stops showing, the app goes to the
 * background, the person turns it off or the home doesn't answer as its owner's. The rows only open the home's page,
 * and each home has its doors (Rooms, Energy, Devices, New automation, Ask), plain links to its pages (`homeDoors.ts`):
 * nothing here acts on the house, counts in a badge or sends a push. Whombat Home keeps the household's alerts.
 */
import { type HomeInboxRead, readHomeInboxSummary } from '@whombat/client/home-box/v2';
import type { HomeInboxRow } from '@whombat/client/unified';
import { formatClock } from '@whombat/core';
import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { AppState, Linking, View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { deviceTimeZone } from '../lib/time';
import { openHomeProduct } from '../managed/homeProductLink';
import { Section } from '../screens/home/Section';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { OneCard } from '../ui/assistant';
import { tint } from '../ui/glanceColors';
import { useHomeTint } from '../ui/HomeMark';
import {
  Activity,
  ChevronRight,
  HardDrive,
  LayoutGrid,
  type LucideIcon,
  MessageCircle,
  Pause,
  Plus,
  TriangleAlert,
  UserPlus,
  Zap,
} from '../ui/icons';
import { Button } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { WhombatLogo } from '../ui/WhombatLogo';
import { HOME_DOORS, type HomeDoorKey, homeDoorOnWeb, homeDoorUrl } from './homeDoors';
import { homeInboxEnv } from './homeInboxEnv';
import {
  checkAfter,
  type HomeCheck,
  type HomeInboxTarget,
  homeInboxSigner,
  homeInboxTargets,
  homeIssueRows,
  homeWebUrl,
} from './homeIssues';

const IDLE: HomeCheck = { state: 'idle' };

export interface HomeInbox {
  /** The homes the person's passkey opens that the Inbox may ask; none without a passkey on this phone. */
  targets: readonly HomeInboxTarget[];
  /** The person turned it on here. */
  on: boolean;
  checks: ReadonlyMap<string, HomeCheck>;
  turnOn(): void;
  turnOff(): void;
  /** One read of one home, started by the person: at most one touch, never two at once for a home. */
  check(box: string): void;
  openWeb(box: string): void;
  /** Opens one of the home's pages: in Whombat Home (or the browser where it isn't), Ask on the web. */
  openDoor(box: string, door: HomeDoorKey): void;
}

/**
 * The homes while `showing` (the Inbox is the screen in front). The list and the choice are read again each time it
 * shows, so a home the person's list dropped, or another person signing in, never keeps a row.
 */
export function useHomeInbox(showing: boolean): HomeInbox {
  const env = useMemo(homeInboxEnv, []);
  const [version, bump] = useReducer((n: number) => n + 1, 0);
  useEffect(() => env.choice.subscribe(bump), [env]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `version` is the word that the choice changed.
  const { list, targets, on } = useMemo(() => {
    const list = showing && env.passkeys ? env.list.get() : null;
    const targets = list ? homeInboxTargets(list, env.list.unlinked()) : [];
    return { list, targets, on: targets.length > 0 && env.choice.on(list?.record.userHandle) };
  }, [env, showing, version]);
  const latest = useRef({ list, targets, on, showing });
  latest.current = { list, targets, on, showing };
  const [checks, setChecks] = useState<ReadonlyMap<string, HomeCheck>>(new Map());
  const running = useRef(new Map<string, AbortController>());

  // Leaving the Inbox or turning it off stops every read and forgets what they found.
  useEffect(() => {
    if (!showing || !on) return;
    const reads = running.current;
    return () => {
      for (const controller of reads.values()) controller.abort();
      reads.clear();
      setChecks(new Map());
    };
  }, [showing, on]);

  // In the background the Inbox doesn't show: what was found goes. A read waiting for the touch carries on, since the
  // passkey's own prompt can send the app there.
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'background') return;
      setChecks((cur) => {
        const kept = new Map([...cur].filter(([, c]) => c.state === 'checking'));
        return kept.size === cur.size ? cur : kept;
      });
    });
    return () => sub.remove();
  }, []);

  const check = useCallback(
    (box: string) => {
      const now = latest.current;
      const target = now.targets.find((t) => t.box === box);
      if (!now.showing || !now.on || !now.list || !target || !env.passkeys || running.current.has(box))
        return;
      const controller = new AbortController();
      running.current.set(box, controller);
      const put = (next: HomeCheck) =>
        setChecks((cur) => {
          const map = new Map(cur);
          map.set(box, next);
          return map;
        });
      put({ state: 'checking' });
      void readHomeInboxSummary({
        box,
        reach: [{ route: 'own_link', host: target.host }],
        openRoute: env.openRoute,
        sign: homeInboxSigner(env.passkeys, now.list.record.credentialId),
        signal: controller.signal,
        ...(env.crypto ? { crypto: env.crypto } : {}),
      })
        // It never throws; should it, the home reads as out of reach rather than checking forever.
        .catch((): HomeInboxRead => ({ kind: 'unreachable' }))
        .then((read) => {
          // Dropped meanwhile (the Inbox left, it was turned off): the answer goes unseen.
          if (running.current.get(box) !== controller) return;
          running.current.delete(box);
          put(checkAfter(read, new Date()));
        });
    },
    [env],
  );

  const owner = list?.record.userHandle ?? null;
  return {
    targets,
    on,
    checks,
    turnOn: useCallback(() => {
      if (owner) env.choice.set(owner, true);
    }, [env, owner]),
    turnOff: useCallback(() => {
      if (owner) env.choice.set(owner, false);
    }, [env, owner]),
    check,
    openWeb: useCallback(
      (box: string) => {
        if (env.uiOrigin) env.openWeb(homeWebUrl(env.uiOrigin, box));
      },
      [env],
    ),
    openDoor: useCallback(
      (box: string, door: HomeDoorKey) => {
        const url = homeDoorUrl(env.uiOrigin, box, door);
        if (!url) return;
        if (homeDoorOnWeb(door)) env.openWeb(url);
        else void Linking.openURL(url).catch(() => {});
      },
      [env],
    ),
  };
}

/** The Inbox's “At home” section: the offer while it is off, else each home with its Check and what it found. */
export function HomeInboxSection({ showing }: { showing: boolean }) {
  const inbox = useHomeInbox(showing);
  const { t } = useMobileT();
  const theme = useTheme();
  if (inbox.targets.length === 0) return null;
  return (
    <Section label={t('homeInbox.heading')}>
      <OneCard>
        {inbox.on ? (
          <>
            {inbox.targets.map((target, i) => (
              <HomeChecked
                key={target.box}
                target={target}
                several={inbox.targets.length > 1}
                first={i === 0}
                check={inbox.checks.get(target.box) ?? IDLE}
                onCheck={() => inbox.check(target.box)}
                onWeb={() => inbox.openWeb(target.box)}
                onDoor={(door) => inbox.openDoor(target.box, door)}
              />
            ))}
            <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingHorizontal: 4 }}>
              <Button
                label={t('homeInbox.turnOff')}
                variant="quiet"
                accessibilityHint={t('homeInbox.turnOffHint')}
                onPress={inbox.turnOff}
                style={{ alignSelf: 'flex-start', borderWidth: 0 }}
              />
            </View>
          </>
        ) : (
          <HomeLine
            title={t('homeInbox.offer.title')}
            body={t('homeInbox.offer.body')}
            first
            action={{ label: t('homeInbox.offer.turnOn'), onPress: inbox.turnOn }}
          />
        )}
      </OneCard>
    </Section>
  );
}

/** One home: its line, and under it the rows of what a check found. */
function HomeChecked({
  target,
  several,
  first,
  check,
  onCheck,
  onWeb,
  onDoor,
}: {
  target: HomeInboxTarget;
  several: boolean;
  first: boolean;
  check: HomeCheck;
  onCheck: () => void;
  onWeb: () => void;
  onDoor: (door: HomeDoorKey) => void;
}) {
  const { t } = useMobileT();
  const { rawLocale } = useI18n();
  const found = check.state === 'found' ? check : null;
  const name = found?.home ?? (several ? t('homeInbox.homeKey', { key: target.short }) : t('homeInbox.home'));
  const rows = useMemo(
    () => (found ? homeIssueRows({ box: target.box, name: found.home }, found.issues, rawLocale) : []),
    [found, target.box, rawLocale],
  );
  const time = found ? formatClock(found.at, deviceTimeZone()) : '';
  const checkLabel = t('homeInbox.checkLabel', { home: name });
  let body: string;
  let action: HomeLineAction | null;
  switch (check.state) {
    case 'checking':
      body = t('homeInbox.checking');
      action = { label: t('homeInbox.check'), spoken: checkLabel, onPress: onCheck, busy: true };
      break;
    case 'found':
      body = rows.length ? t('homeInbox.checked', { time }) : t('homeInbox.nothing', { time });
      action = { label: t('homeInbox.checkAgain'), onPress: onCheck };
      break;
    case 'older':
      body = check.who === 'whombat' ? t('homeInbox.olderApp') : t('homeInbox.olderHome');
      action = {
        label: t('homeInbox.web'),
        hint: t('homeInbox.webHint', { home: name }),
        onPress: onWeb,
      };
      break;
    case 'refused':
      body = t('homeInbox.refused');
      action = { label: t('homeInbox.check'), spoken: checkLabel, onPress: onCheck };
      break;
    case 'unreachable':
      body = t('homeInbox.unreachable');
      action = { label: t('homeInbox.tryAgain'), onPress: onCheck };
      break;
    default:
      body = t('homeInbox.idle');
      action = { label: t('homeInbox.check'), spoken: checkLabel, onPress: onCheck };
  }
  return (
    <>
      <HomeLine title={name} body={body} first={first} action={action} />
      <HomeDoors home={name} onDoor={onDoor} />
      {rows.map((row) => (
        <HomeInboxRowItem key={row.key} row={row} first={false} />
      ))}
    </>
  );
}

interface HomeLineAction {
  label: string;
  /** What a screen reader says for the button, where its label alone doesn't name the home. */
  spoken?: string;
  hint?: string;
  busy?: boolean;
  onPress: () => void;
}

/** A home's line in the Inbox's row look: Home's symbol on its wood tone, the words, and its one button at the end. */
function HomeLine({
  title,
  body,
  first,
  action,
}: {
  title: string;
  body: string;
  first: boolean;
  action: HomeLineAction | null;
}) {
  const theme = useTheme();
  const wood = useHomeTint(theme.colors.sf);
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingVertical: 11,
        paddingLeft: 14,
        paddingRight: 10,
        minHeight: 52,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 28,
          height: 28,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: wood,
        }}
      >
        <WhombatLogo product="home" height={14} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600} lh={1.35} numberOfLines={2}>
          {title}
        </Text>
        <Text size={13} lh={1.35} color={theme.colors.mut} accessibilityLiveRegion="polite">
          {body}
        </Text>
      </View>
      {action ? (
        <Button
          label={action.label}
          variant="secondary"
          busy={action.busy}
          accessibilityLabel={action.spoken}
          accessibilityHint={action.hint}
          onPress={action.onPress}
        />
      ) : null}
    </View>
  );
}

const DOOR_ICONS: Record<HomeDoorKey, LucideIcon> = {
  rooms: LayoutGrid,
  energy: Zap,
  devices: Activity,
  routine: Plus,
  ask: MessageCircle,
};

/**
 * A home's doors under its line, two side by side, lined up with its words: each opens that page of the home. A screen
 * reader hears the page and the home together (“Energy, Linden Lane”).
 */
function HomeDoors({ home, onDoor }: { home: string; onDoor: (door: HomeDoorKey) => void }) {
  const { t } = useMobileT();
  return (
    <View
      testID="home-inbox-doors"
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        gap: 8,
        paddingLeft: 53,
        paddingRight: 10,
        paddingBottom: 12,
      }}
    >
      {HOME_DOORS.map(({ key }) => {
        const label = t(`homeInbox.door.${key}`);
        return (
          <Button
            key={key}
            label={label}
            variant="secondary"
            icon={DOOR_ICONS[key]}
            accessibilityLabel={t('homeInbox.doorLabel', { door: label, home })}
            accessibilityHint={homeDoorOnWeb(key) ? t('homeInbox.askHint') : t('homeInbox.doorHint')}
            onPress={() => onDoor(key)}
            style={{ flexGrow: 1, flexBasis: '45%' }}
          />
        );
      })}
    </View>
  );
}

const KIND_ICONS: Record<HomeInboxRow['kind'], LucideIcon> = {
  devices: TriangleAlert,
  joins: UserPlus,
  backup: HardDrive,
  paused: Pause,
};

/** The home's page a row opens: its Rooms, or its People or Settings. */
function pageOf(path: HomeInboxRow['path']): { page?: 'people' | 'settings' } {
  return path === '/people' ? { page: 'people' } : path === '/settings' ? { page: 'settings' } : {};
}

/**
 * One thing a home said needs the owner, in the Inbox's row look: its tile, its words, the home's house and name first
 * on its line, a chevron; the whole row opens the home's page for it (Rooms, People, or Settings for its backups) in
 * Whombat Home, or on the web where that isn't on this phone. It has nothing to swipe.
 */
export function HomeInboxRowItem({ row, first }: { row: HomeInboxRow; first: boolean }) {
  const theme = useTheme();
  const color = row.tone === 'warn' ? theme.colors.warn : theme.chart.chart1;
  const Icon = KIND_ICONS[row.kind];
  return (
    <Touchable
      onPress={() => openHomeProduct({ screen: 'box', box: row.box, ...pageOf(row.path) })}
      feedback="wash"
      accessibilityRole="button"
      accessibilityLabel={row.label}
      accessibilityHint={row.hint}
      testID={`home-inbox-row-${row.kind}`}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 11,
        paddingVertical: 11,
        paddingHorizontal: 14,
        minHeight: 52,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{
          width: 28,
          height: 28,
          borderRadius: 9,
          alignItems: 'center',
          justifyContent: 'center',
          backgroundColor: tint(color, 0.14),
        }}
      >
        <Icon size={14} color={color} strokeWidth={1.9} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <Text size={14.5} weight={600} lh={1.35} numberOfLines={2}>
          {row.title}
        </Text>
        {row.body ? (
          <Text size={13} lh={1.35} color={theme.colors.mut} numberOfLines={3}>
            {row.body}
          </Text>
        ) : null}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 2 }}>
          <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            <WhombatLogo product="home" height={10} />
          </View>
          <Text size={11.5} mono color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
            {row.home}
          </Text>
        </View>
      </View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ alignSelf: 'center' }}
      >
        <ChevronRight size={16} color={theme.colors.mut} strokeWidth={1.7} />
      </View>
    </Touchable>
  );
}
