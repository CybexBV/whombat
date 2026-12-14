/**
 * The pieces of Whombat Home's automations and scenes on the phone (Home API 2.1;
 * docs/design-handoff/home-automations/, the iPhone app's pictures): an automation's row (its name opening its page,
 * the switch beside it, the Home box's sentence, its last run with its mark, where it stands with Home Assistant, Edit
 * with the assistant under the lines and what keeps it from working in amber), the switch-over card and bar, the
 * Scenes card with its buttons and the line a press leaves, and a room's Automations here. Words and lines come from
 * `@whombat/client/home-box`'s views; colours only from the theme.
 */
import {
  type HomeRuleNames,
  type HomeRuleRowView,
  type HomeRunMark,
  type HomeSceneLineView,
  type HomeSwitchOverCardView,
  type HomeSwitchOverSection,
  type HomeViewOptions,
  homeRuleEditable,
  homeRuleEditorWords,
  homeRuleHaLine,
  homeRuleLockView,
  homeRuleRowView,
  homeRulesWords,
  homeSceneLine,
} from '@whombat/client/home-box';
import type { HomeAppApi } from '@whombat/client/home-box-app';
import {
  type HomeRuleSwitching,
  type HomeScenePress,
  useHomeSceneApply,
} from '@whombat/client/home-box-app/react';
import type { AgentLook } from '@whombat/core';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { WhombatAvatar } from '../../avatars/Avatars';
import { homeFill } from '../../data/homeSection';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  ArrowRightLeft,
  Check,
  CircleMinus,
  Clock,
  Lock,
  type LucideIcon,
  Pause,
  Pencil,
  Plus,
  Sparkles,
  TriangleAlert,
  Zap,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { hitSlopFor } from '../../ui/touchTarget';
import { WaitMark, warnWash } from './controls';
import { HomeCard, HomeCardHead, HomeIconTile } from './parts';
import type { RuleRow } from './rulesTypes';

/* The switch --------------------------------------------------------------------------------------------------- */

const SWITCH_W = 48;
const SWITCH_H = 30;
const KNOB = 24;

/**
 * An automation's switch, named after it, 48 × 30 in the app's green. It acts at once; while the Home box switches Home
 * Assistant's version the track is only outlined and the knob hollow on the asked side, and it says it is busy.
 */
export function HomeRuleSwitch({
  label,
  on,
  pending,
  onPress,
}: {
  label: string;
  on: boolean;
  /** Which way it was asked to go while the Home box hasn't answered; null otherwise. */
  pending: 'on' | 'off' | null;
  onPress: (on: boolean) => void;
}) {
  const theme = useTheme();
  const waiting = pending !== null;
  const side = waiting ? pending === 'on' : on;
  const accent = theme.colors.ok;
  return (
    <Touchable
      accessibilityRole="switch"
      accessibilityLabel={label}
      accessibilityState={{ checked: side, busy: waiting }}
      disabled={waiting}
      feedback="none"
      ringRadius={SWITCH_H / 2}
      hitSlop={hitSlopFor(SWITCH_H)}
      onPress={() => onPress(!side)}
      style={{
        width: SWITCH_W,
        height: SWITCH_H,
        borderRadius: SWITCH_H / 2,
        backgroundColor: waiting ? theme.colors.sel : side ? accent : theme.colors.line2,
        borderWidth: waiting ? 1.5 : 0,
        borderColor: accent,
        flex: 0,
      }}
    >
      <View
        style={{
          position: 'absolute',
          top: (SWITCH_H - KNOB) / 2 - (waiting ? 1.5 : 0),
          left: (side ? SWITCH_W - KNOB - 3 : 3) - (waiting ? 1.5 : 0),
          width: KNOB,
          height: KNOB,
          borderRadius: KNOB / 2,
          backgroundColor: waiting ? theme.colors.bg : theme.colors.knob,
          borderWidth: waiting ? 2 : 0,
          borderColor: accent,
        }}
      />
    </Touchable>
  );
}

/* The run line's mark ------------------------------------------------------------------------------------------ */

const RUN_ICONS: Record<HomeRunMark, LucideIcon> = {
  done: Check,
  not_met: CircleMinus,
  partly: TriangleAlert,
  failed: TriangleAlert,
  paused: Pause,
  never: Clock,
};

/**
 * The 1.5 line height of 14-point text, a hair under: 21 points sits exactly on the screen's pixel grid, and when
 * rounding leaves the text's box a hair short, iOS drops its last line.
 */
const LH_14 = 1.49;

/** A line under an automation with its mark before it: the run's tick, dash, triangle, bars or clock, or the swap. */
function MetaLine({
  icon: Icon,
  iconColor,
  text,
  warn = false,
  waiting = false,
  big = false,
}: {
  icon: LucideIcon | null;
  iconColor?: string;
  text: string;
  warn?: boolean;
  waiting?: boolean;
  /** An automation page's run: its words larger and darker. */
  big?: boolean;
}) {
  const theme = useTheme();
  const color = warn ? theme.colors.warnText : big ? theme.colors.ink2 : theme.colors.mut;
  return (
    <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: big ? 8 : 6 }}>
      <View
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
        style={{ marginTop: waiting || big ? 3 : 2 }}
      >
        {waiting ? (
          <WaitMark size={12} />
        ) : Icon ? (
          <Icon size={big ? 15 : 14} color={iconColor ?? color} strokeWidth={1.75} />
        ) : null}
      </View>
      <Text size={big ? 14 : 13} lh={big ? LH_14 : 1.45} color={color} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/**
 * The run line: the mark by how it went (never colour alone), amber words only when it partly or didn't work. `big`
 * on an automation's own page.
 */
export function HomeRunLine({ run, big = false }: { run: HomeRuleRowView['run']; big?: boolean }) {
  const theme = useTheme();
  return (
    <MetaLine
      icon={RUN_ICONS[run.mark]}
      iconColor={run.mark === 'done' ? theme.colors.ok : run.warn ? theme.colors.warnText : theme.colors.mut}
      text={run.text}
      warn={run.warn}
      big={big}
    />
  );
}

/** What keeps an automation from working, or why its switch went back: amber, with what to do. */
export function HomeRuleNote({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      accessible
      accessibilityLabel={text}
      style={{
        flexDirection: 'row',
        alignItems: 'flex-start',
        gap: 8,
        paddingVertical: 8,
        paddingHorizontal: 11,
        borderRadius: 10,
        backgroundColor: warnWash(theme).bg,
      }}
    >
      <View style={{ marginTop: 1 }}>
        <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
      </View>
      <Text size={13} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {text}
      </Text>
    </View>
  );
}

/* Edit with the assistant -------------------------------------------------------------------------------------- */

/** The assistant's face on the buttons that open a chat with it. Decorative: the button says its name. */
function Face({ look, size }: { look: AgentLook | null; size: number }) {
  return <WhombatAvatar look={look} size={size} crop="auto" />;
}

/**
 * Edit with Dusty (quiet, under the lines) or New with Dusty (`primary`, across the tools): the assistant's face and
 * its own name, 44 tall.
 */
export function HomeAssistantButton({
  label,
  look,
  onPress,
  primary = false,
  wide = false,
  disabled = false,
}: {
  label: string;
  look: AgentLook | null;
  onPress: () => void;
  primary?: boolean;
  /** Across its row with its words in the middle, as under an automation's sentence. */
  wide?: boolean;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      feedback={primary ? 'fade' : 'wash'}
      ringRadius={10}
      onPress={onPress}
      style={{
        minHeight: 44,
        borderRadius: 10,
        paddingHorizontal: primary ? 14 : 8,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: primary || wide ? 'stretch' : 'flex-start',
        gap: 7,
        backgroundColor: primary ? theme.colors.btn : 'transparent',
        opacity: disabled ? 0.55 : 1,
      }}
    >
      <Face look={look} size={primary ? 20 : 18} />
      <Text size={primary ? 14 : 13.5} weight={600} color={primary ? theme.colors.btnfg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/**
 * A button of the editors (Edit, New automation, New scene): an icon and its words, quiet, or filled as the page's one
 * primary button. 44 tall.
 */
export function HomeEditorButton({
  label,
  spoken,
  icon: Icon = Pencil,
  onPress,
  primary = false,
  pressed,
}: {
  label: string;
  /** What VoiceOver and TalkBack read, when the words alone don't say what it edits. */
  spoken?: string;
  icon?: LucideIcon;
  onPress: () => void;
  primary?: boolean;
  /** A switch of a mode (Edit scenes): drawn and read as pressed while on. */
  pressed?: boolean;
}) {
  const theme = useTheme();
  const filled = primary || pressed === true;
  return (
    <Touchable
      accessibilityRole={pressed === undefined ? 'button' : 'togglebutton'}
      accessibilityLabel={spoken ?? label}
      {...(pressed !== undefined && { accessibilityState: { checked: pressed } })}
      feedback={filled ? 'fade' : 'wash'}
      ringRadius={10}
      onPress={onPress}
      style={{
        minHeight: 44,
        borderRadius: 10,
        paddingHorizontal: primary ? 14 : 10,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        alignSelf: primary ? 'stretch' : 'flex-start',
        gap: 7,
        backgroundColor: filled ? theme.colors.btn : 'transparent',
      }}
    >
      <Icon size={16} color={filled ? theme.colors.btnfg : theme.colors.ink2} strokeWidth={1.9} />
      <Text size={primary ? 14 : 13.5} weight={600} color={filled ? theme.colors.btnfg : theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

/* An automation's row ------------------------------------------------------------------------------------------ */

export interface HomeRuleRowOptions {
  names: HomeRuleNames;
  o: HomeViewOptions;
  /** Owners and admins switch; members read “On” or “Off”. */
  may: boolean;
  switching: HomeRuleSwitching;
  /** Edit with the assistant's words and face; null where the person has none here. */
  edit: { label: string; look: AgentLook | null } | null;
  /** The assistant's name for the notes' “Ask Dusty to change it”. */
  agent: string | null;
}

/**
 * An automation as the phone draws it: its name (opening its page) with the switch beside it, its rooms when it acts in
 * several, the Home box's sentence, the run line and the Home Assistant line, Edit with the assistant under them and the
 * note across the row. While the switch waits, the lines say what the Home box does with Home Assistant's version.
 */
export function HomeRuleRow({
  row,
  first,
  options,
  onOpen,
  onEdit,
  onChange,
}: {
  row: RuleRow;
  first: boolean;
  options: HomeRuleRowOptions;
  onOpen: () => void;
  /** Edit with the assistant. */
  onEdit?: () => void;
  /** Edit in the app's own editor; a program of the Home box's own has none. */
  onChange?: () => void;
}) {
  const theme = useTheme();
  const { names, o, may, switching, edit, agent } = options;
  const pending = switching.pending.get(row.rule) ?? null;
  const failed = switching.failed.has(row.rule);
  const view = homeRuleRowView(row, { ...o, names, agent, failed });
  const waitingLine = pending ? homeRuleHaLine(row, { ...o, switching: pending }) : null;
  // A rule kept from working says so in its note; the Home Assistant line would only contradict it.
  const ha = row.problem ? null : view.ha;
  const word = homeRulesWords(o.locale).tab;
  const lock = homeRuleLockView(row, o);
  const change = onChange && row.kind === 'steps' && homeRuleEditable(row);
  return (
    <View
      style={{
        paddingTop: 13,
        paddingBottom: 12,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 14 }}>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Touchable
            accessibilityRole="link"
            accessibilityLabel={lock ? `${view.name}, ${lock.locked}` : view.name}
            feedback="fade"
            ringRadius={6}
            hitSlop={{ top: 10, bottom: 10, left: 0, right: 0 }}
            onPress={onOpen}
            style={{ alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center', gap: 6 }}
          >
            <Text size={15} weight={700} lh={1.35} tracking={-0.005}>
              {view.name}
            </Text>
            {lock ? <Lock size={14} color={theme.colors.mut} strokeWidth={1.75} /> : null}
          </Touchable>
          {view.where ? (
            <Text size={13} color={theme.colors.mut} style={{ marginTop: 1 }}>
              {view.where}
            </Text>
          ) : null}
          <Text size={14} lh={LH_14} color={theme.colors.ink2} style={{ marginTop: 3 }}>
            {view.says}
          </Text>
          <View style={{ marginTop: 7, gap: 3 }} accessibilityLiveRegion="polite">
            {waitingLine ? (
              <MetaLine icon={null} text={waitingLine} waiting />
            ) : (
              <>
                <HomeRunLine run={view.run} />
                {ha ? <MetaLine icon={ArrowRightLeft} text={ha} /> : null}
              </>
            )}
          </View>
          {may && ((edit && onEdit) || change) ? (
            <View
              style={{ marginTop: 6, marginLeft: -8, flexDirection: 'row', flexWrap: 'wrap', columnGap: 4 }}
            >
              {change ? (
                <HomeEditorButton
                  label={homeRuleEditorWords(o.locale).open.edit}
                  spoken={`${homeRuleEditorWords(o.locale).open.edit} ${row.name}`}
                  onPress={onChange}
                />
              ) : null}
              {edit && onEdit ? (
                <HomeAssistantButton label={edit.label} look={edit.look} onPress={onEdit} />
              ) : null}
            </View>
          ) : null}
        </View>
        <View style={{ paddingTop: 1 }}>
          {may ? (
            <HomeRuleSwitch
              label={view.switchLabel}
              on={view.on}
              pending={pending}
              onPress={(on) => void switching.set(row.rule, on)}
            />
          ) : (
            <Text
              size={14}
              weight={view.on ? 500 : 400}
              mono
              color={view.on ? theme.colors.ink : theme.colors.mut}
              style={{ minWidth: 28, textAlign: 'right' }}
            >
              {view.on ? word.on : word.off}
            </Text>
          )}
        </View>
      </View>
      {view.note ? (
        <View style={{ marginTop: 9 }}>
          <HomeRuleNote text={view.note} />
        </View>
      ) : null}
    </View>
  );
}

/* The switch-over ---------------------------------------------------------------------------------------------- */

/** The bar of what Home runs, what needs a look, what Home Assistant still runs and what neither runs. */
export function HomeSwitchOverBar({
  counts,
  label,
  height = 8,
}: {
  counts: Record<HomeSwitchOverSection, number>;
  label: string;
  height?: number;
}) {
  const theme = useTheme();
  const parts: { key: HomeSwitchOverSection; fill: string; edge: boolean }[] = [
    { key: 'taken', fill: theme.colors.ok, edge: false },
    { key: 'look', fill: theme.colors.warn, edge: false },
    { key: 'still', fill: theme.colors.line2, edge: false },
    { key: 'both', fill: 'transparent', edge: true },
  ];
  return (
    <View
      accessible
      accessibilityRole="image"
      accessibilityLabel={label}
      style={{ flexDirection: 'row', gap: 3, height }}
    >
      {parts
        .filter((p) => counts[p.key] > 0)
        .map((p) => (
          <View
            key={p.key}
            style={{
              flex: counts[p.key],
              minWidth: 8,
              height: '100%',
              borderRadius: 999,
              backgroundColor: p.fill,
              borderWidth: p.edge ? 1.5 : 0,
              borderColor: theme.colors.line2,
            }}
          />
        ))}
    </View>
  );
}

/** The key under the switch-over page's bar: a swatch and its words. */
export function HomeSwitchOverKey({ items }: { items: { key: HomeSwitchOverSection; text: string }[] }) {
  const theme = useTheme();
  const fill: Record<HomeSwitchOverSection, string> = {
    taken: theme.colors.ok,
    look: theme.colors.warn,
    still: theme.colors.line2,
    both: 'transparent',
  };
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 16, rowGap: 4 }}>
      {items.map((item) => (
        <View key={item.key} style={{ flexDirection: 'row', alignItems: 'center', gap: 7 }}>
          <View
            style={{
              width: 10,
              height: 10,
              borderRadius: 3,
              backgroundColor: fill[item.key],
              borderWidth: item.key === 'both' ? 1.5 : 0,
              borderColor: theme.colors.line2,
            }}
          />
          <Text size={13} color={theme.colors.ink2}>
            {item.text}
          </Text>
        </View>
      ))}
    </View>
  );
}

/** The Automations tab's card while Home Assistant still runs something Home brought in: it opens the switch-over. */
export function HomeSwitchOverCard({
  card,
  counts,
  barLabel,
  title,
  onPress,
}: {
  card: HomeSwitchOverCardView;
  counts: Record<HomeSwitchOverSection, number>;
  barLabel: string;
  title: string;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={[title, card.line, card.look].filter(Boolean).join(' ')}
        feedback="wash"
        onPress={onPress}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          paddingVertical: 14,
          paddingHorizontal: 16,
        }}
      >
        <HomeIconTile icon={ArrowRightLeft} />
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={700}>
            {title}
          </Text>
          <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ marginTop: 2 }}>
            {card.line}
            {card.look ? (
              <Text size={13.5} lh={1.45} color={theme.colors.warnText}>
                {` ${card.look}`}
              </Text>
            ) : null}
          </Text>
          <View style={{ marginTop: 10 }}>
            <HomeSwitchOverBar counts={counts} label={barLabel} />
          </View>
        </View>
      </Touchable>
    </HomeCard>
  );
}

/* Scenes ------------------------------------------------------------------------------------------------------- */

/** The line under the buttons for the last press; null while it goes or once it has cleared. */
export function homeScenePressLine(
  press: HomeScenePress | null,
  name: string,
  o: HomeViewOptions & { names?: HomeRuleNames },
): HomeSceneLineView | null {
  if (!press || press.state === 'sending') return null;
  if (press.state === 'paused') return homeSceneLine(name, { paused: true }, o);
  if (press.state === 'failed') return homeSceneLine(name, { failed: true }, o);
  return homeSceneLine(name, press.output, o);
}

/** A scene's button: its name, a spinner while it goes, a tick once set, a triangle when only partly. */
function SceneButton({
  name,
  state,
  paused,
  onPress,
  spoken,
}: {
  name: string;
  state: 'sending' | 'done' | 'partly' | null;
  paused: boolean;
  onPress: () => void;
  /** Read instead of the name: “Edit Dinner” while the scenes are being edited. */
  spoken?: string;
}) {
  const theme = useTheme();
  const edge =
    state === 'sending'
      ? theme.colors.ink2
      : state === 'done'
        ? theme.colors.ok
        : state === 'partly'
          ? warnWash(theme).line
          : theme.colors.line2;
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={spoken ?? name}
      accessibilityState={{ disabled: paused, busy: state === 'sending' }}
      disabled={paused || state === 'sending'}
      feedback="wash"
      ringRadius={10}
      onPress={onPress}
      style={{
        flexGrow: 1,
        flexBasis: '40%',
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: edge,
        backgroundColor: theme.colors.sf,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 8,
        opacity: paused ? 0.4 : 1,
      }}
    >
      {state === 'sending' ? (
        <WaitMark size={12} />
      ) : state === 'done' ? (
        <Check size={16} color={theme.colors.ok} strokeWidth={1.75} />
      ) : state === 'partly' ? (
        <TriangleAlert size={16} color={theme.colors.warnText} strokeWidth={1.75} />
      ) : null}
      <Text size={14} weight={600} numberOfLines={1}>
        {name}
      </Text>
    </Touchable>
  );
}

/**
 * A room's scenes (or the whole home's on Rooms) as a card under the tiles: Scenes, its line, a button per scene two to
 * a line, Edit with the assistant for those who have it, and the line a press leaves (a polite live region), which goes
 * by itself after a moment unless something went only partly. Paused, the buttons grey.
 */
export function HomeScenesCard({
  app,
  scenes,
  sub,
  paused,
  names,
  o,
  edit,
  empty,
  editor,
}: {
  app: HomeAppApi;
  scenes: readonly { scene: string; name: string }[];
  sub: string;
  paused: boolean;
  names: HomeRuleNames;
  o: HomeViewOptions;
  /** Edit with the assistant; null where the person has none here. */
  edit: { label: string; look: AgentLook | null; onPress: () => void } | null;
  /** “No scenes here yet.” with New with the assistant, for those who have it, where there are none. */
  empty?: { text: string; label: string; look: AgentLook | null; onPress: () => void } | null;
  /**
   * The app's own scene editor, for owners and admins: New scene, and Edit scenes, after which a scene's button opens
   * its editor instead of applying it.
   */
  editor?: { onNew: () => void; onOpen: (scene: string) => void } | null;
}) {
  const theme = useTheme();
  const w = homeRulesWords(o.locale).scenes;
  const ew = homeRuleEditorWords(o.locale);
  const [editing, setEditing] = useState(false);
  const changing = !!editor && editing && scenes.length > 0;
  const { press, apply, clear } = useHomeSceneApply(app);
  const pressed = press ? scenes.find((s) => s.scene === press.scene) : undefined;
  const line = press && pressed ? homeScenePressLine(press, pressed.name, { ...o, names }) : null;
  const clearAfter = line?.clearAfterMs ?? null;
  useEffect(() => {
    if (clearAfter === null) return;
    const id = setTimeout(clear, clearAfter);
    return () => clearTimeout(id);
  }, [clearAfter, clear]);
  if (scenes.length === 0 && !empty && !editor) return null;
  const stateOf = (scene: string): 'sending' | 'done' | 'partly' | null => {
    if (!press || press.scene !== scene) return null;
    if (press.state === 'sending') return 'sending';
    if (press.state === 'done') return press.output.outcome === 'partly' ? 'partly' : 'done';
    return null;
  };
  const lineIcon =
    !line || press?.state === 'paused' ? null : line.warn ? (
      <TriangleAlert size={15} color={theme.colors.warnText} strokeWidth={1.75} />
    ) : press?.state === 'done' && press.output.outcome === 'on_its_way' ? (
      <WaitMark size={12} />
    ) : (
      <Check size={15} color={theme.colors.ok} strokeWidth={1.75} />
    );
  return (
    <HomeCard>
      <HomeCardHead
        icon={Sparkles}
        title={w.title}
        sub={sub}
        right={
          edit ? (
            <HomeAssistantButton label={edit.label} look={edit.look} onPress={edit.onPress} />
          ) : undefined
        }
      />
      <View style={{ paddingHorizontal: 20, paddingBottom: 18 }}>
        {scenes.length ? (
          <View
            accessibilityRole="list"
            accessibilityLabel={w.label}
            style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}
          >
            {scenes.map((s) => (
              <SceneButton
                key={s.scene}
                name={s.name}
                state={changing ? null : stateOf(s.scene)}
                paused={paused && !changing}
                onPress={() => (changing && editor ? editor.onOpen(s.scene) : void apply(s.scene))}
                {...(changing && { spoken: homeFill(ew.scene.edit, { name: s.name }) })}
              />
            ))}
          </View>
        ) : empty || editor ? (
          <View style={{ gap: 6 }}>
            <Text size={13.5} color={theme.colors.mut}>
              {empty?.text ?? w.none}
            </Text>
            {empty ? (
              <View style={{ marginLeft: -8 }}>
                <HomeAssistantButton label={empty.label} look={empty.look} onPress={empty.onPress} />
              </View>
            ) : null}
          </View>
        ) : null}
        {editor ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 4, marginTop: 10, marginLeft: -10 }}>
            <HomeEditorButton label={ew.open.newScene} icon={Plus} onPress={editor.onNew} />
            {scenes.length ? (
              <HomeEditorButton
                label={ew.open.editScenes}
                pressed={editing}
                onPress={() => setEditing((on) => !on)}
              />
            ) : null}
          </View>
        ) : null}
        <View accessibilityLiveRegion="polite" accessible={!!line} accessibilityLabel={line?.text}>
          {line ? (
            <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 7, marginTop: 10 }}>
              {lineIcon ? <View style={{ marginTop: 2 }}>{lineIcon}</View> : null}
              <Text
                size={13}
                lh={1.45}
                color={line.warn ? theme.colors.warnText : theme.colors.mut}
                style={{ flex: 1 }}
              >
                {line.text}
              </Text>
            </View>
          ) : null}
        </View>
      </View>
    </HomeCard>
  );
}

/* A room's automations ----------------------------------------------------------------------------------------- */

/** Automations here, closing a room's page: its count and how many are on, All automations, the rows. */
export function HomeRoomRulesCard({
  rules,
  count,
  options,
  onOpen,
  onEdit,
  onChange,
  onAll,
  o,
}: {
  rules: readonly RuleRow[];
  count: string;
  options: HomeRuleRowOptions;
  onOpen: (rule: RuleRow) => void;
  onEdit?: (rule: RuleRow) => void;
  onChange?: (rule: RuleRow) => void;
  onAll: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = homeRulesWords(o.locale).room;
  if (rules.length === 0) return null;
  return (
    <HomeCard>
      <HomeCardHead
        icon={Zap}
        title={w.title}
        sub={count}
        right={
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.all}
            feedback="wash"
            ringRadius={10}
            onPress={onAll}
            style={{ minHeight: 44, paddingHorizontal: 8, borderRadius: 10, justifyContent: 'center' }}
          >
            <Text size={13.5} weight={600} color={theme.colors.brand}>
              {w.all}
            </Text>
          </Touchable>
        }
      />
      {rules.map((rule, i) => (
        <HomeRuleRow
          key={rule.rule}
          row={rule}
          first={i === 0}
          options={options}
          onOpen={() => onOpen(rule)}
          {...(onEdit && { onEdit: () => onEdit(rule) })}
          {...(onChange && { onChange: () => onChange(rule) })}
        />
      ))}
    </HomeCard>
  );
}

/** “Edit with {agent}” and “New with {agent}”, filled. */
export function homeAssistantWords(agent: string, locale?: string | null) {
  const w = homeRulesWords(locale).tab;
  return { edit: homeFill(w.editWith, { agent }), new: homeFill(w.newWith, { agent }) };
}
