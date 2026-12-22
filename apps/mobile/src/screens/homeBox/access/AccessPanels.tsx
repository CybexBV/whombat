/**
 * The owner's sheet for one gate, garage door or lock on the phone: its form, its guided test, who may open it and
 * taking it away. One sheet whose page changes, because iOS shows no sheet under one that is still going down.
 */
import {
  ACCESS_DAYS,
  ACCESS_FROMS,
  type AccessDays,
  type AccessPersonRow,
  type AccessScreenRow,
  type AccessSuggestion,
  accessDaysText,
  accessKindDriven,
  accessPeopleRows,
  accessScreenRows,
  accessTestView,
  fillWords,
  homeAccessWords,
  homeRoomWords,
} from '@whombat/client/home-box-app';
import {
  type AccessSetupState,
  type HomeAccessPlace,
  useAccessRights,
  useAccessTest,
} from '@whombat/client/home-box-app/react';
import { type ReactNode, useRef, useState } from 'react';
import { View } from 'react-native';
import { Tick } from '../../../homeBoxApp/HomeChoices';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { Check, CircleCheck, Settings, Trash, TriangleAlert, Users } from '../../../ui/icons';
import { Sheet } from '../../../ui/sheet';
import { Frame } from '../RoomPilotSheets';
import { PilotActions, PilotButton } from '../roomPilotParts';
import { AccessForm } from './AccessForm';
import { AccessSelect } from './accessFields';
import { AccessNote, AccessProblem } from './accessLines';

export type AccessPanel =
  | { kind: 'form'; device: string | null; suggestion?: AccessSuggestion }
  | { kind: 'test' | 'rights' | 'remove'; device: string };

export function AccessPanels({
  place,
  state,
  panel,
  onPanel,
  onGone,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  panel: AccessPanel | null;
  onPanel: (next: AccessPanel | null) => void;
  /** The door was taken away. */
  onGone?: () => void;
}) {
  const w = homeAccessWords(place.o.locale);
  // The last page stays drawn while the sheet slides away.
  const last = useRef(panel);
  if (panel) last.current = panel;
  const shown = panel ?? last.current;
  if (!shown) return null;
  const close = () => onPanel(null);
  const name = state.answer?.points.find((p) => p.device === shown.device)?.setup.name ?? '';
  const closeWord = homeRoomWords(place.o.locale).act.close;
  const title = {
    form: name || w.setup.add,
    test: fillWords(w.testing.title, { name }),
    rights: `${w.rights.title} · ${name}`,
    remove: `${w.setup.remove} · ${name}`,
  }[shown.kind];
  const icon = { form: Settings, test: CircleCheck, rights: Users, remove: Trash }[shown.kind];
  return (
    <Sheet visible={panel !== null} onClose={close} label={title} closeLabel={closeWord} maxHeight="92%">
      <Frame icon={icon} title={title} close={closeWord} onClose={close}>
        {panel === null ? null : panel.kind === 'form' ? (
          <AccessForm
            key={panel.device ?? panel.suggestion?.id ?? 'new'}
            place={place}
            state={state}
            device={panel.device}
            suggestion={panel.suggestion ?? null}
            onClose={close}
            onSaved={(device, ready) => onPanel(ready ? null : { kind: 'test', device })}
          />
        ) : panel.kind === 'test' ? (
          <AccessTest
            key={panel.device}
            place={place}
            state={state}
            device={panel.device}
            onClose={close}
            onRights={() => onPanel({ kind: 'rights', device: panel.device })}
          />
        ) : panel.kind === 'rights' ? (
          <AccessRights key={panel.device} place={place} device={panel.device} name={name} onClose={close} />
        ) : (
          <AccessRemove
            place={place}
            state={state}
            device={panel.device}
            name={name}
            onClose={close}
            onRemoved={() => {
              close();
              onGone?.();
            }}
          />
        )}
      </Frame>
    </Sheet>
  );
}

function Para({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={14.5} lh={1.5} color={theme.colors.ink2} style={{ marginTop: 12 }}>
      {children}
    </Text>
  );
}

function AccessRemove({
  place,
  state,
  device,
  name,
  onClose,
  onRemoved,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  device: string;
  name: string;
  onClose: () => void;
  onRemoved: () => void;
}) {
  const w = homeAccessWords(place.o.locale).setup;
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <>
      <Para>{fillWords(w.removeAsk, { name })}</Para>
      <AccessProblem text={problem} />
      <PilotActions top={24}>
        <PilotButton label={w.cancel} grow onPress={onClose} />
        <PilotButton
          label={w.remove}
          kind="primary"
          grow
          busy={state.busy}
          onPress={() =>
            void state.remove(device).then((why) => {
              if (why) setProblem(why);
              else onRemoved();
            })
          }
        />
      </PilotActions>
    </>
  );
}

/* The guided test ------------------------------------------------------------------------------------------------ */

function AccessTest({
  place,
  state,
  device,
  onClose,
  onRights,
}: {
  place: HomeAccessPlace;
  state: AccessSetupState;
  device: string;
  onClose: () => void;
  onRights: () => void;
}) {
  const theme = useTheme();
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const wt = w.testing;
  const t = useAccessTest(place, state, device);
  const setup = t.row?.setup;
  if (!setup || !state.answer) return null;
  const live = accessKindDriven(state.answer.drives, setup.kind);
  const view = t.testing ? accessTestView(t.testing, setup, live, o) : null;
  const now = view?.now;
  const step = (text: string) => (
    <Text
      size={18}
      weight={600}
      lh={1.4}
      accessibilityLiveRegion="polite"
      testID={`access-step-${now?.step ?? (t.done ? 'done' : 'start')}`}
      style={{ marginTop: 16 }}
    >
      {text}
    </Text>
  );
  const actions = (children: ReactNode) => <PilotActions top={24}>{children}</PilotActions>;
  return (
    <>
      {live ? null : <AccessNote>{w.line.rehearsal}</AccessNote>}
      {view?.seen.map((x) => (
        <View key={x.key} accessible style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
          <Check size={17} color={theme.colors.okText} strokeWidth={2} />
          <Text size={14} lh={1.4} color={theme.colors.mut} style={{ flex: 1 }}>
            {x.text}
          </Text>
          <Text size={13} color={theme.colors.okText}>
            {wt.seen}
          </Text>
        </View>
      ))}
      {step(t.done ? fillWords(wt.passed, { name: setup.name }) : (now?.text ?? wt.intro))}
      {now?.step === 'see' ? (
        <View style={{ gap: 6, marginTop: 8 }}>
          <Text size={14} color={theme.colors.mut}>
            {wt.waiting}
          </Text>
          {now.flip ? (
            <PilotButton
              label={wt.wrongWay}
              kind="bare"
              disabled={t.busy}
              onPress={() => now.flip && void t.flip(now.flip)}
            />
          ) : null}
        </View>
      ) : null}
      {now?.step === 'press' ? (
        <PilotActions>
          {now.actions.map((x) => (
            <PilotButton
              key={x.action}
              label={x.label}
              spoken={fillWords(w.act.spoken, { action: x.label, name: setup.name })}
              kind="primary"
              grow
              disabled={t.busy}
              onPress={() => t.press(x.action)}
            />
          ))}
        </PilotActions>
      ) : null}
      {now?.step === 'saw' ? (
        <PilotActions>
          {now.answers.map((x) => (
            <PilotButton key={x.saw} label={x.label} grow disabled={t.busy} onPress={() => t.moved(x.saw)} />
          ))}
        </PilotActions>
      ) : null}
      {view?.disagrees ? (
        <Text size={14} lh={1.45} color={theme.colors.warnText} style={{ marginTop: 12 }}>
          {view.disagrees}
        </Text>
      ) : null}
      {view?.travel ? (
        <Text size={14} color={theme.colors.mut} style={{ marginTop: 12 }}>
          {view.travel}
        </Text>
      ) : null}
      <AccessProblem text={t.problem} />
      {t.done
        ? actions(
            <>
              <PilotButton label={w.act.done} grow onPress={onClose} />
              <PilotButton label={wt.rightsNext} kind="primary" grow onPress={onRights} />
            </>,
          )
        : !view
          ? actions(
              <>
                <PilotButton label={w.act.cancel} grow onPress={onClose} />
                <PilotButton label={wt.start} kind="primary" grow busy={t.busy} onPress={t.start} />
              </>,
            )
          : now?.step === 'finish'
            ? actions(
                <>
                  <PilotButton label={w.act.cancel} grow onPress={onClose} />
                  <PilotButton label={wt.finish} kind="primary" grow busy={t.busy} onPress={t.finish} />
                </>,
              )
            : actions(
                <PilotButton
                  label={now?.step === 'no_press' ? wt.close : w.act.cancel}
                  grow
                  onPress={onClose}
                />,
              )}
    </>
  );
}

/* Who may open it ----------------------------------------------------------------------------------------------- */

type Rights = ReturnType<typeof useAccessRights>;

function AccessRights({
  place,
  device,
  name,
  onClose,
}: {
  place: HomeAccessPlace;
  device: string;
  name: string;
  onClose: () => void;
}) {
  const theme = useTheme();
  const { o } = place;
  const w = homeAccessWords(o.locale);
  const wr = w.rights;
  const state = useAccessRights(place, device);
  const { rights } = state;
  return (
    <>
      <Para>{wr.line}</Para>
      <AccessProblem text={state.wrongRoute ? wr.refused.route : (state.failed ?? state.problem)} />
      {!rights && !state.failed && !state.wrongRoute ? <Para>{w.setup.loading}</Para> : null}
      {rights
        ? accessPeopleRows(rights, o).map((p) => (
            <PersonRow key={p.person} row={p} state={state} place={place} />
          ))
        : null}
      {rights?.screens.length ? (
        <>
          <Text size={17} weight={700} accessibilityRole="header" style={{ marginTop: 20 }}>
            {wr.screens}
          </Text>
          <Text size={14} lh={1.45} color={theme.colors.mut}>
            {wr.screensLine}
          </Text>
          {accessScreenRows(rights, o).map((s) => (
            <ScreenRow key={s.screen} row={s} state={state} place={place} name={name} />
          ))}
        </>
      ) : null}
      <PilotActions top={24}>
        <PilotButton label={w.act.done} kind="primary" grow onPress={onClose} />
      </PilotActions>
    </>
  );
}

const rowStyle = (line: string) =>
  ({ paddingVertical: 12, gap: 8, borderTopWidth: 1, borderTopColor: line, marginTop: 4 }) as const;

function PersonRow({ row, state, place }: { row: AccessPersonRow; state: Rights; place: HomeAccessPlace }) {
  const theme = useTheme();
  const { o } = place;
  const wr = homeAccessWords(o.locale).rights;
  const [days, setDays] = useState<AccessDays>(null);
  const busy = state.busy !== null;
  return (
    <View style={rowStyle(theme.colors.line)} testID={`access-person-${row.person}`}>
      <Text size={15.5} weight={600}>
        {row.name}
      </Text>
      {row.line ? (
        <Text size={13} color={theme.colors.mut}>
          {row.line}
        </Text>
      ) : null}
      <AccessSelect
        label={`${wr.title}, ${row.name}`}
        value={row.from}
        disabled={busy}
        options={ACCESS_FROMS.map((f) => ({ value: f, label: wr[f] }))}
        onChange={(from) => state.person(row.person, from, from === 'no' ? null : days)}
        hideLabel
      />
      {row.from !== 'no' ? (
        <AccessSelect<AccessDays | 'now'>
          label={`${wr.howLong}, ${row.name}`}
          value={row.line ? 'now' : null}
          disabled={busy}
          options={[
            ...(row.line ? [{ value: 'now' as const, label: row.line }] : []),
            ...ACCESS_DAYS.map((d) => ({ value: d, label: accessDaysText(d, o) })),
          ]}
          onChange={(d) => {
            if (d === 'now') return;
            setDays(d);
            state.person(row.person, row.from, d);
          }}
          hideLabel
        />
      ) : null}
    </View>
  );
}

function ScreenRow({
  row,
  state,
  place,
  name,
}: {
  row: AccessScreenRow;
  state: Rights;
  place: HomeAccessPlace;
  name: string;
}) {
  const theme = useTheme();
  const w = homeAccessWords(place.o.locale);
  const wr = w.rights;
  const [asking, setAsking] = useState(false);
  const busy = state.busy !== null;
  const words = { never: wr.screenNever, unlocked: wr.screenUnlocked, always: wr.screenAlways };
  // One that needs an update can't be held: the choice isn't there, and why stands under its name.
  const offered = (['never', 'unlocked', 'always'] as const).filter((x) => x !== 'always' || row.canHold);
  return (
    <View style={rowStyle(theme.colors.line)} testID={`access-screen-${row.screen}`}>
      <Text size={15.5} weight={600}>
        {row.name}
      </Text>
      {row.canHold ? null : (
        <Text size={13} color={theme.colors.mut}>
          {wr.screenOld}
        </Text>
      )}
      <AccessSelect
        label={`${wr.title}, ${row.name}`}
        value={row.right.open}
        disabled={busy}
        options={offered.map((x) => ({ value: x, label: words[x] }))}
        onChange={(open) => {
          if (open === 'always' && row.right.open !== 'always') setAsking(true);
          else state.screen(row.screen, { ...row.right, open });
        }}
        hideLabel
      />
      {asking ? (
        <View
          accessibilityRole="alert"
          style={{ padding: 12, gap: 4, borderRadius: 12, backgroundColor: theme.colors.sf2 }}
        >
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <TriangleAlert
              size={16}
              color={theme.colors.warnText}
              strokeWidth={1.9}
              style={{ marginTop: 3 }}
            />
            <Text size={14.5} lh={1.45} style={{ flex: 1 }}>
              {fillWords(wr.screenAlwaysAsk, { name })}
            </Text>
          </View>
          <PilotActions top={8}>
            <PilotButton label={w.act.cancel} grow onPress={() => setAsking(false)} />
            <PilotButton
              label={wr.turnOn}
              kind="primary"
              grow
              onPress={() => {
                setAsking(false);
                state.screen(row.screen, { ...row.right, open: 'always' });
              }}
            />
          </PilotActions>
        </View>
      ) : null}
      <Tick
        label={wr.screenClose}
        checked={row.right.close}
        disabled={busy}
        onChange={(close) => state.screen(row.screen, { ...row.right, close })}
      />
    </View>
  );
}
