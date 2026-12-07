/**
 * The switcher's sheet (docs/app/decisions/whombat-switcher.md, “All Whombats in the phone's own tabs”), opened from the
 * Whombat button in a tab's top row and from Settings. Under YOUR WHOMBATS: All Whombats first (Chat and Inbox of every
 * Whombat in the app's own tabs) with what waits on all of them, then each Whombat with its letter mark, where it
 * stands and what waits there, the open one ticked; then the person's Whombat Home boxes, each once with a house
 * (docs/decisions/home.md); then Add a box (a Whombat or a Whombat Home) and Manage your Whombats. Rows run edge to edge
 * between hairlines, 44dp at least. While All Whombats is on its pool says each Whombat's state and count; otherwise the
 * directory's words do, the open Whombat's Inbox and the phone's shade count what waits (no session is opened just for
 * a count). Each mark wears its agent's small head, as the phone last saw that agent, so the person sees whose it is.
 */
import { useQuery } from '@tanstack/react-query';
import { homeSwitchRows } from '@whombat/client/home-box-app';
import { type SwitcherRow, switcherRows } from '@whombat/client/managed';
import { useWhombat } from '@whombat/client/react';
import { unifiedWords } from '@whombat/client/unified';
import { agentLookOf, api, type HomeOverview } from '@whombat/core';
import { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { type SheetRow, sheetView } from '../all/model';
import { useBurrowAgent, useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { needsYouTabBadge } from '../data/needsYou';
import { useIsOwner } from '../data/role';
import { AddBoxChoice } from '../homeBoxApp/AddBoxChoice';
import { useHomeDevice } from '../homeBoxApp/device';
import { useHomeBoxes } from '../homeBoxApp/entries';
import { HomeBoxSwitchRows } from '../homeBoxApp/SwitchRows';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { useAppNavigation } from '../navigation/hooks';
import { useElsewhere } from '../push/useElsewhere';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, LayoutGrid } from '../ui/icons';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { AllMark, Mark } from '../ui/whombatButton';

/** What the Inbox badge needs of Home's overview: the same read as the Inbox's, its count only. */
const waitingOf = (overview: HomeOverview) => needsYouTabBadge(overview).count;

/** What waits on the open Whombat: its Inbox's count (the person's own; a member has no Inbox there). */
function useWaitingHere(): number {
  const { slug } = useBurrowBase();
  const { queries } = useWhombat();
  const owner = useIsOwner();
  return (
    useQuery({
      ...queries.endpoint(api.home.overview, { params: { burrow: slug } }),
      retry: false,
      select: waitingOf,
      enabled: owner,
    }).data ?? 0
  );
}

export function WhombatsSheet({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const managed = useManaged();
  const demo = useHomeDevice()?.demo ?? null;
  if (managed) return <SheetBody visible={visible} onClose={onClose} />;
  return demo ? <DemoSheetBody visible={visible} onClose={onClose} /> : null;
}

/**
 * The person's Home boxes after their Whombats, each once (docs/decisions/home.md): a tap opens one over the page,
 * once the sheet is down. And Add a box, a Whombat or a Whombat Home.
 */
function useHomeRows(onClose: () => void, current: string | null) {
  const { rawLocale } = useI18n();
  const homes = useHomeBoxes();
  const navigation = useAppNavigation();
  const { later, onDismissed } = useAfterSheet();
  const rows = homeSwitchRows(homes.entries, null, rawLocale, current);
  const open = (then: () => void) => {
    onClose();
    later(then);
  };
  return {
    rows,
    onDismissed,
    openHome: (box: string) => open(() => navigation.navigate('HomeBox', { box })),
    addHome: () => open(() => navigation.navigate('HomeBoxAdd')),
  };
}

function SheetBody({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const managed = useManaged();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const current = managed?.applianceId ?? '';
  const whombats = managed?.whombats ?? null;
  const elsewhere = useElsewhere(current || null);
  const waitingHere = useWaitingHere();
  const agent = useBurrowAgent();
  const agentName = agent?.name ?? null;
  const agentLook = agent ? agentLookOf(agent) : null;
  const homes = useHomeRows(onClose, current || null);
  const [rows, setRows] = useState<SwitcherRow[] | null>(null);
  useEffect(() => {
    if (!visible || !whombats) return;
    let live = true;
    whombats.list().then(
      (list) =>
        live &&
        setRows(
          switcherRows(list, {
            current,
            known: (d) => whombats.known(d),
            ...(whombats.local && { local: true }),
            locale: rawLocale,
          }),
        ),
      () => live && setRows((r) => r ?? []),
    );
    return () => {
      live = false;
    };
  }, [visible, current, whombats, rawLocale]);
  const on = all?.on === true;
  const view = useMemo(
    () =>
      rows && whombats
        ? sheetView({
            rows,
            all: on,
            // The open Whombat's own reads say how it is; the pool leaves it to them.
            pool: on && pool.length ? pool.filter((p) => p.device !== current) : null,
            waitingHere,
            waitingOther: (device) => elsewhere.of(device)?.count ?? 0,
            known: (device) => whombats.known(device),
            agentHere: agentName && agentLook ? { name: agentName, look: agentLook } : null,
            locale: rawLocale,
          })
        : null,
    [rows, whombats, on, pool, waitingHere, elsewhere, rawLocale, current, agentName, agentLook],
  );
  if (!managed || !whombats) return null;

  const go = (then: () => void) => {
    onClose();
    then();
  };
  // A Whombat of its own: All Whombats closes, and another Whombat opens in place of this one.
  const pick = (r: SheetRow) =>
    go(() => {
      all?.leave();
      if (r.device !== current) whombats.open(r.appliance);
    });
  const row = {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  } as const;
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={homes.onDismissed}
      title={w.kicker}
      label={w.yourWhombats}
      maxHeight="80%"
    >
      <ScrollView>
        {view === null ? (
          <View style={{ ...row, justifyContent: 'center' }}>
            <ActivityIndicator color={theme.colors.mut} />
          </View>
        ) : (
          <>
            {view.all && all?.available ? (
              <Touchable
                onPress={() => go(() => all.enter())}
                feedback="wash"
                accessibilityRole="button"
                accessibilityState={{ selected: view.all.here }}
                accessibilityLabel={view.all.spoken}
                testID="whombat-all"
                style={row}
              >
                <AllMark size={38} />
                <RowWords title={view.all.label} line={view.all.line} />
                <RowEnd here={view.all.here} waiting={view.all.waiting} />
              </Touchable>
            ) : null}
            {view.rows.map((r) => (
              <Touchable
                key={r.device}
                onPress={() => pick(r)}
                feedback="wash"
                accessibilityRole="button"
                accessibilityState={{ selected: r.here }}
                accessibilityLabel={r.label}
                testID={`whombat-${r.device}`}
                style={row}
              >
                <Mark
                  name={r.name}
                  accent={r.tint}
                  size={38}
                  soft
                  online={r.setUp ? null : r.online}
                  agent={r.agent}
                />
                <RowWords title={r.name} line={r.line} />
                <RowEnd here={r.here} waiting={r.waiting} />
              </Touchable>
            ))}
          </>
        )}
        <HomeBoxSwitchRows rows={homes.rows} onOpen={homes.openHome} />
        <AddBoxChoice open={visible} onWhombat={() => go(whombats.claim)} onHome={homes.addHome} />
        <Touchable
          onPress={() => go(() => managed.switchAppliance())}
          feedback="wash"
          accessibilityRole="button"
          style={row}
        >
          <View style={{ width: 38, alignItems: 'center' }}>
            <LayoutGrid size={18} color={theme.colors.mut} />
          </View>
          <Text size={15.5} color={theme.colors.ink}>
            {w.manage}
          </Text>
        </Touchable>
        <View style={{ height: 1, backgroundColor: theme.colors.line }} />
      </ScrollView>
    </Sheet>
  );
}

/**
 * The demo world's sheet: its one Whombat, ticked, and the made-up Home box it links (`fixtures/homeBoxApp.ts`), so the
 * Home box's pages open without a server. Adding a Whombat needs an account, so only a Whombat Home is offered.
 */
function DemoSheetBody({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const name = useBurrowName() ?? '';
  const homes = useHomeRows(onClose, null);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={homes.onDismissed}
      title={w.kicker}
      label={w.yourWhombats}
      maxHeight="80%"
    >
      <ScrollView>
        <Touchable
          onPress={onClose}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ selected: true }}
          accessibilityLabel={`${name}, ${w.thisWhombat}`}
          style={{
            minHeight: 44,
            flexDirection: 'row',
            alignItems: 'center',
            gap: 12,
            paddingVertical: 10,
            paddingHorizontal: 22,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Mark name={name} accent={null} size={38} soft online={null} agent={null} />
          <RowWords title={name} line={w.thisWhombat} />
          <RowEnd here waiting={0} />
        </Touchable>
        <HomeBoxSwitchRows rows={homes.rows} onOpen={homes.openHome} />
        <AddBoxChoice open={visible} onHome={homes.addHome} />
        <View style={{ height: 1, backgroundColor: theme.colors.line }} />
      </ScrollView>
    </Sheet>
  );
}

function RowWords({ title, line }: { title: string; line: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
      <Text size={15.5} weight={600} numberOfLines={1}>
        {title}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

/** The ticked row's check, else what waits there as a red pill. The row's name says both. */
function RowEnd({ here, waiting }: { here: boolean; waiting: number }) {
  const theme = useTheme();
  if (here) return <Check size={20} color={theme.colors.ink} strokeWidth={2.25} />;
  return waiting > 0 ? <WaitingPill count={waiting} /> : null;
}

/** How much waits there (`bad` with `btnfg`). Decorative: the row's name says it. */
function WaitingPill({ count }: { count: number }) {
  const theme = useTheme();
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={{
        minWidth: 22,
        minHeight: 22,
        paddingHorizontal: 7,
        borderRadius: 999,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: theme.colors.bad,
      }}
    >
      <Text size={12} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1.3}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
