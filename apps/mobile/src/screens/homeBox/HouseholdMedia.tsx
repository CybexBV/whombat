/**
 * Players and screens on Home on the phone (Home API 2.35, `docs/contracts/home-media.md`): each player's row with its
 * state as Home last heard it, its group, and a sheet with what the person may ask of it now. Every press is one action
 * with a request id of its own, sent once: nothing is queued, retried or sent again by itself, an offline player or an
 * offline app sends nothing, and an answer that never came is said as unknown. A player set to “Ask me” asks first, and
 * only the person's yes sends it. Words and decisions come from `@whombat/client/home-box-app` (`media.ts`).
 */
import { type HomeViewOptions, homeMediaNames, homeMediaWords } from '@whombat/client/home-box';
import {
  fillWords,
  HOME_MEDIA_LOUDER_STEP,
  type HomeMediaAccess,
  type HomeMediaActState,
  type HomeMediaPlayerView,
  homeAppErrorText,
  homeMediaAskText,
  homeMediaGroupView,
  homeMediaJoinAct,
  homeMediaJoinChoices,
  homeMediaOutcome,
  homeMediaPercentOf,
  homeMediaPlayerView,
  type MediaAct,
  type MediaKind,
  type MediaPlayerRow,
} from '@whombat/client/home-box-app';
import { useHomeMedia, useHomeMediaAct, useHomeMediaVolumes } from '@whombat/client/home-box-app/react';
import { type ReactNode, useEffect, useMemo, useState } from 'react';
import { Platform, View } from 'react-native';
import { type HomeCamerasPlace, useHomeCamerasPlace } from '../../homeBoxApp/camerasHere';
import { HomeAddMediaRow } from '../../homeBoxApp/HomeConnectRows';
import { useHomeBoxScope } from '../../homeBoxApp/here';
import { Text } from '../../theme/Text';
import { TextInput } from '../../theme/TextInput';
import { useTheme } from '../../theme/theme';
import { textMetrics } from '../../theme/type';
import {
  CircleAlert,
  Disc3,
  Link2,
  type LucideIcon,
  Presentation,
  Projector,
  Radio,
  RefreshCw,
  Speaker,
  Tv,
  WifiOff,
} from '../../ui/icons';
import { TogglesRow } from './HomeRuleEditorInputs';
import {
  announce,
  HouseholdButton,
  HouseholdCard,
  HouseholdMore,
  HouseholdNoticeView,
  HouseholdRowView,
  HouseholdSheet,
  useShownSheet,
} from './householdParts';

const KIND_ICONS: Record<MediaKind, LucideIcon> = {
  media_player: Speaker,
  tv: Tv,
  projector: Projector,
  projection_screen: Presentation,
  av_receiver: Speaker,
  radio_tuner: Radio,
  media_appliance: Disc3,
};

type Words = ReturnType<typeof homeMediaWords>;
type Names = ReturnType<typeof homeMediaNames>;
type Send = (act: MediaAct) => void;

/** Players and screens on the open Home box's Home tab, from 2.35. */
export function HouseholdMediaHere({
  o,
  rooms,
}: {
  o: HomeViewOptions;
  rooms?: ReadonlyMap<string, string> | null;
}) {
  const place = useHomeCamerasPlace(useHomeBoxScope());
  return place ? <HouseholdMedia place={place} o={o} rooms={rooms ?? null} /> : null;
}

export function HouseholdMedia({
  place,
  o,
  rooms,
}: {
  place: HomeCamerasPlace;
  o: HomeViewOptions;
  rooms: ReadonlyMap<string, string> | null;
}) {
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  const media = useHomeMedia(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
  });
  const action = useHomeMediaAct(place.app, { box: place.box, session: place.session });
  const [open, setOpen] = useState<string | null>(null);
  const { access, rows, groups } = media;
  const names = useMemo(
    () => homeMediaNames(rows ?? [], groups, (id) => rooms?.get(id) ?? null),
    [rows, groups, rooms],
  );
  const views = useMemo(
    () => (rows ?? []).map((row) => homeMediaPlayerView(row, { access, groups, names, now: media.now }, o)),
    [rows, access, groups, names, media.now, o],
  );
  const groupViews = useMemo(
    () => (groups ?? []).map((g) => homeMediaGroupView(g, names, o)),
    [groups, names, o],
  );
  // Another Home box: its sheet closes with it.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the box matters here
  useEffect(() => setOpen(null), [place.box]);
  if (access.view === 'older') return null;
  if (media.error)
    return (
      <HouseholdCard title={w.title}>
        <View testID="media-failed" accessibilityRole="alert">
          <HouseholdNoticeView
            icon={WifiOff}
            text={homeAppErrorText(media.error, o)}
            tone="warn"
            action={{ label: w.readAgain, icon: RefreshCw, onPress: media.readAgain }}
          />
        </View>
      </HouseholdCard>
    );
  // Nothing to show until Home lists a player: no card for a home without any, only the owner's way to add one.
  if (!views.length) return rows && place.connected ? <HomeAddMediaRow what="players" /> : null;
  const shown = open ? (views.find((v) => v.key === open) ?? null) : null;
  return (
    <>
      <HouseholdCard title={w.title}>
        {!place.connected ? (
          <View testID="media-offline">
            <HouseholdNoticeView icon={WifiOff} text={w.offline} />
          </View>
        ) : null}
        {views.map((v, i) => (
          <View key={v.key} testID={`media-${v.key}`}>
            <HouseholdRowView
              row={{
                glyph: 'house',
                tone: v.availability !== 'online' || !v.fresh ? 'amber' : null,
                title: v.name,
                detail: [v.roomName, v.line, v.stale].filter(Boolean).join(' · '),
                to: null,
              }}
              icon={KIND_ICONS[v.kind]}
              first={i === 0}
              end={
                <HouseholdButton
                  label={w.row.control}
                  spoken={fillWords(w.row.open, { name: v.name })}
                  onPress={() => {
                    action.dismiss();
                    setOpen(v.key);
                  }}
                />
              }
            />
          </View>
        ))}
        {groupViews.map((g) => (
          <View key={g.key} testID={`media-group-${g.key}`}>
            <HouseholdRowView
              row={{
                glyph: 'house',
                tone: g.availability !== 'online' ? 'amber' : null,
                title: g.name,
                detail: [g.line, g.missing].filter(Boolean).join(' · '),
                to: null,
              }}
              icon={Link2}
            />
          </View>
        ))}
        {media.hasMore ? <HouseholdMore label={w.more} onPress={media.more} /> : null}
      </HouseholdCard>
      <PlayerSheet
        view={shown}
        rows={rows ?? []}
        access={access}
        names={names}
        state={action.state}
        sending={action.sending}
        onSend={(player, act, confirmed) => void action.act(player, act, { confirmed })}
        onClose={() => setOpen(null)}
        o={o}
      />
    </>
  );
}

function PlayerSheet({
  view,
  rows,
  access,
  names,
  state,
  sending,
  onSend,
  onClose,
  o,
}: {
  view: HomeMediaPlayerView | null;
  rows: readonly MediaPlayerRow[];
  access: HomeMediaAccess;
  names: Names;
  state: HomeMediaActState;
  sending: boolean;
  onSend: (player: string, act: MediaAct, confirmed: boolean) => void;
  onClose: () => void;
  o: HomeViewOptions;
}) {
  const theme = useTheme();
  const w = useMemo(() => homeMediaWords(o.locale), [o.locale]);
  // The sheet keeps what it shows while it slides away.
  const kept = useShownSheet(view);
  const [asking, setAsking] = useState<MediaAct | null>(null);
  const key = view?.key ?? null;
  // A question belongs to the player it was asked about.
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the player matters here
  useEffect(() => setAsking(null), [key]);
  const question = view && asking ? homeMediaAskText(view.key, asking, names, o) : null;
  // Live regions reach TalkBack; VoiceOver hears the question and the outcome once each.
  useEffect(() => {
    if (question && Platform.OS === 'ios') announce(question);
  }, [question]);
  const mine = view !== null && state.status !== 'idle' && state.player === view.key;
  const outcome = mine ? homeMediaOutcome(state, names, o) : null;
  const said = outcome?.text ?? null;
  useEffect(() => {
    if (said && Platform.OS === 'ios') announce(said);
  }, [said]);
  const blocked = view?.blocked ?? null;
  const off = view === null || blocked !== null || sending || asking !== null;
  const send: Send = (act) => {
    if (!view || off) return;
    if (view.controls?.ask) setAsking(act);
    else onSend(view.key, act, false);
  };
  const sure = () => {
    if (!view || !asking || sending) return;
    const act = asking;
    setAsking(null);
    // A yes is a new press with a request of its own, sent once.
    onSend(view.key, act, true);
  };
  const status =
    mine && state.status === 'sending'
      ? fillWords(w.control.sending, { name: view.name })
      : outcome && !outcome.urgent
        ? outcome.text
        : '';
  const at = kept ?? view;
  return (
    <HouseholdSheet
      visible={view !== null}
      icon={at ? KIND_ICONS[at.kind] : Speaker}
      title={at?.name ?? ''}
      sub={at ? [at.kindText, at.roomName, at.line].join(' · ') : null}
      close={w.control.close}
      onClose={onClose}
      actions={<HouseholdButton label={w.control.close} kind="primary" grow onPress={onClose} />}
    >
      {view ? (
        <View style={{ gap: 12 }} testID="media-player">
          {[view.stale, ...view.notes, view.last].filter(Boolean).map((line) => (
            <Text key={line} size={13.5} lh={1.45} color={theme.colors.mut}>
              {line}
            </Text>
          ))}
          <View accessibilityLiveRegion="polite" testID="media-status">
            {status ? (
              <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
                {status}
              </Text>
            ) : null}
          </View>
          {outcome?.urgent ? (
            <View accessibilityRole="alert" testID={`media-${state.status}`}>
              <HouseholdNoticeView icon={CircleAlert} text={outcome.text} tone="warn" />
            </View>
          ) : null}
          {blocked === 'away' ? (
            <View testID="media-away">
              <HouseholdNoticeView icon={WifiOff} text={w.control.away} />
            </View>
          ) : blocked === 'offline' ? (
            <View testID="media-player-offline">
              <HouseholdNoticeView icon={WifiOff} text={w.control.offlineOne} />
            </View>
          ) : blocked === 'look' ? (
            <HouseholdNoticeView icon={CircleAlert} text={w.row.look} />
          ) : !view.fresh ? (
            <HouseholdNoticeView icon={CircleAlert} text={w.control.notFresh} />
          ) : null}
          {question ? (
            <View testID="media-ask" style={{ gap: 8 }}>
              <HouseholdNoticeView icon={CircleAlert} text={question} />
              <Line>
                <HouseholdButton label={w.control.askYes} kind="primary" grow onPress={sure} />
                <HouseholdButton label={w.control.askNo} grow onPress={() => setAsking(null)} />
              </Line>
            </View>
          ) : null}
          {view.controls ? (
            <Controls
              key={view.key}
              view={view}
              rows={rows}
              access={access}
              names={names}
              disabled={off}
              send={send}
              w={w}
            />
          ) : null}
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {w.control.once}
          </Text>
        </View>
      ) : null}
    </HouseholdSheet>
  );
}

function Line({ children }: { children: ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>{children}</View>
  );
}

function Section({ title, children }: { title?: string; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 8 }}>
      {title ? (
        <Text size={13} weight={600} color={theme.colors.ink2} accessibilityRole="header">
          {title}
        </Text>
      ) : null}
      {children}
    </View>
  );
}

function PercentInput({
  value,
  onChange,
  label,
  disabled,
}: {
  value: string;
  onChange: (text: string) => void;
  label: string;
  disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <TextInput
      value={value}
      onChangeText={onChange}
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      editable={!disabled}
      keyboardType="number-pad"
      returnKeyType="done"
      maxLength={3}
      cursorColor={theme.colors.ink}
      selectionColor={theme.colors.brand}
      style={{
        minWidth: 84,
        minHeight: 44,
        paddingHorizontal: 10,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        color: theme.colors.ink,
        textAlign: 'right',
        opacity: disabled ? 0.55 : 1,
        ...textMetrics({ size: 15, family: 'mono' }),
        includeFontPadding: false,
      }}
    />
  );
}

function Controls({
  view,
  rows,
  access,
  names,
  disabled,
  send: onSend,
  w,
}: {
  view: HomeMediaPlayerView;
  rows: readonly MediaPlayerRow[];
  access: HomeMediaAccess;
  names: Names;
  disabled: boolean;
  send: Send;
  w: Words;
}) {
  const theme = useTheme();
  const ctl = view.controls;
  const { volume, setVolume, groupVolume, setGroupVolume, send } = useHomeMediaVolumes(ctl, onSend);
  const [position, setPosition] = useState('');
  const [members, setMembers] = useState<readonly string[]>([]);
  const [crossRoom, setCrossRoom] = useState(false);
  if (!ctl) return null;
  const of = (text: string) => `${text} · ${view.name}`;
  const percent = ctl.volume ? homeMediaPercentOf(volume, ctl.volume.max) : null;
  const groupPercent = homeMediaPercentOf(groupVolume);
  const at = position.trim() === '' ? undefined : homeMediaPercentOf(position);
  const choices = ctl.join ? homeMediaJoinChoices(view.row, rows, access, names) : [];
  const shownChoices = choices.filter((ch) => crossRoom || !ch.otherRoom);
  const joinAct = homeMediaJoinAct(
    view.row,
    choices.filter((ch) => members.includes(ch.player) && (crossRoom || !ch.otherRoom)),
    crossRoom,
    access,
  );
  return (
    <View style={{ gap: 18 }} testID="media-controls">
      {ctl.volume ? (
        <Section title={w.control.volume}>
          {ctl.volume.set ? (
            <Line>
              <PercentInput
                value={volume}
                onChange={setVolume}
                label={of(w.control.volume)}
                disabled={disabled}
              />
              <HouseholdButton
                label={w.control.setVolume}
                spoken={of(w.control.setVolume)}
                disabled={disabled || percent === null}
                onPress={() => percent !== null && send({ kind: 'set_volume', percent })}
              />
            </Line>
          ) : null}
          <Text size={13} color={theme.colors.mut}>
            {fillWords(w.control.ceiling, { max: String(ctl.volume.max) })}
          </Text>
          {ctl.volume.step ? (
            <Line>
              <HouseholdButton
                label={w.control.softer}
                spoken={of(w.control.softer)}
                disabled={disabled}
                grow
                onPress={() =>
                  send({ kind: 'step_volume', direction: 'down', stepPct: HOME_MEDIA_LOUDER_STEP })
                }
              />
              <HouseholdButton
                label={w.control.louder}
                spoken={of(w.control.louder)}
                disabled={disabled}
                grow
                onPress={() =>
                  send({ kind: 'step_volume', direction: 'up', stepPct: HOME_MEDIA_LOUDER_STEP })
                }
              />
            </Line>
          ) : null}
        </Section>
      ) : null}
      {ctl.mute ? (
        <Line>
          {ctl.mute.muted !== true ? (
            <HouseholdButton
              label={w.control.mute}
              spoken={of(w.control.mute)}
              disabled={disabled}
              grow
              onPress={() => send({ kind: 'set_mute', muted: true })}
            />
          ) : null}
          {ctl.mute.muted !== false ? (
            <HouseholdButton
              label={w.control.unmute}
              spoken={of(w.control.unmute)}
              disabled={disabled}
              grow
              onPress={() => send({ kind: 'set_mute', muted: false })}
            />
          ) : null}
        </Line>
      ) : null}
      {ctl.sources?.length ? (
        <Section title={w.control.input}>
          <Line>
            {ctl.sources.map((s) => (
              <HouseholdButton
                key={s.source}
                label={s.name}
                spoken={`${w.control.chooseInput}: ${s.name} · ${view.name}`}
                kind={s.on ? 'primary' : 'plain'}
                disabled={disabled}
                onPress={() => send({ kind: 'select_source', source: s.source })}
              />
            ))}
          </Line>
        </Section>
      ) : null}
      {ctl.presets?.length ? (
        <Section title={w.control.radio}>
          <Line>
            {ctl.presets.map((p) => (
              <HouseholdButton
                key={p.preset}
                label={p.name}
                spoken={`${w.control.radio}: ${p.name} · ${view.name}`}
                kind={p.on ? 'primary' : 'plain'}
                disabled={disabled}
                onPress={() => send({ kind: 'tune_radio', preset: p.preset })}
              />
            ))}
          </Line>
        </Section>
      ) : null}
      {ctl.power ? (
        <Section title={w.control.power}>
          <Line>
            <HouseholdButton
              label={w.control.on}
              spoken={of(w.control.on)}
              disabled={disabled}
              grow
              onPress={() => send({ kind: 'display_power', on: true })}
            />
            <HouseholdButton
              label={w.control.off}
              spoken={of(w.control.off)}
              disabled={disabled}
              grow
              onPress={() => send({ kind: 'display_power', on: false })}
            />
          </Line>
        </Section>
      ) : null}
      {ctl.screen ? (
        <Section title={w.control.screen}>
          <Line>
            <PercentInput
              value={position}
              onChange={setPosition}
              label={of(w.control.position)}
              disabled={disabled}
            />
          </Line>
          <Text size={13} color={theme.colors.mut}>
            {w.control.positionHint}
          </Text>
          <Line>
            {(['deploy', 'retract'] as const).map((move) => (
              <HouseholdButton
                key={move}
                label={w.control[move]}
                spoken={of(w.control[move])}
                disabled={disabled || at === null}
                grow
                onPress={() =>
                  at !== null &&
                  send({ kind: 'screen_power', move, ...(at === undefined ? {} : { positionPct: at }) })
                }
              />
            ))}
            <HouseholdButton
              label={w.control.stopMove}
              spoken={of(w.control.stopMove)}
              disabled={disabled}
              grow
              onPress={() => send({ kind: 'screen_power', move: 'stop' })}
            />
          </Line>
        </Section>
      ) : null}
      {ctl.keys?.length ? (
        <Section title={w.control.keys}>
          <Line>
            {ctl.keys.map((k) => (
              <HouseholdButton
                key={k}
                label={w.keys[k]}
                spoken={of(w.keys[k])}
                disabled={disabled}
                onPress={() => send({ kind: 'remote_action', key: k })}
              />
            ))}
          </Line>
        </Section>
      ) : null}
      {ctl.join && choices.length ? (
        <Section title={w.control.together}>
          {choices.some((ch) => ch.otherRoom) ? (
            <TogglesRow
              label={w.control.otherRooms}
              items={[{ id: 'cross', title: w.control.otherRooms }]}
              on={crossRoom ? ['cross'] : []}
              onToggle={() => setCrossRoom((on) => !on)}
              full={disabled}
            />
          ) : null}
          <TogglesRow
            label={w.control.togetherWith}
            items={shownChoices.map((ch) => ({
              id: ch.player,
              title: ch.otherRoom ? `${ch.name} · ${ch.roomName}` : ch.name,
            }))}
            on={members}
            onToggle={(id) => setMembers((m) => (m.includes(id) ? m.filter((p) => p !== id) : [...m, id]))}
            full={disabled}
          />
          <HouseholdButton
            label={w.control.join}
            spoken={of(w.control.join)}
            disabled={disabled || joinAct === null}
            onPress={() => joinAct && send(joinAct)}
          />
        </Section>
      ) : null}
      {ctl.leave ? (
        <HouseholdButton
          label={w.control.leave}
          spoken={of(w.control.leave)}
          disabled={disabled}
          onPress={() => send({ kind: 'group_leave', members: [view.key] })}
        />
      ) : null}
      {ctl.groupVolume ? (
        <Section title={`${w.control.groupVolume} · ${ctl.groupVolume.name}`}>
          <Line>
            <PercentInput
              value={groupVolume}
              onChange={setGroupVolume}
              label={`${w.control.groupVolume} · ${ctl.groupVolume.name}`}
              disabled={disabled}
            />
            <HouseholdButton
              label={w.control.setGroupVolume}
              spoken={`${w.control.setGroupVolume} · ${ctl.groupVolume.name}`}
              disabled={disabled || groupPercent === null}
              onPress={() =>
                ctl.groupVolume &&
                groupPercent !== null &&
                send({ kind: 'group_volume', group: ctl.groupVolume.group, percent: groupPercent })
              }
            />
          </Line>
        </Section>
      ) : null}
    </View>
  );
}
