/**
 * The sheet of the person's Whombats (docs/decisions/multi-box.md, docs/app/decisions/whombat-switcher.md), opened from
 * the name button in a tab's top row and from Settings. Under YOUR WHOMBATS: All Whombats first (Chat and Inbox of every
 * Whombat in the app's own tabs), then each Whombat with its mark, where it stands and what waits there, the open
 * one ticked; then Add a Whombat, Manage your Whombats, and the quiet way to Whombat Home, which is its own app
 * (docs/decisions/product-apps.md): the sheet lists no home and counts nothing of theirs. Rows run edge to edge between
 * hairlines, 60dp with 36dp marks, on the raised surface. While All Whombats is on its pool says each Whombat's state
 * and count; otherwise the directory's words do, the open Whombat's Inbox and the phone's shade count what waits (no
 * session is opened just for a count). One model decides the rows and the counts (`boxMenu`, through `sheetView`).
 */
import { useQuery } from '@tanstack/react-query';
import { type SwitcherRow, switcherRows } from '@whombat/client/managed';
import { useWhombat } from '@whombat/client/react';
import { unifiedWords } from '@whombat/client/unified';
import { agentLookOf, api, type HomeOverview } from '@whombat/core';
import { useContext, useEffect, useEffectEvent, useMemo, useState } from 'react';
import { ActivityIndicator, ScrollView, View } from 'react-native';
import { useAllSnapshots, useAllWhombats } from '../all/host';
import { type SheetRow, sheetView } from '../all/model';
import { useBurrowAgent, useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { leaveChecked } from '../data/leaveUnsent';
import { needsYouTabBadge } from '../data/needsYou';
import { useIsOwner } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { useManaged } from '../managed/context';
import { HomeAppSheetRow } from '../managed/HomeAppLink';
import { openHomeProduct } from '../managed/homeProductLink';
import { useElsewhere } from '../push/elsewhereStore';
import { PreviewSendersContext } from '../push/previewSenders';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Check, LayoutGrid, Plus } from '../ui/icons';
import { Button } from '../ui/primitives';
import { Sheet, useAfterSheet } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { WhombatNames } from '../ui/useWhombatNames';
import { AllMark, Mark } from '../ui/whombatButton';
import { type NamedWhombat, whombatNames } from '../ui/whombatNames';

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
}

/** The person's Whombats in a box opened by a person; the demo world's one Whombat in the demo. */
export function WhombatsSheet({ visible, onClose }: WhombatsSheetProps) {
  const managed = useManaged();
  const demo = useBurrowBase().mode === 'fixtures';
  if (managed) return <SheetBody visible={visible} onClose={onClose} />;
  if (demo) return <DemoSheetBody visible={visible} onClose={onClose} />;
  return null;
}

function SheetBody({ visible, onClose }: WhombatsSheetProps) {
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
  const { later, onDismissed } = useAfterSheet();
  const waitingHere = useWaitingHere();
  const agent = useBurrowAgent();
  const agentName = agent?.name ?? null;
  const agentLook = agent ? agentLookOf(agent) : null;
  const previews = useContext(PreviewSendersContext);
  const rememberNames = useEffectEvent((rows: SwitcherRow[]) => previews?.directory(rows));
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
      (list) => {
        if (!live) return;
        const next = switcherRows(list, {
          current,
          known: (d) => whombats.known(d),
          ...(whombats.local && { local: true }),
          locale: rawLocale,
        });
        setRows(next);
        if (!whombats.local) rememberNames(next);
      },
      () => {
        if (live) setFailed(true);
      },
    );
    return () => {
      live = false;
    };
  }, [visible, current, whombats, rawLocale, asks]);
  const on = all?.on === true;
  const enrolled = useContext(WhombatNames);
  const names = useMemo(() => {
    if (!rows || !whombats) return enrolled;
    // Include rows still to set up. The directory can supply a name, never a new pin.
    const boxes = new Map<string, NamedWhombat>(enrolled);
    for (const { device, name, appliance } of rows) {
      const known = whombats.known(device);
      const peerId =
        known && known.peerId === appliance.contentPeerId && known.orgId === appliance.orgId
          ? known.peerId
          : undefined;
      boxes.set(device, { device, name, peerId });
    }
    return whombatNames([...boxes.values()]);
  }, [enrolled, rows, whombats]);
  const view = useMemo(
    () =>
      rows && whombats
        ? sheetView({
            rows: rows.map((row) => ({ ...row, name: names.get(row.device)?.label ?? row.name })),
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
    [rows, names, whombats, on, pool, waitingHere, elsewhere, rawLocale, current, agentName, agentLook],
  );
  if (!managed || !whombats) return null;

  // What a row opens (another Whombat, Manage, Whombat Home) waits until the sheet is down: iOS shows nothing new under a
  // sheet it still shows, and a Whombat opened under it would leave the sheet behind.
  const go = (then: () => void) => {
    onClose();
    later(then);
  };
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
      onDismissed={onDismissed}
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
                  name={names.get(r.device)?.name ?? r.name}
                  device={r.device}
                  accent={r.tint}
                  size={36}
                  online={r.setUp ? null : r.online}
                  ring={theme.colors.sf}
                />
                <RowWords title={r.name} line={r.line} />
                <RowEnd here={r.here} waiting={r.waiting} />
              </Touchable>
            ))}
          </>
        )}
        <Touchable
          onPress={() => leave(whombats.claim)}
          feedback="wash"
          accessibilityRole="button"
          testID="whombat-add"
          style={actionRow(theme)}
        >
          <Plus size={20} color={theme.colors.mut} strokeWidth={2} />
          <Text size={16} weight={500} color={theme.colors.ink2}>
            {w.add}
          </Text>
        </Touchable>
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
        {/* Whombat Home opens in its own app (or the browser); the Whombat shown here stays as it is. */}
        <HomeAppSheetRow onPress={() => go(openHomeProduct)} />
      </ScrollView>
    </Sheet>
  );
}

/**
 * The demo world's sheet: its one Whombat, ticked. Adding a Whombat needs an account, and the demo has no other box,
 * so it shows how the sheet looks and nothing more.
 */
function DemoSheetBody({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const w = unifiedWords(rawLocale).switcher;
  const name = useBurrowName() ?? '';
  return (
    <Sheet
      visible={visible}
      onClose={onClose}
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
          accessibilityState={{ selected: true }}
          accessibilityLabel={`${name}, ${w.thisWhombat}`}
          style={sheetRow(theme)}
        >
          <Mark name={name} size={36} />
          <RowWords title={name} line={w.thisWhombat} />
          <RowEnd here waiting={0} />
        </Touchable>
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

/** An action at the sheet's foot (Add a Whombat, Manage your Whombats): 52dp, its glyph 20 in `mut`, its words in `ink2`. */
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

/** What waits on a Whombat: a mono count on an `ink` pill, news rather than trouble. Decorative: the row says it. */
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
