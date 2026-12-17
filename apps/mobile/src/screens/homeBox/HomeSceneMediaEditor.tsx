/**
 * A scene's player and screen steps in the phone's scene editor (Home API 2.40, `docs/contracts/home-media.md` “Media
 * in scenes”), and what the editor says of them once the scene is saved. The form keeps each step exactly as the scene
 * has it; a step pins its player's room; a room's scene offers only that room's players and never lets other rooms join;
 * at most eight steps, in an order the person sets. Checks and words are `@whombat/client/home-box`'s, shared with the
 * web; what a step does uses the automation editor's rows.
 */
import {
  type HomeEditorChoices,
  type HomeFormProblem,
  type HomeMediaActForm,
  type HomeSceneMediaAccess,
  type HomeSceneMediaStepForm,
  type HomeSceneRow,
  homeBlankSceneMediaAct,
  homeBlankSceneMediaStep,
  homeFormProblemText,
  homeMediaActInput,
  homeMediaActText,
  homeMediaSceneWords,
  homeMediaWords,
  homeRuleEditorWords,
  homeSceneMediaKinds,
  homeSceneMediaMayAdd,
  homeSceneMediaMove,
  homeSceneMediaNotes,
  homeSceneMediaPick,
  homeSceneMediaPlayers,
  homeSceneMediaProblemText,
  type MediaActKind,
  SCENE_MEDIA_STEPS_MAX,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { View } from 'react-native';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Info,
  type LucideIcon,
  Plus,
  Speaker,
  TriangleAlert,
  X,
} from '../../ui/icons';
import { Touchable } from '../../ui/Touchable';
import { HomeSceneMediaReview } from './HomeMediaGrant';
import { Hint } from './HomeRuleEditorInputs';
import { ActRows, KeyRow, withOwn } from './HomeRuleEditorMedia';
import { useHomeSceneMediaNames, useHomeScenePlace } from './HomeSceneMedia';
import { HomeCard, HomeCardHead } from './parts';
import { PILOT_TARGET } from './roomPilotParts';
import { HomeEditorButton } from './rules';
import type { HomeRulesHere } from './rulesHere';

type EW = ReturnType<typeof homeRuleEditorWords>;

/** What keeps a step or the list from being drafted, said in its own words where the scene has them. */
function SceneProblems({
  problems,
  w,
  locale,
}: {
  problems: readonly HomeFormProblem[];
  w: EW;
  locale: string | null;
}) {
  const theme = useTheme();
  const first = problems[0];
  if (!first) return null;
  return (
    <Text
      size={13}
      lh={1.4}
      color={theme.colors.warnText}
      accessibilityLiveRegion="polite"
      style={{ paddingHorizontal: 16, paddingBottom: 8 }}
      testID={`home-scene-media-problem-${first.media ?? first.why}`}
    >
      {first.media ? homeSceneMediaProblemText(first.media, { locale }) : homeFormProblemText(first, w)}
    </Text>
  );
}

/** A step's move or remove button: 48 square, its words for screen readers only. */
function StepAct({
  icon: Icon,
  label,
  onPress,
  bad = false,
}: {
  icon: LucideIcon;
  label: string;
  onPress: (() => void) | null;
  bad?: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled: !onPress }}
      disabled={!onPress}
      feedback="wash"
      ringRadius={10}
      onPress={onPress ?? undefined}
      style={{
        width: PILOT_TARGET,
        height: PILOT_TARGET,
        borderRadius: 10,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: onPress ? 1 : 0.35,
      }}
    >
      <Icon size={18} color={bad ? theme.colors.bad : theme.colors.mut} strokeWidth={1.9} />
    </Touchable>
  );
}

/**
 * The scene editor's Players and screens card: the steps in order, each with its player, what it does and the room it
 * is pinned to, moved up or down or removed; Add a player or screen while fewer than eight. Shown only from 2.40 (the
 * caller checks `homeSceneMediaAccess`); members, who don't change steps, read them only.
 */
export function SceneMediaCard({
  steps,
  onChange,
  sceneRoom,
  roomName,
  choices,
  access,
  problems,
  locale,
}: {
  steps: readonly HomeSceneMediaStepForm[];
  onChange: (steps: HomeSceneMediaStepForm[]) => void;
  /** The scene's room; null for the whole home's scene. */
  sceneRoom: string | null;
  roomName: string | null;
  choices: HomeEditorChoices;
  access: Extract<HomeSceneMediaAccess, { view: 'shown' }>;
  /** The form's problems; this card shows those of `media` and `media.<n>`. */
  problems: readonly HomeFormProblem[];
  locale: string | null;
}) {
  const theme = useTheme();
  const w = homeMediaSceneWords(locale).editor;
  const ew = homeRuleEditorWords(locale);
  const media = choices.media ?? null;
  const offered = media ? homeSceneMediaPlayers(media, sceneRoom, null) : [];
  const mayAdd = homeSceneMediaMayAdd(steps);
  const roomOf = (room: string) =>
    media?.players.find((p) => p.room === room)?.roomName ??
    choices.rooms.find((r) => r.id === room)?.name ??
    w.savedRoom;
  const at = (i: number, next: HomeSceneMediaStepForm) => onChange(steps.map((s, n) => (n === i ? next : s)));
  const listProblems = problems.filter((p) => p.at === 'media');
  return (
    <HomeCard>
      <HomeCardHead
        icon={Speaker}
        title={w.title}
        sub={fillWords(w.sub, { max: String(SCENE_MEDIA_STEPS_MAX) })}
      />
      <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }} testID="home-scene-media">
        <Hint text={sceneRoom ? fillWords(w.inRoom, { room: roomName ?? roomOf(sceneRoom) }) : w.wholeHome} />
        {steps.length === 0 ? <Hint text={w.none} /> : null}
        {steps.map((step, i) => {
          const n = String(i + 1);
          const mine = problems.filter((p) => p.at === `media.${i}` || p.at.startsWith(`media.${i}.`));
          return (
            <View
              // biome-ignore lint/suspicious/noArrayIndexKey: a step has no id; its place is its order.
              key={i}
              testID={`home-scene-media-step-${i}`}
              style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingVertical: 4 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 4 }}>
                <Text
                  size={13}
                  weight={600}
                  color={theme.colors.mut}
                  accessibilityRole="header"
                  style={{ flex: 1 }}
                >
                  {fillWords(w.step, { n })}
                </Text>
                {access.edit ? (
                  <>
                    <StepAct
                      icon={ArrowUp}
                      label={fillWords(w.moveUp, { n })}
                      onPress={i > 0 ? () => onChange(homeSceneMediaMove(steps, i, i - 1)) : null}
                    />
                    <StepAct
                      icon={ArrowDown}
                      label={fillWords(w.moveDown, { n })}
                      onPress={
                        i < steps.length - 1 ? () => onChange(homeSceneMediaMove(steps, i, i + 1)) : null
                      }
                    />
                    <StepAct
                      icon={X}
                      label={fillWords(w.remove, { n })}
                      bad
                      onPress={() => onChange(steps.filter((_, k) => k !== i))}
                    />
                  </>
                ) : null}
              </View>
              {access.edit ? (
                <SceneStepRows
                  step={step}
                  onChange={(next) => at(i, next)}
                  sceneRoom={sceneRoom}
                  choices={choices}
                  roomOf={roomOf}
                  locale={locale}
                />
              ) : (
                <ReadStep step={step} roomOf={roomOf} locale={locale} />
              )}
              <SceneProblems problems={mine} w={ew} locale={locale} />
            </View>
          );
        })}
        <SceneProblems problems={listProblems} w={ew} locale={locale} />
      </View>
      {access.edit ? (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line, paddingVertical: 4 }}>
          {mayAdd && offered.length ? (
            <View style={{ paddingHorizontal: 6 }}>
              <HomeEditorButton
                label={w.add}
                icon={Plus}
                onPress={() => onChange([...steps, homeBlankSceneMediaStep(sceneRoom)])}
              />
            </View>
          ) : !mayAdd ? (
            <Hint text={fillWords(w.full, { max: String(SCENE_MEDIA_STEPS_MAX) })} />
          ) : media ? (
            <Hint
              text={
                sceneRoom ? fillWords(w.noPlayersRoom, { room: roomName ?? roomOf(sceneRoom) }) : w.noPlayers
              }
            />
          ) : null}
          <Hint text={w.grantNote} />
        </View>
      ) : (
        <View style={{ borderTopWidth: 1, borderTopColor: theme.colors.line }}>
          <Hint text={w.member} />
        </View>
      )}
    </HomeCard>
  );
}

/** A step as the scene has it, for a person who reads steps but doesn't change them. */
function ReadStep({
  step,
  roomOf,
  locale,
}: {
  step: HomeSceneMediaStepForm;
  roomOf: (room: string) => string;
  locale: string | null;
}) {
  const theme = useTheme();
  const pinned = step.room
    ? fillWords(homeMediaSceneWords(locale).editor.pinned, { room: roomOf(step.room) })
    : null;
  const read = step.act ? homeMediaActInput(step.act) : null;
  const text =
    step.player && read && 'act' in read
      ? homeMediaActText(step.player, read.act, undefined, { locale })
      : (step.player ?? '');
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 6, gap: 2 }} accessible>
      <Text size={14.5} lh={1.4}>
        {text}
      </Text>
      {pinned ? (
        <Text size={13} color={theme.colors.mut}>
          {pinned}
        </Text>
      ) : null}
    </View>
  );
}

/** A step's player, what it does and the room it is pinned to. */
function SceneStepRows({
  step,
  onChange,
  sceneRoom,
  choices,
  roomOf,
  locale,
}: {
  step: HomeSceneMediaStepForm;
  onChange: (step: HomeSceneMediaStepForm) => void;
  sceneRoom: string | null;
  choices: HomeEditorChoices;
  roomOf: (room: string) => string;
  locale: string | null;
}) {
  const theme = useTheme();
  const mw = homeMediaWords(locale);
  const w = homeMediaSceneWords(locale).editor;
  const media = choices.media ?? null;
  const players = media ? homeSceneMediaPlayers(media, sceneRoom, step.player) : [];
  const player = step.player && media ? media.player(step.player) : null;
  const kinds = homeSceneMediaKinds(player, step.act?.kind ?? null);
  const items = withOwn(
    players.map((p) => ({
      id: p.player,
      title: sceneRoom === null && p.roomName ? `${p.name} · ${p.roomName}` : p.name,
    })),
    step.player,
  );
  const setAct = (act: HomeMediaActForm) => onChange({ ...step, act });
  return (
    <>
      <KeyRow
        label={mw.editor.player}
        placeholder={mw.editor.pickPlayer}
        value={step.player}
        items={items}
        onPick={(key) => {
          const choice = media?.player(key) ?? null;
          // The step's own player Home doesn't list now stays as it is: there is nothing new to pin it to.
          if (choice) onChange(homeSceneMediaPick(step, choice, sceneRoom));
        }}
      />
      {step.player ? (
        <KeyRow
          label={mw.editor.action}
          placeholder={mw.editor.pickAction}
          value={step.act?.kind ?? null}
          items={kinds.map((k) => ({ id: k, title: mw.editor.kind[k] }))}
          onPick={(k) => setAct(homeBlankSceneMediaAct(k as MediaActKind, player))}
        />
      ) : null}
      {step.act ? (
        <ActRows
          act={step.act}
          onChange={setAct}
          player={player}
          choices={choices}
          w={mw}
          scene={{ room: sceneRoom }}
        />
      ) : null}
      {step.room ? <Hint text={fillWords(w.pinned, { room: roomOf(step.room) })} /> : null}
      {step.player && media && !player ? (
        <Text
          size={13}
          lh={1.45}
          color={theme.colors.warnText}
          style={{ paddingHorizontal: 16, paddingVertical: 4 }}
          testID="home-scene-media-unknown"
        >
          {mw.editor.unknown}
        </Text>
      ) : null}
    </>
  );
}

/* After saving --------------------------------------------------------------------------------------------------- */

function NoteLine({
  icon: Icon,
  text,
  tone,
}: {
  icon: LucideIcon;
  text: string;
  tone: 'ok' | 'warn' | 'plain';
}) {
  const theme = useTheme();
  const color =
    tone === 'ok' ? theme.colors.okText : tone === 'warn' ? theme.colors.warnText : theme.colors.mut;
  return (
    <View
      accessible
      accessibilityLabel={text}
      style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}
    >
      <View style={{ marginTop: 2 }}>
        <Icon size={15} color={color} strokeWidth={1.9} />
      </View>
      <Text
        size={13.5}
        lh={1.45}
        color={tone === 'plain' ? theme.colors.mut : theme.colors.ink2}
        style={{ flex: 1 }}
      >
        {text}
      </Text>
    </View>
  );
}

/**
 * Under a saved scene with player steps: whether they wait for an owner's or admin's approval or are approved, which
 * automations apply the scene (they run its steps too), and for owners and admins the review and grant of its steps.
 * The review is mounted for this Home box, person and scene only, so another session never shows what this one read.
 */
export function SceneMediaSaved({
  rules,
  row,
  locale,
}: {
  rules: HomeRulesHere;
  row: Pick<HomeSceneRow, 'scene' | 'media' | 'usedBy'>;
  locale: string | null;
}) {
  const notes = homeSceneMediaNotes(row, { minor: rules.minor, role: rules.role }, { locale });
  const place = useHomeScenePlace();
  const names = useHomeSceneMediaNames(notes.review);
  if (!notes.waits && !notes.granted && !notes.usedBy && !notes.review) return null;
  return (
    <>
      <HomeCard>
        <View
          style={{ padding: 16, gap: 8 }}
          testID="home-scene-media-notes"
          accessibilityLiveRegion="polite"
        >
          {notes.waits ? <NoteLine icon={TriangleAlert} text={notes.waits} tone="warn" /> : null}
          {notes.granted ? <NoteLine icon={Check} text={notes.granted} tone="ok" /> : null}
          {notes.usedBy ? <NoteLine icon={Info} text={notes.usedBy} tone="plain" /> : null}
        </View>
      </HomeCard>
      {notes.review ? (
        <HomeSceneMediaReview
          key={`${place.options.box ?? ''}|${place.options.session ?? ''}|${row.scene}`}
          rules={rules}
          scene={row.scene}
          names={names}
          o={{ locale }}
        />
      ) : null}
    </>
  );
}
