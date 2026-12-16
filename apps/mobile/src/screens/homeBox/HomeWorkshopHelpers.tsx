/**
 * Helpers and events from outside on the phone's Automations tab (Home API 2.21, `rules.workshop`): every helper with
 * what it reads now and what it is, a switch, number, choice, line of text or timer to set by hand, Edit and Remove;
 * then the webhooks, MQTT messages and calendars the Home box's operator set up, with the automations that hear each
 * and the fields they read, which only the owner changes. Each save can be undone for a while from the card at the
 * top. Shown to owners and admins on the home network or the box's own Link; `useHomeWorkshopHelpers` makes the calls.
 */
import {
  fillWords,
  type HelperSetTo,
  type HomeAppApi,
  type HomeConnectionState,
  type HomeRole,
  helperNumberTo,
  helperTextTo,
  helperValueChoicesOf,
  homeWorkshopHelpersShown,
} from '@whombat/client/home-box-app';
import { useHomeWorkshopHelpers } from '@whombat/client/home-box-app/react';
import Hash from 'lucide-react-native/icons/hash';
import RadioTower from 'lucide-react-native/icons/radio-tower';
import Sigma from 'lucide-react-native/icons/sigma';
import Timer from 'lucide-react-native/icons/timer';
import Type from 'lucide-react-native/icons/type';
import Webhook from 'lucide-react-native/icons/webhook';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, View } from 'react-native';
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
import { HomeCard, HomeCardHead, HomeIconTile, HomeSmallButton } from './parts';
import { HomeRuleNote, HomeRuleSwitch } from './rules';
import { useHomeEditorChoices, useHomeRulesHere } from './rulesHere';

type OpenSession = Extract<HomeConnectionState, { phase: 'open' }>;
type Hook = ReturnType<typeof useHomeWorkshopHelpers>;
type HelperView = Hook['helpers']['rows'][number];
type SourceView = Hook['sources']['rows'][number];

const KIND_ICONS: Record<HelperView['kind'], LucideIcon> = {
  toggle: ToggleRight,
  number: Hash,
  choice: ListChecks,
  text: Type,
  timer: Timer,
  schedule: CalendarClock,
  derived: Sigma,
};
const SOURCE_ICONS: Record<SourceView['row']['kind'], LucideIcon> = {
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
      {...(timeZone ? { timeZone } : {})}
    />
  );
}

/** The two cards for one Home box's session; mount it keyed by the Home box. */
export function HomeWorkshopHelpersPanel({
  app,
  locale,
  role,
  values,
  timeZone,
}: {
  app: HomeAppApi;
  locale: string;
  role: HomeRole | null;
  values?: Parameters<typeof useHomeWorkshopHelpers>[1]['values'];
  /** The time zone the runs on the tab use, so events say their time alike. */
  timeZone?: string;
}) {
  const h = useHomeWorkshopHelpers(app, {
    locale,
    role,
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
      <Outcome h={h} />
      <Helpers h={h} />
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
            disabled={!!h.busy && !undo.busy}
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
            disabled={!!h.busy || list.full}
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
          disabled={!!h.busy || !!editing}
          onPress={() => h.startEdit(row.helper)}
        />
        <HomeSmallButton
          ghost
          label={w.act.remove}
          accessibilityLabel={`${w.act.remove} ${row.name}`}
          disabled={!!h.busy || !!removing}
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
            <Button wrap label={w.remove.yes} busy={removing.busy} onPress={() => void h.confirmRemove()} />
          )}
          <Button wrap variant="secondary" label={w.remove.no} disabled={removing.busy} onPress={h.keep} />
        </View>
      ) : null}
      {editing ? <HelperFormNative h={h} editor={editing} /> : null}
    </View>
  );
}

/** What a person sets by hand: a switch, a number, a choice, a line of text or a timer's buttons. */
function Hand({ h, row }: { h: Hook; row: HelperView }) {
  const theme = useTheme();
  const w = h.words;
  const [typed, setTyped] = useState('');
  const [minutes, setMinutes] = useState('');
  const [problem, setProblem] = useState<string | null>(null);
  const spec = row.row.spec;
  const busy = !!h.busy;
  const send = (to: HelperSetTo) => void h.set(row.helper, to);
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
            placeholder={`${r.min}–${r.max} ${r.unit}`}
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
              disabled={!!h.busy || !!h.permissions}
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
        disabled={!p.changed}
        onPress={() => void h.savePermissions()}
      />
      <Button wrap variant="secondary" label={w.cancel} disabled={p.busy} onPress={h.cancelPermissions} />
    </View>
  );
}
