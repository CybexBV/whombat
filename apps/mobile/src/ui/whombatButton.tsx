/**
 * The open Whombat in a tab's top row (docs/app/decisions/whombat-switcher.md, multi-box.md): its icon or initial in a tinted
 * mark, its name and a chevron, between the title and Search; with All Whombats on, the layers mark and “All Whombats”.
 * A tap opens the sheet of Whombats. A count on it says how much waits on the person's other Whombats (the
 * notifications they sent, `push/elsewhere.ts`): the sheet's rows added up, so it is clear when to switch; All Whombats
 * lists every Whombat's own, so it counts none. Homes have their own app and their own badge
 * (docs/decisions/product-apps.md): nothing a home sent counts here. The first time All Whombats opens, a quiet hint
 * under the name says where to switch.
 * Where the row is narrow or the text large, the mark alone stands for it. On every Whombat the app opens, joined with
 * an account or without one (a community box lists the Whombats this phone joined); in the demo world its one Whombat.
 */
import type { SyncStorage } from '@whombat/client/managed';
import { nameButtonLabel, showsSwitchHint, unifiedWords } from '@whombat/client/unified';
import { burrowAccentOf } from '@whombat/core';
import { useContext, useEffect, useState } from 'react';
import { View } from 'react-native';
import { useAllOn, useAllSnapshots } from '../all/host';
import { useBurrowAgent, useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useElsewhere } from '../push/elsewhereStore';
import { PreviewSendersContext } from '../push/previewSenders';
import { WhombatsSheet } from '../settings/WhombatsSheet';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Layers, X } from './icons';
import {
  NameFace as Face,
  NAME_BUTTON_TARGET as SHELL_TARGET,
  NAME_BUTTON_TARGET_STYLE as TARGET,
  useCompactName,
} from './nameButtonFace';
import { Touchable } from './Touchable';
import { WhombatNames } from './useWhombatNames';
import { WhombatMark as Mark } from './WhombatMark';

export { WhombatMark as Mark, whombatAccentColor } from './WhombatMark';

export function WhombatButton({ reserved = 0 }: { reserved?: number }) {
  const managed = useManaged();
  // The demo world runs on its in-memory box: no Whombat is opened there, and its one Whombat is the burrow shown.
  const demo = useBurrowBase().mode === 'fixtures';
  if (managed) return <Button reserved={reserved} />;
  return demo ? <DemoButton /> : null;
}

/** The demo world's Whombat: its name and mark, opening the sheet with its one Whombat. */
function DemoButton() {
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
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
        <Face mark={<Mark name={name} />} name={name} compact={compact} waiting={0} />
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
  const names = useContext(WhombatNames);
  const own = useBurrowName()?.trim() || null;
  const listed = managed?.applianceName?.trim() || null;
  const nameSeen = managed?.community ? managed.nameSeen : undefined;
  useEffect(() => {
    if (own && nameSeen) nameSeen(own);
  }, [own, nameSeen]);
  if (!managed) return null;
  const display = names.get(managed.applianceId);
  if (display && display.peerId === managed.appliancePeerId) return display.label;
  return (managed.community ? (own ?? listed) : (listed ?? own)) || managed.applianceId;
}

function Button({ reserved }: { reserved: number }) {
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
  const compact = useCompactName(reserved);
  const hint = useSwitchHint(
    all && showsSwitchHint({ whombats: pool.length, place: { kind: 'all' }, seen: false }),
  );
  const previews = useContext(PreviewSendersContext);
  const registration = managed?.community ? managed.push?.state : null;
  const accent = burrowAccentOf(managed?.whombats.known(managed.applianceId));
  // A joined box may just have saved the id Link uses for its notifications.
  useEffect(() => {
    if (registration?.status === 'registered' || registration?.status === 'unavailable') previews?.refresh();
  }, [previews, registration]);
  if (!managed) return null;
  const name = all ? w.allWhombats : (own ?? managed.applianceId);
  // The sheet's rows added up, the other Whombats only: All Whombats lists every Whombat's own, so none count there.
  const waiting = all ? 0 : Math.max(0, elsewhere.total - elsewhere.homes);
  const spokenName = !all && agentHere ? t('all.withAgent', { whombat: name, agent: agentHere.name }) : name;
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
          mark={
            all ? (
              <AllMark />
            ) : (
              <Mark
                name={name}
                device={managed.applianceId}
                peerId={managed.appliancePeerId}
                accent={accent}
              />
            )
          }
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
