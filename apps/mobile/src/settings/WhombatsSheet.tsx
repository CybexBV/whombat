/**
 * The sheet of the person's boxes (docs/decisions/multi-box.md, docs/app/decisions/whombat-switcher.md), opened from the
 * name button in a tab's top row, from Settings and from a home's pages. Under YOUR WHOMBATS: All Whombats first (Chat
 * and Inbox of every Whombat in the app's own tabs), then each Whombat with its letter mark, where it stands and what
 * waits there, the open one ticked; then the person's homes, each once with a house under YOUR HOMES, its line from what
 * the phone just saw of it and what it sent as a count; then Add a box (a Whombat or a home) and Manage (“Manage your
 * boxes” with both kinds). Rows run edge to edge between hairlines, 60dp with 36dp marks, on the raised surface. While a
 * home's pages are open, the home is ticked and every Whombat is one of the others, the one under the pages included.
 * While All Whombats is on its pool says each Whombat's state and count; otherwise the directory's words do, the open
 * Whombat's Inbox and the phone's shade count what waits (no session is opened just for a count). One model decides
 * the rows and the counts (`boxMenu`, through `sheetView`). Each mark wears its agent's small head, as the phone last
 * saw that agent, so the person sees whose it is.
 */
import { useQuery } from '@tanstack/react-query';
import { homeBoxAppWords, homeSwitchRows } from '@whombat/client/home-box-app';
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
import { warmHomeBox } from '../homeBoxApp/held';
import { useHomeBoxScope } from '../homeBoxApp/here';
import { useOpenHomePages } from '../homeBoxApp/over';
import { HomeBoxSwitchRows, phoneHomeSeen, WaitingPill } from '../homeBoxApp/SwitchRows';
import { connectHomeBox } from '../homeBoxApp/scope';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { type Elsewhere, sendPushNames, useElsewhere } from '../push/elsewhereStore';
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

export interface WhombatsSheetProps {
  visible: boolean;
  onClose: () => void;
  /** The home whose pages are open, when the place under them draws the sheet; else the scope's home, if any. */
  home?: string | null;
  /** Closes the home's pages, so a Whombat picked here shows. */
  back?: () => void;
}

export function WhombatsSheet({ visible, onClose, home, back }: WhombatsSheetProps) {
  const managed = useManaged();
  const demo = useHomeDevice()?.demo ?? null;
  const scoped = useHomeBoxScope()?.box ?? null;
  const open = home !== undefined ? home : scoped;
  if (managed) return <SheetBody visible={visible} onClose={onClose} home={open} back={back} />;
  if (demo) return <DemoSheetBody visible={visible} onClose={onClose} />;
  return <HomesSheetBody visible={visible} onClose={onClose} home={open} />;
}

/**
 * The person's homes and what opens them: a tap opens a home's own pages over this place, once the sheet is down; Add
 * a box offers a Whombat or a home. What a home sent waits on its row.
 */
function useHomeRows(onClose: () => void, open: string | null, elsewhere: Elsewhere) {
  const { rawLocale } = useI18n();
  const device = useHomeDevice();
  const homes = useHomeBoxes();
  const openPages = useOpenHomePages();
  const { later, onDismissed } = useAfterSheet();
  const rows = homeSwitchRows(homes.entries, open, rawLocale, {
    app: 'phone',
    seen: phoneHomeSeen,
    waiting: (box) => elsewhere.ofHome(box)?.count ?? 0,
  });
  const after = (then: () => void) => {
    onClose();
    later(then);
  };
  return {
    entries: homes.entries,
    rows,
    onDismissed,
    /** Closes the sheet and runs `then` once it is down. */
    after,
    openHome: (box: string) => {
      if (box === open) {
        onClose();
        return;
      }
      // Start warming the Home connection, encrypted snapshot, and HomeOnlyRoot bundle immediately while the sheet animates down.
      if (device && !device.demo) {
        const entry = homes.entries.find((e) => e.box === box) ?? null;
        const latest = { current: { entry, locale: rawLocale } };
        warmHomeBox(box, () => connectHomeBox(box, device, latest));
        try {
          require('../homeBoxApp/HomeOnlyRoot');
        } catch {
          // Loaded on mount if deferred in test environments.
        }
      }
      after(() => openPages({ screen: 'box', box }));
    },
    addHome: () => after(() => openPages({ screen: 'add' })),
  };
}

function SheetBody({
  visible,
  onClose,
  home,
  back,
}: Omit<WhombatsSheetProps, 'home'> & { home: string | null }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t: tMobile } = useMobileT();
  const w = unifiedWords(rawLocale).switcher;
  const managed = useManaged();
  const all = useAllWhombats();
  const pool = useAllSnapshots();
  const current = managed?.applianceId ?? '';
  const whombats = managed?.whombats ?? null;
  const elsewhere = useElsewhere(current || null, home);
  const waitingHere = useWaitingHere();
  const agent = useBurrowAgent();
  const agentName = agent?.name ?? null;
  const agentLook = agent ? agentLookOf(agent) : null;
  const homes = useHomeRows(onClose, home, elsewhere);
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
            homes: homes.entries,
            home,
            homeWaiting: (box) => elsewhere.ofHome(box)?.count ?? 0,
            seen: phoneHomeSeen,
            locale: rawLocale,
          })
        : null,
    [
      rows,
      whombats,
      on,
      pool,
      waitingHere,
      elsewhere,
      rawLocale,
      current,
      agentName,
      agentLook,
      homes.entries,
      home,
    ],
  );
  // Android names the box a notification came from when there is more than one: the list it just read says the names.
  useEffect(() => {
    if (!view) return;
    sendPushNames(
      view.rows.filter((r) => !r.setUp).map((r) => ({ device: r.device, name: r.name })),
      homes.entries.flatMap((e) => {
        const device = elsewhere.homeDevice(e.box);
        return device && e.name ? [{ device, name: e.name }] : [];
      }),
    );
  }, [view, homes.entries, elsewhere]);
  if (!managed || !whombats) return null;

  // What a row opens (another Whombat, its pages, Manage) waits until the sheet is down: iOS shows nothing new under a
  // sheet it still shows, and a Whombat opened under it would leave the sheet behind. A home's pages close first.
  const go = (then: () => void) =>
    homes.after(() => {
      back?.();
      then();
    });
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
                  size={36}
                  soft
                  online={r.setUp ? null : r.online}
                  agent={r.agent}
                  ring={theme.colors.sf}
                />
                <RowWords title={r.name} line={r.line} />
                <RowEnd here={r.here} waiting={r.waiting} />
              </Touchable>
            ))}
          </>
        )}
        <HomeBoxSwitchRows rows={view?.homes ?? homes.rows} onOpen={homes.openHome} />
        <AddBoxChoice open={visible} onWhombat={() => leave(whombats.claim)} onHome={homes.addHome} />
        <Touchable
          onPress={() => leave(() => managed.switchAppliance())}
          feedback="wash"
          accessibilityRole="button"
          style={actionRow(theme)}
        >
          <LayoutGrid size={20} color={theme.colors.mut} strokeWidth={2} />
          <Text size={16} weight={500} color={theme.colors.ink2}>
            {view?.manage ?? w.manage}
          </Text>
        </Touchable>
      </ScrollView>
    </Sheet>
  );
}

/**
 * A person with homes and no Whombat on this phone (a home's pages opened by themselves): their homes, the open one
 * ticked, and Add a box's home.
 */
function HomesSheetBody({
  visible,
  onClose,
  home,
}: Omit<WhombatsSheetProps, 'home' | 'back'> & { home: string | null }) {
  const { rawLocale } = useI18n();
  const words = homeBoxAppWords(rawLocale).menu;
  const elsewhere = useElsewhere(null, home);
  const homes = useHomeRows(onClose, home, elsewhere);
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
      onDismissed={homes.onDismissed}
      title={words.kicker}
      label={words.homes}
      maxHeight="80%"
      surface="sf"
    >
      <ScrollView>
        <HomeBoxSwitchRows rows={homes.rows} onOpen={homes.openHome} kicker={false} />
        <AddBoxChoice open={visible} onHome={homes.addHome} />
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
  const inHome = useHomeBoxScope()?.box ?? null;
  const elsewhere = useElsewhere(null, inHome);
  const homes = useHomeRows(onClose, inHome, elsewhere);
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
          accessibilityState={{ selected: inHome === null }}
          accessibilityLabel={`${name}, ${inHome !== null ? w.online : w.thisWhombat}`}
          style={sheetRow(theme)}
        >
          <Mark name={name} accent={null} size={36} soft online={null} agent={null} ring={theme.colors.sf} />
          <RowWords title={name} line={inHome !== null ? w.online : w.thisWhombat} />
          <RowEnd here={inHome === null} waiting={0} />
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
