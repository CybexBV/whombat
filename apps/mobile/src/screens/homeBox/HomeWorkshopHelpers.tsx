/**
 * Helpers and events from outside on the phone's Automations tab (Home API 2.21, `rules.workshop`): every helper with
 * what it reads now and what it is, a switch, number, choice, line of text or timer to set by hand, Edit and Remove;
 * then the webhooks, MQTT messages and calendars the Home box's operator set up, with the automations that hear each
 * and the fields they read, which only the owner changes. Each save can be undone for a while from the card at the
 * top. Shown to owners and admins on the home network or the box's own Link; `useHomeWorkshopHelpers` makes the calls.
 *
 * On a Home box at 2.29 (`rules.helpers`) a helper may also be a counter, counted down, up, reset or set by hand, or a
 * number without a unit, and a card says what the last Bring in did with each helper it found, those that need a
 * person first, with Change to open the helper's form. While the session is away nothing can be sent.
 */
import {
  fillWords,
  type HelperSetTo,
  type HomeAppApi,
  type HomeConnectionState,
  type HomeRole,
  helperCounterTo,
  helperCountTo,
  helperNumberTo,
  helperTextTo,
  helperValueChoicesOf,
  homeWorkshopHelpersShown,
  type RulesHelperSetTo,
} from '@whombat/client/home-box-app';
import { useHomeWorkshopHelpers } from '@whombat/client/home-box-app/react';
import Camera from 'lucide-react-native/icons/camera';
import Hash from 'lucide-react-native/icons/hash';
import Import from 'lucide-react-native/icons/import';
import RadioTower from 'lucide-react-native/icons/radio-tower';
import Sigma from 'lucide-react-native/icons/sigma';
import Tally5 from 'lucide-react-native/icons/tally-5';
import Timer from 'lucide-react-native/icons/timer';
import Type from 'lucide-react-native/icons/type';
import Webhook from 'lucide-react-native/icons/webhook';
import { type ReactNode, useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
import { HomeEventsSetup } from '../../homeBoxApp/HomeEventsSetup';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { useI18n } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField } from '../../ui/formField';
import {
  CalendarClock,
  CalendarDays,
  ListChecks,
  type LucideIcon,
  Plus,
  SlidersHorizontal,
  ToggleRight,
  Undo2,
} from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { HelperFormNative } from './HomeWorkshopHelpersForm';
import { HomeCard, HomeCardHead, HomeDot, HomeIconTile, HomeSmallButton } from './parts';
import { HomeRuleNote, HomeRuleSwitch } from './rules';
import { useHomeEditorChoices, useHomeRulesHere } from './rulesHere';

type OpenSession = Extract<HomeConnectionState, { phase: 'open' }>;
type Hook = ReturnType<typeof useHomeWorkshopHelpers>;
type HelperView = Hook['helpers']['rows'][number];
type SourceView = Hook['sources']['rows'][number];
type Imported = NonNullable<Hook['imported']>;
type ImportedView = Imported['rows'][number];

const KIND_ICONS: Record<HelperView['kind'], LucideIcon> = {
  toggle: ToggleRight,
  number: Hash,
  choice: ListChecks,
  text: Type,
  timer: Timer,
  schedule: CalendarClock,
  derived: Sigma,
  counter: Tally5,
};
const SOURCE_ICONS: Record<SourceView['row']['kind'], LucideIcon> = {
  camera: Camera,
  webhook: Webhook,
  mqtt: RadioTower,
  calendar: CalendarDays,
};

/**
 * Helpers and events from outside for the Home box the Automations tab is about; nothing for a member, through a
 * Whombat, or on a Home box below 2.21. Mount it on the tab.
 */
export function HomeWorkshopHelpers({ timeZone }: { timeZone?: string | undefined } = {}) {
  const scope = useHomeBoxScope();
  const rules = useHomeRulesHere();
  const { rawLocale } = useI18n();
  const choices = useHomeEditorChoices(rules);
  const values = useMemo(() => helperValueChoicesOf(choices), [choices]);
  // Remembered while the session is away, so a half-filled form doesn't go with a short reconnect.
  const last = useRef<(Pick<OpenSession, 'api' | 'route'> & { box: string }) | null>(null);
  if (last.current?.box !== scope?.box) last.current = null;
  if (scope?.state.phase === 'open')
    last.current = { box: scope.box, api: scope.state.api, route: scope.state.route };
  if (
    !scope ||
    !rules ||
    !homeWorkshopHelpersShown({ role: rules.role, api: last.current?.api, route: last.current?.route })
  )
    return null;
  return (
    <HomeWorkshopHelpersPanel
      key={scope.box}
      app={rules.app}
      locale={rawLocale}
      role={rules.role}
      values={values}
      minor={last.current?.api.major === 2 ? last.current.api.minor : null}
      offline={scope.state.phase !== 'open'}
      setup={<HomeEventsSetup here={scope} o={{ locale: rawLocale, ...(timeZone ? { timeZone } : {}) }} />}
      {...(timeZone ? { timeZone } : {})}
    />
  );
}

/** The cards for one Home box's session; mount it keyed by the Home box. */
export function HomeWorkshopHelpersPanel({
  app,
  locale,
  role,
  values,
  timeZone,
  minor = null,
  offline = false,
  setup = null,
}: {
  app: HomeAppApi;
  locale: string;
  role: HomeRole | null;
  values?: Parameters<typeof useHomeWorkshopHelpers>[1]['values'];
  /** The time zone the runs on the tab use, so events say their time alike. */
  timeZone?: string;
  /** The minor of Home API 2 the session agreed: from 2.29 counters, numbers without a unit and Bring in's outcomes. */
  minor?: number | null;
  /** The session is away now: nothing can be sent. */
  offline?: boolean;
  /** What the owner sets up to start a routine (2.60), above who may hear it. */
  setup?: ReactNode;
}) {
  const h = useHomeWorkshopHelpers(app, {
    locale,
    role,
    minor,
    offline,
    ...(values ? { values } : {}),
    ...(timeZone ? { timeZone } : {}),
  });
  // Live regions reach TalkBack; VoiceOver hears the same outcome once.
  const said = h.notice?.text ?? null;
  useEffect(() => {
    if (Platform.OS === 'ios' && said) AccessibilityInfo.announceForAccessibility(said);
  }, [said]);
  return (
    <View style={{ gap: 16 }}>
      {h.offline ? <HomeRuleNote text={h.offline} /> : null}
      <Outcome h={h} />
      <Helpers h={h} />
      {h.imported ? <ImportedHelpers h={h} imported={h.imported} /> : null}
      {setup}
      <Sources h={h} />
    </View>
  );
}

function Outcome({ h }: { h: Hook }) {
  const theme = useTheme();
  const { notice, undo } = h;
  if (!notice && !undo) return null;
  const problem = notice?.tone === 'problem';
  return (
    <View
      style={{
        gap: 10,
        padding: 14,
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
      }}
    >
      {notice ? (
        problem ? (
          <HomeRuleNote text={notice.text} />
        ) : (
          <Text weight={600} lh={1.45} accessibilityLiveRegion="polite">
            {notice.text}
          </Text>
        )
      ) : null}
      {undo ? (
        <>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {undo.until}
          </Text>
          <Button
            wrap
            variant="secondary"
            icon={Undo2}
            label={h.words.undo.button}
            busy={undo.busy}
            disabled={(!!h.busy && !undo.busy) || !!h.offline}
            onPress={() => void undo.run()}
          />
        </>
      ) : null}
      <HomeSmallButton
        ghost
        label={h.words.undo.dismiss}
        disabled={undo?.busy}
        onPress={() => {
          h.dismissNotice();
          undo?.dismiss();
        }}
      />
    </View>
  );
}

function Helpers({ h }: { h: Hook }) {
  const theme = useTheme();
  const w = h.words;
  const list = h.helpers;
  const editing = h.editor;
  return (
    <HomeCard>
      <HomeCardHead icon={SlidersHorizontal} title={w.title} sub={w.intro} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        {editing?.isNew ? (
          <HelperFormNative h={h} editor={editing} />
        ) : (
          <Button
            wrap
            variant="secondary"
            icon={Plus}
            label={w.add}
            disabled={!!h.busy || !!h.offline || list.full}
            onPress={() => h.startNew()}
          />
        )}
        {list.full ? (
          <Text size={13.5} lh={1.45} color={theme.colors.mut}>
            {list.fullText}
          </Text>
        ) : null}
        {list.loading ? (
          <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
            {w.loading}
          </Text>
        ) : list.error ? (
          <>
            <HomeRuleNote text={list.error} />
            <Button wrap variant="secondary" label={w.retry} onPress={list.retry} />
          </>
        ) : list.rows.length === 0 && !editing?.isNew ? (
          <Text lh={1.45} color={theme.colors.ink2}>
            {w.empty}
          </Text>
        ) : (
          list.rows.map((row, i) => <HelperItem key={row.helper} h={h} row={row} first={i === 0} />)
        )}
      </View>
    </HomeCard>
  );
}

function HelperItem({ h, row, first }: { h: Hook; row: HelperView; first: boolean }) {
  const theme = useTheme();
  const w = h.words;
  const editing = h.editor && !h.editor.isNew && h.editor.draft.helper === row.helper ? h.editor : null;
  const removing = h.removing?.helper === row.helper ? h.removing : null;
  return (
    <View
      style={{
        gap: 10,
        paddingTop: first ? 4 : 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <HomeIconTile icon={KIND_ICONS[row.kind]} size={34} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={15} weight={600}>
            {row.name}
          </Text>
          {row.fromBringIn ? (
            <Text size={12.5} weight={500} color={theme.colors.ink2}>
              {w.fromBringIn}
            </Text>
          ) : null}
          <Text size={13} lh={1.4} color={theme.colors.mut}>{`${row.kindName} · ${row.about}`}</Text>
          <Text size={12.5} color={theme.colors.mut}>
            {row.used}
          </Text>
        </View>
        {/* A line of text wraps in its own column instead of squeezing the name. */}
        <Text
          size={14}
          mono
          weight={500}
          accessibilityLabel={`${row.name}: ${row.reading}`}
          style={{ maxWidth: '45%', textAlign: 'right' }}
        >
          {row.reading}
        </Text>
      </View>
      {row.problem ? <HomeRuleNote text={row.problem} /> : null}
      <Hand h={h} row={row} />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <HomeSmallButton
          label={w.act.edit}
          accessibilityLabel={`${w.act.edit} ${row.name}`}
          disabled={!!h.busy || !!h.offline || !!editing}
          onPress={() => h.startEdit(row.helper)}
        />
        <HomeSmallButton
          ghost
          label={w.act.remove}
          accessibilityLabel={`${w.act.remove} ${row.name}`}
          disabled={!!h.busy || !!h.offline || !!removing}
          onPress={() => h.askRemove(row.helper)}
        />
      </View>
      {removing ? (
        <View
          style={{ gap: 10, padding: 12, borderRadius: 12, backgroundColor: theme.colors.sf2 }}
          accessibilityRole="alert"
        >
          <Text lh={1.45} accessibilityLiveRegion="polite">
            {removing.text}
          </Text>
          {removing.used ? null : (
            <Button
              wrap
              label={w.remove.yes}
              busy={removing.busy}
              disabled={!!h.offline}
              onPress={() => void h.confirmRemove()}
            />
          )}
          <Button wrap variant="secondary" label={w.remove.no} disabled={removing.busy} onPress={h.keep} />
        </View>
      ) : null}
      {editing ? <HelperFormNative h={h} editor={editing} /> : null}
    </View>
  );
}

/** What a person sets by hand: a switch, a number, a choice, a line of text, a timer's or a counter's buttons. */
function Hand({ h, row }: { h: Hook; row: HelperView }) {
  const theme = useTheme();
  const w = h.words;
  const [typed, setTyped] = useState('');
  const [minutes, setMinutes] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const spec = row.row.spec;
  const busy = !!h.busy || !!h.offline;
  const send = (to: HelperSetTo | RulesHelperSetTo) => void h.set(row.helper, to);
  switch (row.hand) {
    case 'toggle':
      return (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
          <Text size={14} weight={600} style={{ flex: 1 }}>
            {row.on ? w.reading.on : w.reading.off}
          </Text>
          <HomeRuleSwitch
            label={row.name}
            on={row.on === true}
            pending={row.busy ? (row.on ? 'off' : 'on') : null}
            onPress={(on) => {
              if (!busy) send({ kind: 'toggle', on });
            }}
          />
        </View>
      );
    case 'number': {
      if (spec.kind !== 'number') return null;
      const r = spec.range;
      return (
        <View style={{ gap: 8 }}>
          <FormField
            label={fillWords(w.setNumber.label, { name: row.name })}
            value={typed}
            keyboardType="numbers-and-punctuation"
            placeholder={r.unit === null ? `${r.min}–${r.max}` : `${r.min}–${r.max} ${r.unit}`}
            editable={!busy}
            error={problem}
            onChangeText={setTyped}
          />
          <HomeSmallButton
            label={w.act.set}
            accessibilityLabel={`${w.act.set} ${row.name}`}
            disabled={busy || !typed.trim()}
            onPress={() => {
              const to = helperNumberTo(row.row, typed);
              if (!to)
                return setProblem(
                  fillWords(w.setNumber.problem, {
                    min: String(r.min),
                    max: String(r.max),
                    step: String(r.step),
                  }),
                );
              setProblem(null);
              setTyped('');
              send(to);
            }}
          />
        </View>
      );
    }
    case 'choice': {
      if (spec.kind !== 'choice') return null;
      const now = row.row.reading?.kind === 'state' ? row.row.reading.state : '';
      const label = `${w.act.setChoice} · ${row.name}`;
      const shown = spec.options.includes(now) ? now : w.reading.unknown;
      return (
        <View
          style={{ borderRadius: 12, borderWidth: 1, borderColor: theme.colors.line2, overflow: 'hidden' }}
        >
          <PickerRow
            label={w.act.setChoice}
            value={shown}
            spoken={`${label}, ${shown}`}
            enabled={!busy}
            last
            menu={{
              title: row.name,
              reactions: null,
              more: null,
              sections: [spec.options.map((o) => ({ id: o, title: o, checked: o === now }))],
            }}
            onPick={(value) => send({ kind: 'choice', value })}
          />
        </View>
      );
    }
    case 'text': {
      if (spec.kind !== 'text') return null;
      return (
        <View style={{ gap: 8 }}>
          <FormField
            label={fillWords(w.setText.label, { name: row.name })}
            value={typed}
            maxLength={120}
            placeholder={w.act.typeText}
            editable={!busy}
            error={problem}
            onChangeText={setTyped}
          />
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <HomeSmallButton
              label={w.act.set}
              accessibilityLabel={`${w.act.set} ${row.name}`}
              disabled={busy || !typed.trim()}
              onPress={() => {
                const to = helperTextTo(typed);
                if (!to) return setProblem(w.setText.hint);
                setProblem(null);
                setTyped('');
                send(to);
              }}
            />
            {row.row.text ? (
              <HomeSmallButton
                ghost
                label={w.act.clear}
                accessibilityLabel={`${w.act.clear} ${row.name}`}
                disabled={busy}
                onPress={() => send({ kind: 'text', text: null })}
              />
            ) : null}
            {spec.presets.map((p) => (
              <HomeSmallButton
                key={p.word}
                label={p.text}
                accessibilityLabel={`${w.setText.presets}: ${p.text}`}
                disabled={busy || row.row.text === p.text}
                onPress={() => send({ kind: 'text', text: p.text })}
              />
            ))}
          </View>
        </View>
      );
    }
    case 'counter': {
      if (spec.kind !== 'counter') return null;
      const acts = row.counter;
      return (
        <View style={{ gap: 8 }}>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            <HomeSmallButton
              label="−"
              accessibilityLabel={`${w.act.down} ${row.name}`}
              disabled={busy || !acts.down}
              onPress={() => send(helperCounterTo('decrement'))}
            />
            <HomeSmallButton
              label="+"
              accessibilityLabel={`${w.act.up} ${row.name}`}
              disabled={busy || !acts.up}
              onPress={() => send(helperCounterTo('increment'))}
            />
            <HomeSmallButton
              ghost
              label={w.act.reset}
              accessibilityLabel={`${w.act.reset} ${row.name}`}
              disabled={busy || !acts.reset}
              onPress={() => send(helperCounterTo('reset'))}
            />
          </View>
          <FormField
            label={fillWords(w.setCount.label, { name: row.name })}
            value={typed}
            keyboardType="numbers-and-punctuation"
            placeholder={`${spec.min}–${spec.max}`}
            editable={!busy}
            error={problem}
            onChangeText={setTyped}
          />
          <HomeSmallButton
            label={w.act.set}
            accessibilityLabel={`${w.act.set} ${row.name}`}
            disabled={busy || !typed.trim()}
            onPress={() => {
              const to = helperCountTo(row.row, typed);
              if (!to)
                return setProblem(
                  fillWords(w.setCount.problem, { min: String(spec.min), max: String(spec.max) }),
                );
              setProblem(null);
              setTyped('');
              send(to);
            }}
          />
        </View>
      );
    }
    case 'timer': {
      const words = {
        start: w.act.start,
        pause: w.act.pause,
        resume: w.act.resume,
        cancel: w.act.stop,
      } as const;
      return (
        <View style={{ gap: 8 }}>
          {row.timer.includes('start') ? (
            <FormField
              label={w.timerFor}
              value={minutes}
              keyboardType="numbers-and-punctuation"
              editable={!busy}
              onChangeText={setMinutes}
            />
          ) : null}
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
            {row.timer.map((act) => (
              <HomeSmallButton
                key={act}
                label={words[act]}
                accessibilityLabel={`${words[act]} ${row.name}`}
                disabled={busy}
                onPress={() => {
                  const seconds = Math.round(Number(minutes.replace(',', '.')) * 60);
                  const own = act === 'start' && minutes.trim() && seconds >= 1 && seconds <= 86_400;
                  setMinutes('');
                  send({ kind: 'timer', do: act, ...(own ? { seconds } : {}) });
                }}
              />
            ))}
          </View>
        </View>
      );
    }
    default:
      return null;
  }
}

/**
 * What the last Bring in did with each helper it found (2.29): how many need a person and the counts, then one row per
 * helper, those that need a person first, with why, what keeps its automations on Home Assistant and Change.
 */
function ImportedHelpers({ h, imported }: { h: Hook; imported: Imported }) {
  const theme = useTheme();
  const w = h.words.imported;
  const summary = imported.summary;
  return (
    <HomeCard>
      <HomeCardHead icon={Import} title={w.title} sub={w.intro} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        {summary?.readable ? (
          <>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <HomeDot tone={summary.attention ? 'warn' : 'ok'} />
              <Text size={14} weight={600}>
                {summary.attentionText}
              </Text>
            </View>
            {summary.counts.length ? (
              <Text size={13} lh={1.45} color={theme.colors.ink2}>
                {summary.counts.map((c) => c.text).join(' · ')}
              </Text>
            ) : null}
            {summary.at ? (
              <Text size={12.5} color={theme.colors.mut}>
                {summary.at}
              </Text>
            ) : null}
            <InRow
              label={w.onlyAttention}
              on={imported.attentionOnly}
              disabled={!!h.offline}
              onPress={() => imported.setAttentionOnly(!imported.attentionOnly)}
            />
          </>
        ) : null}
        {imported.loading ? (
          <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
            {w.loading}
          </Text>
        ) : imported.error ? (
          <>
            <HomeRuleNote text={imported.error} />
            <Button wrap variant="secondary" label={h.words.retry} onPress={imported.retry} />
          </>
        ) : summary && !summary.readable ? (
          <HomeRuleNote text={w.unreadable} />
        ) : imported.rows.length === 0 ? (
          <Text lh={1.45} color={theme.colors.ink2}>
            {imported.attentionOnly ? w.noneNeedYou : w.empty}
          </Text>
        ) : (
          <>
            {imported.rows.map((row, i) => (
              <ImportedItem key={row.ref} h={h} imported={imported} row={row} first={i === 0} />
            ))}
            {imported.more || imported.loadingMore ? (
              <Button
                wrap
                variant="secondary"
                label={w.more}
                busy={imported.loadingMore}
                disabled={!!h.offline}
                onPress={imported.loadMore}
              />
            ) : null}
          </>
        )}
      </View>
    </HomeCard>
  );
}

function ImportedItem({
  h,
  imported,
  row,
  first,
}: {
  h: Hook;
  imported: Imported;
  row: ImportedView;
  first: boolean;
}) {
  const theme = useTheme();
  const w = h.words.imported;
  const tone =
    row.tone === 'ok' ? theme.colors.ok : row.tone === 'warn' ? theme.colors.warn : theme.colors.bad;
  return (
    <View
      style={{
        gap: 8,
        paddingTop: first ? 4 : 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <HomeIconTile icon={KIND_ICONS[row.kind]} size={34} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={15} weight={600}>
            {row.name}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>
            {row.value ? `${h.words.kinds[row.kind]} · ${row.value}` : h.words.kinds[row.kind]}
          </Text>
        </View>
      </View>
      <View
        style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
        accessible
        accessibilityLabel={`${row.outcomeText}. ${row.usableText}`}
      >
        <View
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: tone }}
        />
        <Text size={13.5} weight={600} color={theme.colors.ink}>
          {row.outcomeText}
        </Text>
        <Text size={13} color={theme.colors.mut} style={{ flexShrink: 1 }}>
          {row.usableText}
        </Text>
      </View>
      {row.why ? (
        <Text size={14} lh={1.45} color={theme.colors.ink2}>
          {row.why}
        </Text>
      ) : null}
      {row.blocked ? <HomeRuleNote text={row.blocked} /> : null}
      {row.rules.length ? (
        <View style={{ gap: 4 }}>
          <Text size={13} weight={500} color={theme.colors.ink2}>
            {w.rules}
          </Text>
          {row.rules.map((r) => (
            <Text key={r.rule} size={14.5} lh={1.45}>
              {r.name}
            </Text>
          ))}
          {row.rulesMore ? (
            <Text size={14} color={theme.colors.mut}>
              {row.rulesMore}
            </Text>
          ) : null}
        </View>
      ) : null}
      {row.behind ? (
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          {row.behind}
        </Text>
      ) : null}
      {row.change ? (
        <HomeSmallButton
          label={w.change}
          accessibilityLabel={`${w.change} · ${row.name}`}
          disabled={!!h.busy || !!h.offline}
          onPress={() => imported.change(row.change as string)}
        />
      ) : null}
    </View>
  );
}

function Sources({ h }: { h: Hook }) {
  const theme = useTheme();
  const w = h.words.sources;
  const list = h.sources;
  return (
    <HomeCard>
      <HomeCardHead icon={Webhook} title={w.title} sub={w.intro} />
      <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
        {h.mayPermit ? null : (
          <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
            {w.ownerOnly}
          </Text>
        )}
        {list.loading ? (
          <Text accessibilityLiveRegion="polite" color={theme.colors.ink2}>
            {w.loading}
          </Text>
        ) : list.error ? (
          <>
            <HomeRuleNote text={list.error} />
            <Button wrap variant="secondary" label={h.words.retry} onPress={list.retry} />
          </>
        ) : list.rows.length === 0 ? (
          <Text lh={1.45} color={theme.colors.ink2}>
            {w.empty}
          </Text>
        ) : (
          list.rows.map((row, i) => <SourceItem key={row.source} h={h} row={row} first={i === 0} />)
        )}
      </View>
    </HomeCard>
  );
}

function SourceItem({ h, row, first }: { h: Hook; row: SourceView; first: boolean }) {
  const theme = useTheme();
  const w = h.words.sources;
  const editing = h.permissions?.source === row.source;
  const dot =
    row.row.state === 'ready'
      ? theme.colors.ok
      : row.row.state === 'not_ready'
        ? theme.colors.warn
        : theme.colors.mut;
  return (
    <View
      style={{
        gap: 10,
        paddingTop: first ? 4 : 14,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
        <HomeIconTile icon={SOURCE_ICONS[row.row.kind]} size={34} />
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={15} weight={600}>
            {row.name}
          </Text>
          <Text size={13} lh={1.4} color={theme.colors.mut}>{`${row.kindName} · ${row.last}`}</Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            style={{ width: 8, height: 8, borderRadius: 4, backgroundColor: dot }}
          />
          <Text size={13} color={theme.colors.ink2}>
            {row.stateName}
          </Text>
        </View>
      </View>
      {editing ? (
        <Permissions h={h} row={row} />
      ) : (
        <>
          <View style={{ gap: 4 }}>
            <Text size={13} weight={500} color={theme.colors.ink2}>
              {w.rules}
            </Text>
            {row.rules.length ? (
              row.rules.map((r) => (
                <Text key={r.rule} size={14.5} lh={1.45}>
                  {r.name}
                </Text>
              ))
            ) : (
              <Text size={14} color={theme.colors.mut}>
                {w.noRules}
              </Text>
            )}
          </View>
          {row.row.kind === 'calendar' ? null : (
            <View style={{ gap: 4 }}>
              <Text size={13} weight={500} color={theme.colors.ink2}>
                {w.fields}
              </Text>
              {row.fields.length ? (
                row.fields.map((f) => (
                  <Text key={f.field} size={14} lh={1.45}>
                    {`${f.name} · ${f.about} · ${f.exposed ? w.readable : w.unread}`}
                  </Text>
                ))
              ) : (
                <Text size={14} color={theme.colors.mut}>
                  {w.noFields}
                </Text>
              )}
            </View>
          )}
          {h.mayPermit ? (
            <Button
              wrap
              variant="secondary"
              label={w.edit}
              accessibilityLabel={`${w.edit} · ${row.name}`}
              disabled={!!h.busy || !!h.offline || !!h.permissions}
              onPress={() => h.editPermissions(row.source)}
            />
          ) : null}
        </>
      )}
    </View>
  );
}

/** A row that says whether something is in, with its own switch: an automation that hears it, a field it reads. */
function InRow({
  label,
  line,
  on,
  disabled,
  onPress,
}: {
  label: string;
  line?: string;
  on: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={14.5} lh={1.4}>
          {label}
        </Text>
        {line ? (
          <Text size={12.5} color={theme.colors.mut}>
            {line}
          </Text>
        ) : null}
      </View>
      <HomeRuleSwitch
        label={label}
        on={on}
        pending={null}
        onPress={() => {
          if (!disabled) onPress();
        }}
      />
    </View>
  );
}

/** The owner's choice: which automations hear it and which declared fields they read. */
function Permissions({ h, row }: { h: Hook; row: SourceView }) {
  const theme = useTheme();
  const w = h.words.sources;
  const p = h.permissions;
  if (!p) return null;
  return (
    <View
      style={{
        gap: 12,
        padding: 14,
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.bg,
      }}
    >
      <Text size={13} weight={500} color={theme.colors.ink2} accessibilityRole="header">
        {w.chooseRules}
      </Text>
      {p.rulesToChoose.length === 0 ? (
        <Text size={14} color={theme.colors.mut}>
          {w.noAutomations}
        </Text>
      ) : null}
      {p.rulesToChoose.map((r) => {
        const on = p.rules.includes(r.rule);
        return (
          <InRow
            key={r.rule}
            label={r.name}
            on={on}
            disabled={p.busy || (!on && p.atMost)}
            onPress={() => h.toggleRule(r.rule)}
          />
        );
      })}
      {p.atMost ? (
        <Text size={12.5} color={theme.colors.mut}>
          {p.atMostText}
        </Text>
      ) : null}
      {row.fields.length ? (
        <>
          <Text size={13} weight={500} color={theme.colors.ink2} accessibilityRole="header">
            {w.chooseFields}
          </Text>
          {row.fields.map((f) => (
            <InRow
              key={f.field}
              label={f.name}
              line={f.about}
              on={p.fields.includes(f.field)}
              disabled={p.busy}
              onPress={() => h.toggleField(f.field)}
            />
          ))}
        </>
      ) : null}
      <Button
        wrap
        label={w.save}
        busy={p.busy}
        disabled={!p.changed || !!h.offline}
        onPress={() => void h.savePermissions()}
      />
      <Button wrap variant="secondary" label={w.cancel} disabled={p.busy} onPress={h.cancelPermissions} />
    </View>
  );
}
