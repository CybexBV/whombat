/**
 * Buttons and switching a room off in the phone's automation editor (Home API 2.54; docs/decisions/home.md HOM-325): the
 * start “Someone uses a button” with its picker by room and how it is used, “Push the button now”, a sheet that listens
 * while someone pushes one, the step “Switch a room off”, and the sheet that says what goes off with a room (the room's
 * page opens it too). A button or a room the Home box doesn't list any more shows as such and stays as it is. Words and
 * checks are `@whombat/client/home-box`'s, shared with the web.
 */
import { useNavigation } from '@react-navigation/native';
import type { NativeStackNavigationProp } from '@react-navigation/native-stack';
import {
  type HomeButtonRow,
  type HomeDoForm,
  type HomeEditorChoices,
  type HomeRoomOffForm,
  type HomeRoomOffRowView,
  type HomeWhenForm,
  homeButtonKey,
  homeButtonLabel,
  homeButtonSwitches,
  homeButtonsSpoken,
  homeHeardRows,
  homePressChoices,
  homePressKey,
  homePressOfKey,
  homeRoomOffNow,
  homeRoomOffRows,
  homeRuleEditorWords,
  homeWhenFromHeard,
  homeWhenWithButton,
} from '@whombat/client/home-box';
import { fillWords } from '@whombat/client/home-box-app';
import { useHomeButtonClash, useHomeButtonFind, useHomeRoomOff } from '@whombat/client/home-box-app/react';
import { formatLocaleList } from '@whombat/core/i18n';
import { createContext, useContext, useRef, useState } from 'react';
import { Switch, View } from 'react-native';
import { useI18n } from '../../i18n';
import type { RootStackParamList } from '../../navigation/routes';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { ListChecks, Radio } from '../../ui/icons';
import { PickerRow } from '../../ui/pickerRow';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Choice, type EW, Hint, menu, NumberRow, RuleAlerts } from './HomeRuleEditorInputs';
import { HomeSmallButton } from './parts';
import { HomeEditorButton } from './rules';
import { type HomeRulesHere, useHomeRulesHere } from './rulesHere';

type ButtonWhen = Extract<HomeWhenForm, { on: 'button' }>;

/** The automation being changed, or null for a new one: a button may start others besides it. */
export const RuleSelf = createContext<string | null>(null);

/* The start ------------------------------------------------------------------------------------------------------ */

/** “Someone uses a button”: which one, by room or by pushing it, and how it is used. */
export function ButtonRows({
  when,
  onChange,
  choices,
  w,
  locale,
}: {
  when: ButtonWhen;
  onChange: (when: HomeWhenForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const r = useHomeRulesHere();
  const rule = useContext(RuleSelf);
  const { form } = useContext(RuleAlerts);
  const [finding, setFinding] = useState(false);
  const buttons = choices.buttons ?? null;
  const row = when.button ? (buttons?.of(when.button) ?? null) : null;
  const clash = useHomeButtonClash(r?.app ?? null, { row, when, starts: form?.when ?? [], rule });
  const rows = buttons?.rooms.flatMap((x) => x.buttons) ?? [];
  const picked = when.button ? homeButtonKey(when.button) : null;
  const shown = homeButtonLabel(when.button, buttons, w) ?? w.button.pick;
  const press = homePressChoices(row, when.press, w);
  const switches = homeButtonSwitches(row, choices);
  const sceneName =
    when.press?.is === 'scene'
      ? (row?.scenes?.find((s) => when.press?.is === 'scene' && s.number === when.press.number)?.name ?? null)
      : null;
  return (
    <>
      <View style={{ paddingHorizontal: 6 }}>
        <HomeEditorButton label={w.find.open} icon={Radio} onPress={() => setFinding(true)} />
      </View>
      {rows.length || when.button ? (
        <PickerRow
          label={w.button.button}
          value={shown}
          spoken={`${w.button.button}: ${shown}`}
          menu={menu(
            (buttons?.rooms ?? []).map((x) => [
              {
                id: `room:${x.id ?? '-'}`,
                title: x.name ?? w.button.roomless,
                children: [
                  x.buttons.map((one: HomeButtonRow) => {
                    const id = homeButtonKey(one.button);
                    return { id, title: one.name, checked: id === picked };
                  }),
                ],
              },
            ]),
            w.button.button,
          )}
          onPick={(id) => {
            const next = rows.find((x) => homeButtonKey(x.button) === id);
            if (next) onChange(homeWhenWithButton(when, next));
          }}
          last
        />
      ) : (
        <Hint
          text={buttons ? w.button.none : choices.buttons === null ? w.button.reading : w.button.unread}
        />
      )}
      {when.button && (press.length > 1 || when.press?.is !== 'scene') ? (
        <Choice
          label={w.button.how}
          value={when.press ? homePressKey(when.press) : ('' as never)}
          items={[
            ...(when.press ? [] : [{ id: '' as never, title: w.button.pickHow }]),
            ...press.map((p) => ({ id: p.key, title: p.label })),
          ]}
          onPick={(key) => key && onChange({ ...when, press: homePressOfKey(key, row, when.press) })}
        />
      ) : null}
      {when.press?.is === 'scene' ? (
        <NumberRow
          label={w.button.sceneNumber}
          value={when.press.number}
          onChange={(number) => onChange({ ...when, press: { is: 'scene', number } })}
          hint={sceneName}
        />
      ) : null}
      {switches.length ? (
        <Hint text={fillWords(w.button.switches, { names: formatLocaleList(switches, locale) })} />
      ) : null}
      {clash ? <Hint text={w.button[clash]} /> : null}
      <Sheet visible={finding} onClose={() => setFinding(false)} label={w.find.title} title={w.find.title}>
        {finding && r ? (
          <ButtonFind
            rules={r}
            choices={choices}
            before={when}
            w={w}
            onUse={(next) => {
              onChange(next);
              setFinding(false);
            }}
            onClose={() => setFinding(false)}
          />
        ) : null}
      </Sheet>
    </>
  );
}

/* Push the button now -------------------------------------------------------------------------------------------- */

/** Listens for a minute while someone pushes a button: the first one heard shows at once, later ones above it. */
function ButtonFind({
  rules,
  choices,
  before,
  w,
  onUse,
  onClose,
}: {
  rules: HomeRulesHere;
  choices: HomeEditorChoices;
  before: ButtonWhen;
  w: EW;
  onUse: (when: ButtonWhen) => void;
  onClose: () => void;
}) {
  const theme = useTheme();
  const navigation = useNavigation<NativeStackNavigationProp<RootStackParamList>>();
  const find = useHomeButtonFind(rules.app, rules.scope.connection, true);
  const rows = homeHeardRows(find.heard, choices.allRooms ?? [], w);
  const over = find.phase === 'ended' || find.phase === 'failed';
  const status =
    find.phase === 'failed'
      ? w.find.failed
      : find.phase !== 'ended'
        ? w.find.listening
        : rows.length
          ? w.find.done
          : w.find.none;
  return (
    <SheetScrollView contentContainerStyle={{ padding: 16, gap: 12, paddingBottom: 24 }}>
      <Text size={13.5} lh={1.45} color={theme.colors.mut}>
        {w.find.sub}
      </Text>
      <View accessibilityLiveRegion="polite" style={{ gap: 4 }} testID="home-button-find">
        <Text size={14} color={theme.colors.ink2}>
          {status}
        </Text>
        {rows.map((row) => {
          const { start } = row;
          return (
            <View
              key={row.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 56,
                borderTopWidth: 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={14.5} weight={600}>
                  {row.title}
                </Text>
                {row.sub ? (
                  <Text size={13} color={theme.colors.mut}>
                    {row.sub}
                  </Text>
                ) : null}
              </View>
              {start ? (
                <HomeSmallButton
                  label={w.find.use}
                  accessibilityLabel={row.useLabel}
                  onPress={() => onUse(homeWhenFromHeard(start, before))}
                />
              ) : (
                <HomeSmallButton
                  label={w.find.add}
                  onPress={() => {
                    onClose();
                    navigation.push('HomeBoxSettings', { box: rules.scope.box, section: 'connectors' });
                  }}
                />
              )}
            </View>
          );
        })}
      </View>
      {over ? <Button variant="secondary" size="lg" label={w.find.again} onPress={find.again} /> : null}
    </SheetScrollView>
  );
}

/* Switch a room off ---------------------------------------------------------------------------------------------- */

/** “Switch a room off”: which room, how much of it, what goes off now, and choosing that. */
export function RoomOffRows({
  step,
  onChange,
  choices,
  w,
  locale,
}: {
  step: HomeRoomOffForm;
  onChange: (step: HomeDoForm) => void;
  choices: HomeEditorChoices;
  w: EW;
  locale: string | null;
}) {
  const r = useHomeRulesHere();
  const [choosing, setChoosing] = useState(false);
  const rooms = choices.allRooms ?? [];
  const room = rooms.find((x) => x.id === step.room) ?? null;
  const { off } = useHomeRoomOff(r?.app ?? null, room?.id ?? null, homeButtonsSpoken(r?.minor));
  const now = homeRoomOffNow(off, step.what);
  const shown = room?.name ?? (step.room ? w.room.gone : w.room.pick);
  return (
    <>
      <PickerRow
        label={w.room.room}
        value={shown}
        spoken={`${w.room.room}: ${shown}`}
        menu={menu(
          [rooms.map((x) => ({ id: x.id, title: x.name, checked: x.id === step.room }))],
          w.room.room,
        )}
        onPick={(id) => onChange({ ...step, room: id })}
        last
      />
      <Choice
        label={w.room.what}
        value={step.what}
        items={[
          { id: 'lights', title: w.room.lights },
          { id: 'lights_and_devices', title: w.room.devices },
        ]}
        onPick={(what) => onChange({ ...step, what })}
      />
      {room ? (
        <>
          {now ? (
            <Hint
              text={
                now.names.length
                  ? [
                      fillWords(w.room.now, { names: formatLocaleList(now.names, locale) }),
                      ...(now.more ? [fillWords(w.room.more, { count: String(now.more) })] : []),
                    ].join(' ')
                  : w.room.empty
              }
            />
          ) : null}
          <Hint text={w.room.never} />
          <View style={{ paddingHorizontal: 6 }}>
            <HomeEditorButton label={w.room.choose} icon={ListChecks} onPress={() => setChoosing(true)} />
          </View>
          <RoomOffSheet
            open={choosing}
            onClose={() => setChoosing(false)}
            room={room.id}
            roomName={room.name}
          />
        </>
      ) : null}
    </>
  );
}

/** The room page's “What goes off with this room”: for owners and admins of a Home box at 2.54. */
export function RoomOffHere({ room, roomName }: { room: string; roomName: string }) {
  const r = useHomeRulesHere();
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  const [open, setOpen] = useState(false);
  if (!r?.may || !homeButtonsSpoken(r.minor)) return null;
  return (
    <View style={{ alignItems: 'center' }}>
      <HomeEditorButton label={w.room.title} icon={ListChecks} onPress={() => setOpen(true)} />
      <RoomOffSheet open={open} onClose={() => setOpen(false)} room={room} roomName={roomName} />
    </View>
  );
}

/** What goes off with a room: a switch for each light and switched device; one that can't go says why. */
function RoomOffSheet({
  open,
  onClose,
  room,
  roomName,
}: {
  open: boolean;
  onClose: () => void;
  room: string;
  roomName: string;
}) {
  const { rawLocale } = useI18n();
  const w = homeRuleEditorWords(rawLocale);
  return (
    <Sheet visible={open} onClose={onClose} label={w.room.title} title={w.room.title}>
      {open ? <RoomOff room={room} roomName={roomName} w={w} /> : null}
    </Sheet>
  );
}

function RoomOff({ room, roomName, w }: { room: string; roomName: string; w: EW }) {
  const theme = useTheme();
  const r = useHomeRulesHere();
  const s = useHomeRoomOff(r?.app ?? null, room);
  const rows = s.off ? homeRoomOffRows(s.off, w) : null;
  // The switch stands where the person put it until the Home box answers.
  const asked = useRef<boolean | null>(null);
  const list = (title: string, items: HomeRoomOffRowView[]) =>
    items.length ? (
      <View>
        <Text size={13} weight={600} color={theme.colors.mut} accessibilityRole="header">
          {title}
        </Text>
        {items.map((row) => {
          const on = s.setting === row.device && asked.current !== null ? asked.current : row.on;
          return (
            <View
              key={row.device}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52 }}
            >
              <View style={{ flex: 1, minWidth: 0 }}>
                <Text size={15} weight={500}>
                  {row.name}
                </Text>
                {row.why ? (
                  <Text size={13} color={theme.colors.mut}>
                    {row.why}
                  </Text>
                ) : null}
              </View>
              <Switch
                value={on}
                disabled={!row.may || s.setting !== null}
                accessibilityLabel={row.why ? `${row.name}, ${row.why}` : row.name}
                onValueChange={(to) => {
                  asked.current = to;
                  s.set(row.device, to);
                }}
                {...switchColors(theme, on)}
                style={{ minHeight: 44 }}
                testID={`home-room-off-${row.device}`}
              />
            </View>
          );
        })}
      </View>
    ) : null;
  const quiet = (text: string) => (
    <Text size={13.5} lh={1.45} color={theme.colors.mut}>
      {text}
    </Text>
  );
  return (
    <SheetScrollView contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 24 }}>
      {quiet(fillWords(w.room.sub, { room: roomName }))}
      {rows ? (
        <>
          {list(w.room.lightsHead, rows.lights)}
          {list(w.room.devicesHead, rows.devices)}
          {rows.lights.length || rows.devices.length ? null : quiet(w.room.none)}
          {s.off?.more ? quiet(w.room.left(s.off.more)) : null}
        </>
      ) : s.read.isError ? (
        <>
          {quiet(w.room.failed)}
          <Button variant="secondary" size="lg" label={w.room.retry} onPress={() => void s.read.refetch()} />
        </>
      ) : (
        quiet('…')
      )}
      {s.failed ? (
        <Text size={13} color={theme.colors.warnText} accessibilityLiveRegion="polite">
          {w.room.saveFailed}
        </Text>
      ) : null}
    </SheetScrollView>
  );
}
