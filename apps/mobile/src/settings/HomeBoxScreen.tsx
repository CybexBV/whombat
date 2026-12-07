/**
 * Settings → Whombat Home on the phone (docs/decisions/home.md), the web's page in the phone's language: not paired, a
 * card with **Pair a Home box**, which opens a sheet with the six letters on the Home box's screen (three and three,
 * `KXQ MTR`) while Whombat looks for it on the home network; paired, the Home box's card (its version, who paired it,
 * the link's state, from Home API 1.2 the owners' Control switch that pauses all control at once, the link with its
 * key, away from home, who sees Home) and **Unpair the Home box**, which says first what goes. The words, the views and the calls are the shared `@whombat/client/home-box`'s. In the demo world the
 * made-up Home box answers (`fixtures/homeBox.ts`), and the sheet says the letters it shows.
 */
import { type RouteProp, useRoute } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import {
  type HomeBoxApi,
  homeBoxCardView,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeBoxLettersProblem,
  homeBoxSettingsRows,
  homeBoxWaitingLabel,
  homeBoxWords,
  homeControlSettingView,
  homeLettersInput,
  homeLettersReady,
  homeSetupWords,
  PAIR_LETTERS_LENGTH,
  type PairedBox,
} from '@whombat/client/home-box';
import { isFakeHomeBoxWorld } from '@whombat/client/home-box/fake';
import {
  useHomeBoxPairing,
  useHomeBoxSettings,
  useHomeBoxStatus,
  useHomePause,
  useHomePauseSet,
} from '@whombat/client/home-box/react';
import { QUERY_ROOT } from '@whombat/client/query';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Switch, TextInput, View } from 'react-native';
import { useBurrowBase, useBurrowName } from '../data/BurrowProvider';
import { useIsOwner } from '../data/role';
import { toasts } from '../data/toast';
import { demoHomeBox } from '../fixtures/homeBox';
import { useI18n } from '../i18n';
import { Card, ErrorLine, IconTile } from '../managed/ui';
import { useHomeBoxApi } from '../managed/useHomeBox';
import { useAppNavigation } from '../navigation/hooks';
import type { RootStackParamList } from '../navigation/routes';
import { useHomeMe } from '../screens/homeBox/controls';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { House } from '../ui/icons';
import { Button, StatusDot } from '../ui/primitives';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { Touchable } from '../ui/Touchable';
import { HomeBackupsPart, HomeSourcesPart, HomeUnpairedBackups, Part, PartLink } from './HomeBoxSetup';
import { SettingsPage, usePageWords } from './SettingsPages';

export function SettingsHomeBoxScreen() {
  const { rawLocale } = useI18n();
  const w = homeBoxWords(rawLocale);
  const api = useHomeBoxApi();
  useDemoWorld();
  const status = useHomeBoxStatus(api);
  const [sheet, setSheet] = useState<'pair' | 'unpair' | null>(null);
  const theme = useTheme();
  return (
    <SettingsPage
      title={usePageWords().homebox.title}
      refreshing={status.isRefetching}
      onRefresh={() => void status.refetch()}
    >
      {status.isError ? (
        <Card>
          <View style={{ padding: 16, gap: 12 }}>
            <ErrorLine text={w.page.loadError} />
            <Button label={w.page.retry} variant="secondary" onPress={() => void status.refetch()} />
          </View>
        </Card>
      ) : status.data && !status.data.paired ? (
        <>
          <Card>
            <View style={{ padding: 16, gap: 14 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <IconTile icon={House} />
                <View style={{ flex: 1, gap: 2 }}>
                  <Text size={15} weight={600} lh={1.35}>
                    {w.page.unpairedTitle}
                  </Text>
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {w.page.unpairedLine}
                  </Text>
                </View>
              </View>
              <Button label={w.page.pair} onPress={() => setSheet('pair')} />
            </View>
          </Card>
          <HomeUnpairedBackups api={api} />
        </>
      ) : status.data?.paired ? (
        <>
          <Text size={13.5} lh={1.4} color={theme.colors.mut} style={{ paddingHorizontal: 6, marginTop: -8 }}>
            {w.page.ownersOnly}
          </Text>
          <PairedCard api={api} box={status.data} onUnpair={() => setSheet('unpair')} />
        </>
      ) : (
        <ActivityIndicator color={theme.colors.mut} accessibilityLabel={w.pairDialog.looking} />
      )}
      {api ? (
        <>
          <PairSheet api={api} visible={sheet === 'pair'} onClose={() => setSheet(null)} />
          <UnpairSheet api={api} visible={sheet === 'unpair'} onClose={() => setSheet(null)} />
        </>
      ) : null}
    </SettingsPage>
  );
}

/** The demo world's link (`?homeBox=paired`) starts its Home box over in that world. */
function useDemoWorld() {
  const world = useRoute<RouteProp<RootStackParamList, 'SettingsHomeBox'>>().params?.homeBox;
  const { mode, me, clock } = useBurrowBase();
  const qc = useQueryClient();
  useEffect(() => {
    if (mode !== 'fixtures' || !isFakeHomeBoxWorld(world)) return;
    demoHomeBox({ owner: me.name, now: clock }).reset(world);
    // Every Home read goes, not only the status: the new world has its own pause, rooms and values.
    void qc.invalidateQueries({ queryKey: [QUERY_ROOT, 'homeBox'] });
  }, [mode, world, me.name, clock, qc]);
}

/**
 * The Home box's card once it is paired: its head, the link's state, its rows and Unpair. What it reads, its updates,
 * its backups and the wall screens come from the Home box itself: their rows appear once it answers, and stay away
 * while it can't.
 */
function PairedCard({
  api,
  box,
  onUnpair,
}: {
  api: HomeBoxApi | null;
  box: PairedBox;
  onUnpair: () => void;
}) {
  const { rawLocale } = useI18n();
  const { timeZone, clock } = useBurrowBase();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const pageTitle = usePageWords().homebox.title;
  const owner = useIsOwner();
  const words = homeBoxWords(rawLocale);
  const setup = homeSetupWords(rawLocale);
  const w = words.page;
  const view = homeBoxCardView(box, { locale: rawLocale, now: clock(), timeZone });
  const settings = useHomeBoxSettings(api);
  const switching = box.mode === 'switching';
  const rows = settings.data
    ? homeBoxSettingsRows(settings.data, { locale: rawLocale, now: clock(), timeZone }, switching)
    : null;
  const [whole, setWhole] = useState(false);
  const chipColor = view.chip.tone === 'ok' ? theme.colors.ok : theme.colors.warn;
  const key = whole ? view.key.whole : view.key.short;
  return (
    <Card>
      <View style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <IconTile icon={House} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={16.5} weight={700} tracking={-0.01} accessibilityRole="header">
              {w.boxTitle}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.meta}
            </Text>
          </View>
        </View>
        <View
          accessibilityLiveRegion="polite"
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            alignSelf: 'flex-start',
            gap: 6,
            height: 26,
            paddingLeft: 9,
            paddingRight: 11,
            borderRadius: 999,
            backgroundColor: theme.colors.sf2,
          }}
        >
          <StatusDot color={chipColor} label={view.chip.label} size={7} />
          <Text
            size={12.5}
            weight={600}
            color={view.chip.tone === 'ok' ? theme.colors.okText : theme.colors.warnText}
          >
            {view.chip.label}
          </Text>
        </View>
        {view.unreachable ? (
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {view.unreachable}
          </Text>
        ) : null}
      </View>
      {switching && owner ? <ControlPart api={api} reachable={box.link.state === 'connected'} /> : null}
      <Part title={w.link}>
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {w.linkText}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 6 }}>
          <Text size={13} color={theme.colors.mut}>
            {w.itsKey}
          </Text>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={`${w.itsKey}: ${key}. ${whole ? w.shortKey : w.wholeKey}`}
            feedback="wash"
            ringRadius={8}
            hitSlop={{ top: 10, bottom: 10 }}
            onPress={() => setWhole((was) => !was)}
            style={{
              paddingHorizontal: 8,
              paddingVertical: 3,
              borderRadius: 8,
              backgroundColor: theme.colors.sf2,
            }}
          >
            <Text size={13} mono tracking={0.06} color={theme.colors.ink2}>
              {key}
            </Text>
          </Touchable>
        </View>
      </Part>
      <Part title={w.away}>
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {w.awayText}
        </Text>
      </Part>
      {rows ? (
        <>
          <HomeSourcesPart
            api={api}
            title={words.box.reads}
            fallback={
              rows.reads ? (
                <Text size={14} lh={1.5} color={theme.colors.ink2}>
                  {rows.reads}
                </Text>
              ) : null
            }
            after={
              <>
                <Text size={13} lh={1.4} color={theme.colors.mut}>
                  {rows.readsNote}
                </Text>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18 }}>
                  <PartLink
                    label={words.box.readsDevices}
                    onPress={() => navigation.navigate('Home', { tab: 'devices', back: pageTitle })}
                  />
                  {owner ? (
                    <PartLink
                      label={setup.bringIn.menu}
                      onPress={() => navigation.navigate('HomeBringIn', { back: pageTitle })}
                    />
                  ) : null}
                </View>
              </>
            }
          />
          <Part title={words.box.updates}>
            <Text size={14} lh={1.5} color={theme.colors.ink2}>
              {rows.updates}
            </Text>
          </Part>
          {settings.data ? (
            <HomeBackupsPart api={api} title={words.box.backups} settings={settings.data} rows={rows} />
          ) : null}
        </>
      ) : null}
      <Part title={w.whoSees}>
        <Text size={14} lh={1.5} color={theme.colors.ink2}>
          {switching ? w.whoSeesTextSwitching : w.whoSeesText}
        </Text>
      </Part>
      {rows ? (
        <Part title={words.box.wallScreens}>
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            {rows.wallScreens}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {rows.wallScreensNote}
          </Text>
        </Part>
      ) : null}
      <View style={{ padding: 16, gap: 8, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
        <Touchable
          accessibilityRole="button"
          accessibilityLabel={w.unpair}
          feedback="wash"
          ringRadius={12}
          onPress={onUnpair}
          style={{
            minHeight: 44,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line2,
            alignItems: 'center',
            justifyContent: 'center',
            paddingHorizontal: 12,
          }}
        >
          <Text size={15} weight={500} color={theme.colors.bad}>
            {w.unpair}
          </Text>
        </Touchable>
        <Text size={13} lh={1.4} color={theme.colors.mut}>
          {w.unpairNote}
        </Text>
      </View>
    </Card>
  );
}

/**
 * The owners' Control row, first in the Home box's card (Home API 1.2): a switch, on while control works and off while
 * it is paused, that acts at once both ways without asking (it is the stop for when something goes wrong), with what
 * that means under it. Paused, the row takes the amber of a warning.
 */
function ControlPart({ api, reachable }: { api: HomeBoxApi | null; reachable: boolean }) {
  const { rawLocale } = useI18n();
  const { timeZone, clock } = useBurrowBase();
  const theme = useTheme();
  const me = useHomeMe();
  const pause = useHomePause(api, reachable);
  const pauseSet = useHomePauseSet(api);
  const [problem, setProblem] = useState<string | null>(null);
  const view = homeControlSettingView(pause.data, me, { locale: rawLocale, now: clock(), timeZone });
  // While the change goes, the switch stands where it was put.
  const on = pauseSet.isPending && typeof pauseSet.variables === 'boolean' ? !pauseSet.variables : view.on;
  const set = (value: boolean) => {
    setProblem(null);
    pauseSet.mutate(!value, {
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: rawLocale })),
    });
  };
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 13,
        gap: 4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
        backgroundColor: view.on ? theme.colors.sel : tint(theme.colors.warn, 0.09),
      }}
    >
      <Text size={14} weight={600} accessibilityRole="header">
        {view.label}
      </Text>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <View style={{ flex: 1, gap: 2 }} accessibilityLiveRegion="polite">
          <Text size={14} lh={1.5} color={theme.colors.ink2}>
            <Text size={14} lh={1.5} weight={600} color={theme.colors.ink}>
              {view.lead}
            </Text>
            {` ${view.text}`}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {view.note}
          </Text>
        </View>
        <Switch
          value={on}
          onValueChange={set}
          disabled={!api || !reachable || pause.data === undefined}
          accessibilityLabel={view.label}
          accessibilityRole="switch"
          {...switchColors(theme, on)}
        />
      </View>
      <ErrorLine text={problem} />
    </View>
  );
}

/**
 * Pair a Home box: Whombat looks for the Home boxes showing letters while the six are typed; with more than one, the
 * owner picks theirs by its address. A wrong try clears the boxes for the new letters; no Home box found offers Look
 * again.
 */
function PairSheet({ api, visible, onClose }: { api: HomeBoxApi; visible: boolean; onClose: () => void }) {
  const { rawLocale } = useI18n();
  const { mode, me, clock } = useBurrowBase();
  const theme = useTheme();
  const words = homeBoxWords(rawLocale);
  const w = words.pairDialog;
  const { begin, prove } = useHomeBoxPairing(api);
  const [letters, setLetters] = useState('');
  const [chosen, setChosen] = useState<string | null>(null);
  const [problem, setProblem] = useState<{ letters: boolean; text: string } | null>(null);
  const input = useRef<TextInput>(null);
  const beginReset = begin.reset;
  const beginAsk = begin.mutate;
  const proveReset = prove.reset;

  // Opening looks for the Home box at once, while the letters are typed.
  useEffect(() => {
    if (!visible) return;
    setLetters('');
    setChosen(null);
    setProblem(null);
    beginReset();
    proveReset();
    beginAsk();
  }, [visible, beginReset, beginAsk, proveReset]);

  const waiting = begin.data?.waiting ?? [];
  const box = chosen ?? (waiting.length === 1 ? (waiting[0]?.box ?? null) : null);
  const ready = homeLettersReady(letters);
  const noneFound = begin.isSuccess && waiting.length === 0;
  const beginProblem = begin.isError ? homeBoxErrorText(begin.error, { locale: rawLocale }) : null;
  // The demo has no Home box to read the letters from: the sheet says them.
  const demoLetters =
    visible && mode === 'fixtures' ? demoHomeBox({ owner: me.name, now: clock }).box.letters() : null;

  const submit = () => {
    if (!ready || !box || prove.isPending) return;
    setProblem(null);
    prove.mutate(
      { box, letters: ready },
      {
        onSuccess: () => {
          toasts.show(words.done.paired);
          onClose();
        },
        onError: (error) => {
          const code = homeBoxErrorCode(error);
          // New letters on the Home box: the old ones go; a Home box gone from the network is looked for again.
          if (code === 'wrong_letters' || code === 'too_many_tries') {
            setLetters('');
            input.current?.focus();
          }
          if (code === 'no_box_waiting') {
            setChosen(null);
            begin.mutate();
          }
          setProblem({
            letters: homeBoxLettersProblem(error),
            text: homeBoxErrorText(error, { locale: rawLocale }),
          });
        },
      },
    );
  };

  return (
    <Sheet visible={visible} onClose={onClose} label={w.title} maxHeight="92%">
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}>
        <View style={{ gap: 6 }}>
          <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
            {w.title}
          </Text>
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {w.lead}
          </Text>
        </View>
        <View style={{ gap: 6 }}>
          <LetterBoxes
            inputRef={input}
            value={letters}
            label={w.letters}
            invalid={problem?.letters === true}
            onChange={(v) => {
              setLetters(homeLettersInput(v));
              if (problem?.letters) setProblem(null);
            }}
            onSubmit={submit}
          />
          {demoLetters ? (
            <Text size={12.5} color={theme.colors.mut} style={{ paddingHorizontal: 2 }}>
              {w.demoLetters.replace('{letters}', `${demoLetters.slice(0, 3)} ${demoLetters.slice(3)}`)}
            </Text>
          ) : null}
        </View>
        <ErrorLine text={problem?.text} />
        <Text size={13} lh={1.5} color={theme.colors.mut}>
          {w.note}
        </Text>
        {begin.isPending ? (
          <Text size={13} color={theme.colors.mut} accessibilityLiveRegion="polite">
            {w.looking}
          </Text>
        ) : null}
        {waiting.length > 1 ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={w.which} style={{ gap: 6 }}>
            <Text size={13} color={theme.colors.mut}>
              {w.which}
            </Text>
            {waiting.map((b) => {
              const label = homeBoxWaitingLabel(b.address, rawLocale);
              const on = box === b.box;
              return (
                <Touchable
                  key={b.box}
                  accessibilityRole="radio"
                  accessibilityState={{ checked: on }}
                  accessibilityLabel={label}
                  feedback="wash"
                  ringRadius={12}
                  onPress={() => setChosen(b.box)}
                  style={{
                    minHeight: 44,
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 10,
                    paddingHorizontal: 12,
                    borderRadius: 12,
                    borderWidth: on ? 2 : 1,
                    borderColor: on ? theme.colors.ink : theme.colors.line2,
                  }}
                >
                  <Text size={14} mono>
                    {label}
                  </Text>
                </Touchable>
              );
            })}
          </View>
        ) : null}
        {noneFound || beginProblem ? (
          <View
            accessibilityLiveRegion="assertive"
            style={{ gap: 10, padding: 12, borderRadius: 14, backgroundColor: theme.colors.sf2 }}
          >
            <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
              {beginProblem ?? words.errors.noBox}
            </Text>
            <Button label={w.lookAgain} variant="secondary" onPress={() => begin.mutate()} />
          </View>
        ) : null}
        <View style={{ gap: 6, marginTop: 4 }}>
          <Button
            label={prove.isPending ? w.busy : w.submit}
            size="lg"
            busy={prove.isPending}
            disabled={!ready || !box}
            onPress={submit}
          />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

/** Unpair the Home box?: what goes, what the Home box keeps, then Unpair. */
function UnpairSheet({ api, visible, onClose }: { api: HomeBoxApi; visible: boolean; onClose: () => void }) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const whombat = useBurrowName() ?? '';
  const words = homeBoxWords(rawLocale);
  const w = words.unpairDialog;
  const { unpair } = useHomeBoxPairing(api);
  const [problem, setProblem] = useState<string | null>(null);
  const reset = unpair.reset;
  useEffect(() => {
    if (!visible) return;
    setProblem(null);
    reset();
  }, [visible, reset]);
  const fillName = (text: string) => text.replaceAll('{whombat}', whombat);
  const go = () =>
    unpair.mutate(undefined, {
      onSuccess: () => {
        toasts.show(words.done.unpaired);
        onClose();
      },
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: rawLocale })),
    });
  return (
    <Sheet visible={visible} onClose={onClose} label={w.title}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 12 }}>
        <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
          {w.title}
        </Text>
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {fillName(w.leaves)}
        </Text>
        <View style={{ gap: 4, paddingLeft: 4 }}>
          {[w.section, w.widgets, fillName(w.kept)].map((line) => (
            <View key={line} style={{ flexDirection: 'row', gap: 8 }}>
              <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
                •
              </Text>
              <Text size={14.5} lh={1.5} color={theme.colors.ink2} style={{ flex: 1 }}>
                {line}
              </Text>
            </View>
          ))}
        </View>
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {w.keeps}
        </Text>
        <ErrorLine text={problem} />
        <View style={{ gap: 6, marginTop: 4 }}>
          <Button
            label={unpair.isPending ? w.busy : w.submit}
            size="lg"
            busy={unpair.isPending}
            onPress={go}
          />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

/**
 * The six boxes, three and three as the Home box shows them: one field over them takes the typing (TalkBack reads it
 * as “The six letters” with what's typed), and the boxes show each letter, the next one to type outlined.
 */
function LetterBoxes({
  value,
  label,
  invalid,
  onChange,
  onSubmit,
  inputRef,
}: {
  value: string;
  label: string;
  invalid: boolean;
  onChange: (v: string) => void;
  onSubmit: () => void;
  inputRef: React.Ref<TextInput>;
}) {
  const theme = useTheme();
  const [focused, setFocused] = useState(false);
  const box = (i: number) => {
    const next = focused && i === Math.min(value.length, PAIR_LETTERS_LENGTH - 1);
    return (
      <View
        key={i}
        style={{
          flex: 1,
          height: 54,
          borderRadius: 12,
          borderWidth: next ? 2 : 1,
          borderColor: next ? theme.colors.ink : invalid ? theme.colors.bad : theme.colors.line2,
          backgroundColor: theme.colors.sf,
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        <Text size={22} weight={500} mono>
          {value[i] ?? ''}
        </Text>
      </View>
    );
  };
  return (
    <View>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ flexDirection: 'row', gap: 14 }}
      >
        <View style={{ flex: 1, flexDirection: 'row', gap: 6 }}>{[0, 1, 2].map(box)}</View>
        <View style={{ flex: 1, flexDirection: 'row', gap: 6 }}>{[3, 4, 5].map(box)}</View>
      </View>
      <TextInput
        ref={inputRef}
        value={value}
        onChangeText={onChange}
        onFocus={() => setFocused(true)}
        onBlur={() => setFocused(false)}
        onSubmitEditing={onSubmit}
        accessibilityLabel={label}
        autoFocus
        autoCapitalize="characters"
        autoCorrect={false}
        autoComplete="off"
        spellCheck={false}
        caretHidden
        contextMenuHidden
        returnKeyType="done"
        maxLength={16}
        // All but unseen, yet there: it takes the touches and the typing. Android draws a transparent text colour
        // anyway, and hides a view at opacity 0 from TalkBack.
        style={{ position: 'absolute', top: 0, left: 0, right: 0, height: 54, opacity: 0.02 }}
      />
    </View>
  );
}
