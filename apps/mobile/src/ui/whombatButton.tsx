/**
 * The open Whombat in a tab's top row (docs/app/decisions/whombat-switcher.md, multi-box.md): its first letter in a round
 * mark, its name and a chevron, between the title and Search; with All Whombats on, the layers mark and “All Whombats”.
 * A tap opens the sheet of Whombats. A count on it says how much waits on the person's other Whombats (the
 * notifications they sent, `push/elsewhere.ts`): the sheet's rows added up, so it is clear when to switch; All Whombats
 * lists every Whombat's own, so it counts none. Homes have their own app and their own badge
 * (docs/decisions/product-apps.md): nothing a home sent counts here. The first time All Whombats opens, a quiet hint
 * under the name says where to switch.
 * Where the row is narrow or the text large, the mark alone stands for it. On every Whombat the app opens, joined with
 * an account or without one (a community box lists the Whombats this phone joined); in the demo world its one Whombat.
 * The mark is the Whombat's agent's head on a wash of the Whombat's colour (its letter until the agent is known): the
 * name beside it already says which Whombat it is, and a letter under a head was hidden by it.
 */
import type { AvatarLook } from '@whombat/avatars/looks';
import { agentLookAccent } from '@whombat/client';
import type { SyncStorage } from '@whombat/client/managed';
import { nameButtonLabel, showsSwitchHint, unifiedWords } from '@whombat/client/unified';
import { agentLookOf, type BurrowAccent, burrowAccentOf } from '@whombat/core';
import type { NativeTheme } from '@whombat/tokens';
import { useEffect, useState } from 'react';
import { Platform, View } from 'react-native';
import { useAllOn, useAllSnapshots } from '../all/host';
import { WhombatAvatar } from '../avatars/Avatars';
import { useBurrowAgent, useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { sendPushNames, useElsewhere } from '../push/elsewhereStore';
import { WhombatsSheet } from '../settings/WhombatsSheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from './glanceColors';
import { Layers, X } from './icons';
import {
  NameFace as Face,
  NAME_BUTTON_TARGET as SHELL_TARGET,
  NAME_BUTTON_TARGET_STYLE as TARGET,
  useCompactName,
} from './nameButtonFace';
import { Touchable } from './Touchable';

export function WhombatButton() {
  const managed = useManaged();
  // The demo world runs on its in-memory box: no Whombat is opened there, and its one Whombat is the burrow shown.
  const demo = useBurrowBase().mode === 'fixtures';
  if (managed) return <Button />;
  return demo ? <DemoButton /> : null;
}

/** The demo world's Whombat: its name and mark, opening the sheet with its one Whombat. */
function DemoButton() {
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const agentHere = useBurrowAgent();
  const [open, setOpen] = useState(false);
  const name = useBurrowName()?.trim() || '';
  const compact = useCompactName();
  return (
    <>
      <Touchable
        onPress={() => setOpen(true)}
        feedback="fade"
        ringRadius={SHELL_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={w.label(name)}
        accessibilityState={{ expanded: open }}
        testID="whombat-button"
        style={TARGET}
      >
        <Face
          mark={<TopMark name={name} accent={null} look={agentHere ? agentLookOf(agentHere) : null} />}
          name={name}
          compact={compact}
          waiting={0}
        />
      </Touchable>
      <WhombatsSheet visible={open} onClose={() => setOpen(false)} />
    </>
  );
}

/**
 * The open Whombat's name as the person knows it: where the organization's list names it, that name (as the switcher's
 * rows say it); else the box's own, which the phone keeps from then on so its list says it too. Null outside a box.
 */
export function useWhombatName(): string | null {
  const managed = useManaged();
  const own = useBurrowName()?.trim() || null;
  const listed = managed?.applianceName?.trim() || null;
  const nameSeen = managed?.community ? managed.nameSeen : undefined;
  useEffect(() => {
    if (own && nameSeen) nameSeen(own);
  }, [own, nameSeen]);
  if (!managed) return null;
  return (managed.community ? (own ?? listed) : (listed ?? own)) || managed.applianceId;
}

function Button() {
  const managed = useManaged();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const w = unifiedWords(rawLocale).switcher;
  const agentHere = useBurrowAgent();
  const [open, setOpen] = useState(false);
  const elsewhere = useElsewhere(managed?.applianceId ?? null);
  const all = useAllOn();
  const pool = useAllSnapshots();
  const own = useWhombatName();
  const compact = useCompactName();
  const hint = useSwitchHint(
    all && showsSwitchHint({ whombats: pool.length, place: { kind: 'all' }, seen: false }),
  );
  usePushNames();
  if (!managed) return null;
  const name = all ? w.allWhombats : (own ?? managed.applianceId);
  const currentKnown = managed.whombats.known(managed.applianceId);
  const currentAccent = currentKnown?.purpose || currentKnown?.accent ? burrowAccentOf(currentKnown) : null;
  // The sheet's rows added up, the other Whombats only: All Whombats lists every Whombat's own, so none count there.
  const waiting = all ? 0 : Math.max(0, elsewhere.total - elsewhere.homes);
  const agent = !all && agentHere ? { name: agentHere.name, look: agentLookOf(agentHere) } : null;
  const spokenName = agent ? t('all.withAgent', { whombat: name, agent: agent.name }) : name;
  const label = nameButtonLabel({ name: spokenName, count: waiting, boxes: false, locale: rawLocale });
  return (
    <View>
      <Touchable
        onPress={() => {
          hint.close();
          setOpen(true);
        }}
        feedback="fade"
        ringRadius={SHELL_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityState={{ expanded: open }}
        testID="whombat-button"
        style={TARGET}
      >
        <Face
          mark={all ? <AllMark /> : <TopMark name={name} accent={currentAccent} look={agent?.look ?? null} />}
          name={name}
          compact={compact}
          waiting={waiting}
        />
      </Touchable>
      {hint.shown ? <SwitchHint text={w.switchHint} close={w.switchHintClose} onClose={hint.close} /> : null}
      <WhombatsSheet visible={open} onClose={() => setOpen(false)} />
    </View>
  );
}

let hintStorage: SyncStorage | null | undefined;
const HINT_KEY = 'switchHintSeen';

/** Where the phone keeps that the hint was shown: a small file of its own, or nothing where there is none (tests). */
function hintStore(): SyncStorage | null {
  if (hintStorage !== undefined) return hintStorage;
  try {
    const { preloadedStorage } = require('../managed/stores') as typeof import('../managed/stores');
    const { documentTextFile } = require('../managed/expoStores') as typeof import('../managed/expoStores');
    hintStorage = preloadedStorage(documentTextFile('whombat-switch-hint.json'));
  } catch {
    hintStorage = null;
  }
  return hintStorage;
}

/**
 * The hint shows once: the first time it may, it is marked as shown, and it goes when the person opens the sheet, closes
 * it, or leaves All Whombats.
 */
function useSwitchHint(may: boolean): { shown: boolean; close: () => void } {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!may) {
      setShown(false);
      return;
    }
    const store = hintStore();
    try {
      if (store?.getItem(HINT_KEY)) return;
      store?.setItem(HINT_KEY, '1');
    } catch {
      // Not kept: it may show once more.
    }
    setShown(true);
  }, [may]);
  return { shown, close: () => setShown(false) };
}

/** The quiet hint under the name: its words and a 44dp close, on the raised surface. */
function SwitchHint({ text, close, onClose }: { text: string; close: string; onClose: () => void }) {
  const theme = useTheme();
  return (
    <View
      accessibilityLiveRegion="polite"
      style={{
        position: 'absolute',
        top: SHELL_TARGET,
        right: 0,
        zIndex: 10,
        elevation: 4,
        width: 228,
        flexDirection: 'row',
        alignItems: 'center',
        gap: 2,
        paddingLeft: 12,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
      testID="switch-hint"
    >
      <Text size={13.5} lh={1.4} color={theme.colors.ink2} style={{ flex: 1 }}>
        {text}
      </Text>
      <Touchable
        onPress={onClose}
        feedback="fade"
        ringRadius={SHELL_TARGET / 2}
        accessibilityRole="button"
        accessibilityLabel={close}
        style={TARGET}
      >
        <X size={16} color={theme.colors.mut} strokeWidth={2} />
      </Touchable>
    </View>
  );
}

/** The person's Whombats as the app listed them once this run, for the names Android puts on notifications. */
let listed: Promise<readonly { device: string; name: string }[]> | null = null;

/**
 * Android names the Whombat a notification came from when there is more than one: the person's Whombats, listed once
 * each time the app starts. The sheet says them again whenever it lists.
 */
function usePushNames() {
  const whombats = useManaged()?.whombats ?? null;
  useEffect(() => {
    if (Platform.OS !== 'android' || !whombats) return;
    let live = true;
    const asked =
      listed ??
      whombats.list().then(
        (list) =>
          list
            .filter((a) => whombats.known(a.device)?.enrolled !== false && !!a.name)
            .map((a) => ({ device: a.device, name: a.name ?? '' })),
        (error: unknown) => {
          listed = null;
          throw error;
        },
      );
    listed = asked;
    asked.then(
      (list) => {
        if (live) sendPushNames(list, []);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [whombats]);
}

/**
 * The open Whombat's mark in the top row: its agent's head on a wash of the Whombat's colour, or its letter while the
 * agent isn't known. Decorative: the button's name says both.
 */
function TopMark({
  name,
  accent,
  look,
}: {
  name: string;
  accent: BurrowAccent | null;
  look: AvatarLook | null;
}) {
  const theme = useTheme();
  if (!look) return <Mark name={name} accent={accent} />;
  const size = 26;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        overflow: 'hidden',
        backgroundColor: tint(whombatAccentColor(accent, theme), 0.22),
      }}
    >
      <WhombatAvatar size={size} look={look} />
    </View>
  );
}

/** Maps a Whombat's purpose accent to its theme token colour (no hex literals). */
export function whombatAccentColor(accent: BurrowAccent | null | undefined, theme: NativeTheme): string {
  switch (accent) {
    case 'green':
      return theme.colors.ok;
    case 'blue':
      return theme.chart.chart1;
    case 'amber':
      return theme.colors.warn;
    case 'purple':
      return theme.chart.chart4;
    case 'teal':
      return theme.chart.chart3;
    default:
      return theme.colors.btn;
  }
}

/**
 * The Whombat's first letter in a round mark tinted with its purpose accent colour (or `btn` when unset). `soft`: the
 * letter in that colour on a pale wash of it, as the switcher's rows draw it; `online` adds the dot at its foot (green
 * when it answers, grey when it doesn't). `agent`: its agent's small head as a badge at the lower right, ringed in the
 * surface's colour (`ring`), the dot moving to the top. Decorative: the row's words say it, the agent's name with them.
 */
export function Mark({
  name,
  accent,
  size = 26,
  soft = false,
  online = null,
  agent = null,
  ring,
}: {
  name: string;
  accent?: BurrowAccent | null;
  size?: number;
  soft?: boolean;
  online?: boolean | null;
  /** The Whombat's agent: its look draws the badge. */
  agent?: { look: AvatarLook; name: string } | null;
  /** The colour around the mark, which rings the dot and the badge. Default `bg`. */
  ring?: string;
}) {
  const theme = useTheme();
  const letter = [...name.replace(/^wb-/i, '')][0]?.toLocaleUpperCase() ?? 'W';
  const fill = whombatAccentColor(accent, theme);
  const dot = Math.max(8, Math.round(size * 0.28));
  const around = ring ?? theme.colors.bg;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: soft ? tint(fill, 0.16) : fill,
      }}
    >
      <Text
        size={size * 0.46}
        weight={700}
        color={soft ? fill : theme.colors.btnfg}
        maxFontSizeMultiplier={1}
      >
        {letter}
      </Text>
      {online === null ? null : (
        <View
          style={{
            position: 'absolute',
            right: -1,
            ...(agent ? { top: -1 } : { bottom: -1 }),
            width: dot,
            height: dot,
            borderRadius: dot / 2,
            borderWidth: 2,
            borderColor: around,
            backgroundColor: online ? theme.colors.ok : theme.colors.mut,
          }}
        />
      )}
      {agent ? <AgentBadge look={agent.look} size={agentBadgeSize(size)} ring={around} /> : null}
    </View>
  );
}

/** The agent's head on a mark: 16dp on the top row's and a chip's, 18dp on the switcher's rows. */
export function agentBadgeSize(mark: number): number {
  return mark >= 34 ? 18 : 16;
}

/** The agent's small head at a mark's lower right, on its look's colour, with a 2dp ring in the surface's colour. */
function AgentBadge({ look, size, ring }: { look: AvatarLook; size: number; ring: string }) {
  const outer = size + 4;
  return (
    <View
      style={{
        position: 'absolute',
        right: -4,
        bottom: -4,
        width: outer,
        height: outer,
        borderRadius: outer / 2,
        borderWidth: 2,
        borderColor: ring,
        backgroundColor: ring,
        overflow: 'hidden',
      }}
    >
      <View style={{ width: size, height: size, backgroundColor: tint(agentLookAccent(look), 0.14) }}>
        <WhombatAvatar size={size} look={look} />
      </View>
    </View>
  );
}

/** All Whombats' mark: the layers glyph on a round `sf2` tile, the size of a Whombat's mark. Decorative. */
export function AllMark({ size = 26 }: { size?: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        width: size,
        height: size,
        borderRadius: size / 2,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Layers size={Math.round(size * 0.5)} color={theme.colors.ink2} strokeWidth={1.9} />
    </View>
  );
}
