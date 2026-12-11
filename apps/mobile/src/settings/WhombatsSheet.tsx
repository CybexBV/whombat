/**
 * The switcher's sheet (docs/app/decisions/whombat-switcher.md, “All Whombats in the phone's own tabs”), opened from the
 * Whombat button in a tab's top row and from Settings. Under YOUR WHOMBATS: All Whombats first (Chat and Inbox of every
 * Whombat in the app's own tabs) with what waits on all of them, then each Whombat with its letter mark, where it
 * stands and what waits there, the open one ticked; then the person's Whombat Home boxes, each once with a house
 * (docs/decisions/home.md) under YOUR HOMES; then Add a box (a Whombat or a Whombat Home) and Manage your Whombats, as the
 * Home box mock's phone sheet draws them. Rows run edge to edge between hairlines, 60dp with 36dp marks, on the raised
 * surface. While a Home box is open, the Whombat that carries it isn't ticked and says its state, never “This
 * Whombat”. While All Whombats is on its pool says each Whombat's state and count; otherwise the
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
import { leaveChecked } from '../data/leaveUnsent';
import { needsYouTabBadge } from '../data/needsYou';
import { useIsOwner } from '../data/role';
import { AddBoxChoice } from '../homeBoxApp/AddBoxChoice';
import { useHomeDevice } from '../homeBoxApp/device';
import { useHomeBoxes } from '../homeBoxApp/entries';
import { useHomeBoxScope } from '../homeBoxApp/here';
import { useOpenHomePages } from '../homeBoxApp/over';
import { HomeBoxSwitchRows } from '../homeBoxApp/SwitchRows';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { useElsewhere } from '../push/useElsewhere';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, LayoutGrid } from '../ui/icons';
import { Button } from '../ui/primitives';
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
 * The person's Home boxes after their Whombats, each once (docs/decisions/home.md): a tap opens one on its own pages
 * over the Whombat, once the sheet is down. And Add a box, a Whombat or a Whombat Home.
 */
function useHomeRows(onClose: () => void, current: string | null) {
  const { rawLocale } = useI18n();
  const homes = useHomeBoxes();
  const openPages = useOpenHomePages();
  const { later, onDismissed } = useAfterSheet();
  const openBox = useHomeBoxScope()?.box ?? null;
  const rows = homeSwitchRows(homes.entries, openBox, rawLocale, current);
  const open = (then: () => void) => {
    onClose();
    later(then);
  };
  return {
    rows,
    /** A Home box is open: no Whombat is “This Whombat” then. */
    inHome: openBox !== null,
    onDismissed,
    /** Closes the sheet and runs `then` once it is down. */
    open,
    openHome: (box: string) => open(() => openPages({ screen: 'box', box })),
    addHome: () => open(() => openPages({ screen: 'add' })),
  };
}

function SheetBody({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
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
  // The list didn't come: said so with Try again, rather than an empty list.
  const [failed, setFailed] = useState(false);
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    if (!visible || !whombats) return;
    let live = true;
    // `asks` is read so Try again asks once more.
    void asks;
    setFailed(false);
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
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [visible, current, whombats, rawLocale, asks]);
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

  // What a row opens (another Whombat, its pages, Manage) waits until the sheet is down: iOS shows nothing new under a
  // sheet it still shows, and a Whombat opened under it would leave the sheet behind.
  const go = homes.open;
  // Leaving this Whombat: messages it hasn't sent yet are asked about first, with the sheet still up (they'd be lost).
  const leave = (then: () => void) => leaveChecked(() => go(then));
  // A Whombat of its own: All Whombats closes, and another Whombat opens in place of this one.
  const pick = (r: SheetRow) => {
    if (r.device === current) return go(() => all?.leave());
    leave(() => {
      all?.leave();
      whombats.open(r.appliance);
    });
  };
  const row = sheetRow(theme);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={homes.onDismissed}
      title={w.kicker}
      label={w.yourWhombats}
      maxHeight="80%"
      surface="sf"
    >
      <ScrollView>
        {view === null && failed ? (
          <View
            style={{ ...row, flexDirection: 'column', alignItems: 'stretch', gap: 12, paddingVertical: 16 }}
          >
            <Text size={15} lh={1.45} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {tMobile('settings.whombats.listFailed')}
            </Text>
            <Button
              label={tMobile('settings.whombats.retry')}
              variant="secondary"
              onPress={() => setAsks((n) => n + 1)}
            />
          </View>
        ) : view === null ? (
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
                <AllMark size={36} />
                <RowWords title={view.all.label} line={view.all.line} />
                {/* No count here: it is only the rows' below added up. */}
                <RowEnd here={view.all.here} waiting={0} />
              </Touchable>
            ) : null}
            {view.rows.map((r) => {
              // While a Home box is open, the Whombat that carries it says its state.
              const here = r.here && !homes.inHome;
              const line = r.here && homes.inHome ? (r.online ? w.online : w.offline) : r.line;
              return (
                <Touchable
                  key={r.device}
                  onPress={() => pick(r)}
                  feedback="wash"
                  accessibilityRole="button"
                  accessibilityState={{ selected: here }}
                  accessibilityLabel={r.here && homes.inHome ? `${r.name}, ${line}` : r.label}
                  testID={`whombat-${r.device}`}
                  style={row}
                >
                  <Mark
                    name={r.name}
                    accent={r.tint}
                    size={36}
                    soft
                    online={r.setUp ? null : r.online}
                    agent={r.agent}
                    ring={theme.colors.sf}
                  />
                  <RowWords title={r.name} line={line} />
                  <RowEnd here={here} waiting={r.waiting} />
                </Touchable>
              );
            })}
          </>
        )}
        <HomeBoxSwitchRows rows={homes.rows} onOpen={homes.openHome} />
        <AddBoxChoice open={visible} onWhombat={() => leave(whombats.claim)} onHome={homes.addHome} />
        <Touchable
          onPress={() => leave(() => managed.switchAppliance())}
          feedback="wash"
          accessibilityRole="button"
          style={actionRow(theme)}
        >
          <LayoutGrid size={20} color={theme.colors.mut} strokeWidth={2} />
          <Text size={16} weight={500} color={theme.colors.ink2}>
            {w.manage}
          </Text>
        </Touchable>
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
      surface="sf"
    >
      <ScrollView>
        <Touchable
          onPress={onClose}
          feedback="wash"
          accessibilityRole="button"
          accessibilityState={{ selected: !homes.inHome }}
          accessibilityLabel={`${name}, ${homes.inHome ? w.online : w.thisWhombat}`}
          style={sheetRow(theme)}
        >
          <Mark name={name} accent={null} size={36} soft online={null} agent={null} ring={theme.colors.sf} />
          <RowWords title={name} line={homes.inHome ? w.online : w.thisWhombat} />
          <RowEnd here={!homes.inHome} waiting={0} />
        </Touchable>
        <HomeBoxSwitchRows rows={homes.rows} onOpen={homes.openHome} />
        <AddBoxChoice open={visible} onHome={homes.addHome} />
      </ScrollView>
    </Sheet>
  );
}

type Theme = ReturnType<typeof useTheme>;

/** A box's row in the sheet: edge to edge under a hairline, 60dp, a 36dp mark 14 before its words. */
export function sheetRow(theme: Theme) {
  return {
    minHeight: 60,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
    paddingVertical: 10,
    paddingHorizontal: 22,
    borderTopWidth: 1,
    borderTopColor: theme.colors.line,
  } as const;
}

/** An action at the sheet's foot (Add a box, Manage your Whombats): 52dp, its glyph 20 in `mut`, its words in `ink2`. */
export function actionRow(theme: Theme) {
  return { ...sheetRow(theme), minHeight: 52 } as const;
}

function RowWords({ title, line }: { title: string; line: string }) {
  const theme = useTheme();
  return (
    <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
      <Text size={16} weight={600} numberOfLines={1}>
        {title}
      </Text>
      <Text size={14} lh={1.4} color={theme.colors.mut} numberOfLines={1}>
        {line}
      </Text>
    </View>
  );
}

/** The ticked row's check, else what waits there as a count. The row's name says both. */
function RowEnd({ here, waiting }: { here: boolean; waiting: number }) {
  const theme = useTheme();
  if (here) return <Check size={18} color={theme.colors.ink2} strokeWidth={2.25} />;
  return waiting > 0 ? <WaitingPill count={waiting} /> : null;
}

/**
 * How much waits there, on an `ink` pill in Chat's unread colours: news, not trouble (red says something is broken).
 * Decorative: the row's name says it.
 */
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
        backgroundColor: theme.colors.ink,
      }}
    >
      <Text size={12} weight={700} mono color={theme.colors.btnfg} maxFontSizeMultiplier={1.3}>
        {count > 99 ? '99+' : String(count)}
      </Text>
    </View>
  );
}
