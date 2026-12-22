/**
 * Camera access in a Home box's Settings on the phone, for its owner (Home API 2.31, `cameras.access`): who may see
 * snapshots or live view of which camera, by person, until when, and why a grant paused (their role changed); Revoke
 * for each; and Give access, where the owner chooses the person, the camera, what they may see and for how long, nothing
 * chosen for them. Every change names the revision the owner saw; a refusal or a lost answer reads the list again and
 * nothing is sent again by itself. Changes need the home network or the box's own Link; elsewhere the part says so.
 */
import {
  CAMERA_MEDIA_OPS,
  type CameraGrantRow,
  fillWords,
  HOME_CAMERA_GRANT_DAYS,
  HOME_CAMERA_GRANT_EMPTY,
  type HomeCameraGrantDraft,
  type HomeCamerasWords,
  homeAppErrorText,
  homeCameraAccessRefusalText,
  homeCameraDaysText,
  homeCameraGrantChoice,
  homeCameraGrantMissingText,
  homeCameraGrantPeople,
  homeCameraGrantStreamText,
  homeCameraGrantsByPerson,
  homeCameraKey,
  homeCamerasAccess,
  homeCamerasWords,
} from '@whombat/client/home-box-app';
import {
  type HomeCameraAccessChange,
  useHomeCameraAccess,
  useHomeCameraAccessChange,
  useHomeCameras,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { useMemo, useState } from 'react';
import { View } from 'react-native';
import { useI18n } from '../i18n';
import { Card, ErrorLine } from '../managed/ui';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { tint } from '../ui/glanceColors';
import { ShieldCheck, TriangleAlert } from '../ui/icons';
import { Button } from '../ui/primitives';
import { type HomeCamerasPlace, useHomeCamerasPlace } from './camerasHere';
import { Pill, Tick } from './HomeChoices';
import type { HomeBoxHere } from './here';
import { MoveChip } from './moveParts';

type O = { locale: string };

/** Camera access in the open Home box's Settings, for its owner, from 2.31. */
export function HomeCameraAccessPart({
  here,
  camera = null,
}: {
  here: HomeBoxHere;
  /** A camera just connected, whose form opens filled in. */
  camera?: string | null;
}) {
  const place = useHomeCamerasPlace(here);
  const { rawLocale } = useI18n();
  const o = useMemo(() => ({ locale: rawLocale }), [rawLocale]);
  return place ? <CameraAccess place={place} o={o} camera={camera} /> : null;
}

/** What the change says, once: given, revoked, refused, lost or failed. */
function changeText(s: HomeCameraAccessChange, o: O, names: ReadonlyMap<string, string>) {
  const w = homeCamerasWords(o.locale).access;
  const camera = (g: CameraGrantRow) => names.get(homeCameraKey(g)) ?? w.gone;
  switch (s.status) {
    case 'given':
      return { alert: false, text: fillWords(w.granted, { name: s.grant.name, camera: camera(s.grant) }) };
    case 'revoked':
      return { alert: false, text: fillWords(w.revoked, { name: s.grant.name, camera: camera(s.grant) }) };
    case 'refused':
      return { alert: true, text: homeCameraAccessRefusalText(s.why, o) };
    case 'lost':
      return { alert: true, text: w.lost };
    case 'failed':
      return { alert: true, text: homeAppErrorText(s.error, o) };
    default:
      return null;
  }
}

function CameraAccess({ place, o, camera }: { place: HomeCamerasPlace; o: O; camera: string | null }) {
  const theme = useTheme();
  const w = useMemo(() => homeCamerasWords(o.locale), [o.locale]);
  const access = homeCamerasAccess(place.version, place);
  const shown = access.view === 'shown' && access.owner;
  const may = access.view === 'shown' && access.grants;
  const list = useHomeCameraAccess(place.app, shown && may);
  const cams = useHomeCameras(place.app, {
    version: place.version,
    role: place.role,
    route: place.route,
    connected: place.connected,
    enabled: shown,
  });
  const change = useHomeCameraAccessChange(place.app, place.box);
  const [form, setForm] = useState(camera !== null);
  /** Filled in once: closing the form and opening it again starts empty, as always. */
  const [first, setFirst] = useState(camera);
  const names = useMemo(
    () => new Map((cams.rows ?? []).map((r) => [homeCameraKey(r), r.name] as const)),
    [cams.rows],
  );
  const groups = useMemo(
    () => (list.grants ? homeCameraGrantsByPerson(list.grants, cams.rows ?? [], cams.now, o) : null),
    [list.grants, cams.rows, cams.now, o],
  );
  if (!shown) return null;
  const said = changeText(change.state, o, names);
  const busy = change.sending || !may || list.revision === null;
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  return (
    <Card label={w.access.title}>
      <View style={{ padding: 16, gap: 10 }} testID="camera-access">
        <Note icon="privacy" testID="camera-access-lead">
          {w.access.lead}
        </Note>
        {!access.connected ? (
          <Note icon="warn" testID="camera-access-offline">
            {w.access.offline}
          </Note>
        ) : !may ? (
          <Note icon="privacy" testID="camera-access-route">
            {w.access.route}
          </Note>
        ) : null}
        {said && !form ? (
          <View
            accessibilityRole={said.alert ? 'alert' : undefined}
            accessibilityLiveRegion="polite"
            testID={`camera-access-${change.state.status}`}
          >
            <Note icon={said.alert ? 'warn' : 'privacy'}>{said.text}</Note>
          </View>
        ) : null}
      </View>
      {may ? (
        <View style={[{ padding: 16, gap: 10 }, line]} testID="camera-access-grants">
          {list.error ? (
            <>
              <ErrorLine text={w.access.failed} />
              <Button label={w.readAgain} variant="secondary" onPress={list.readAgain} />
            </>
          ) : !groups ? (
            <MoveChip tone="plain" text={w.access.loading} busy />
          ) : groups.length === 0 ? (
            <Text size={13.5} color={theme.colors.mut} testID="camera-access-none">
              {w.access.none}
            </Text>
          ) : (
            groups.map((g, i) => (
              <View
                key={g.person}
                style={[{ gap: 8, paddingTop: i ? 12 : 0 }, i ? line : null]}
                testID={`camera-person-${g.person}`}
              >
                <View>
                  <Text size={14.5} weight={600} accessibilityRole="header">
                    {g.name}
                  </Text>
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {g.detail}
                  </Text>
                </View>
                {g.grants.map((v) => (
                  <View key={v.grant} style={{ gap: 3 }} testID={`camera-grant-${v.grant}`}>
                    <Text size={14} weight={600}>
                      {v.camera}
                    </Text>
                    <Text
                      size={13}
                      lh={1.4}
                      color={v.state === 'open' ? theme.colors.ink2 : theme.colors.warnText}
                    >
                      {v.detail}
                    </Text>
                    <View style={{ flexDirection: 'row', marginTop: 4 }}>
                      <Button
                        label={
                          change.state.status === 'sending' && change.state.grant === v.grant
                            ? w.access.revoking
                            : w.access.revoke
                        }
                        accessibilityLabel={v.revokeLabel}
                        variant="secondary"
                        disabled={busy}
                        onPress={() => {
                          if (list.revision !== null) void change.revoke(v.row, list.revision);
                        }}
                      />
                    </View>
                  </View>
                ))}
              </View>
            ))
          )}
          {list.hasMore ? (
            <Button label={w.access.more} variant="quiet" disabled={list.readingMore} onPress={list.more} />
          ) : null}
          {!form ? (
            <Button
              label={w.access.give}
              variant="secondary"
              disabled={busy}
              onPress={() => {
                change.dismiss();
                setForm(true);
              }}
            />
          ) : null}
        </View>
      ) : null}
      {may && form ? (
        <GrantForm
          place={place}
          o={o}
          w={w}
          revision={list.revision}
          cameras={cams.rows ?? []}
          change={change}
          camera={first}
          onClose={() => {
            setForm(false);
            setFirst(null);
          }}
        />
      ) : null}
    </Card>
  );
}

function GrantForm({
  place,
  o,
  w,
  revision,
  cameras,
  change,
  camera,
  onClose,
}: {
  place: HomeCamerasPlace;
  o: O;
  w: HomeCamerasWords;
  revision: number | null;
  cameras: readonly { source: string; camera: string; name: string }[];
  change: ReturnType<typeof useHomeCameraAccessChange>;
  camera: string | null;
  onClose: () => void;
}) {
  const theme = useTheme();
  const people = useHomePeople(place.app, true);
  const options = useMemo(() => homeCameraGrantPeople(people.data, o), [people.data, o]);
  const [draft, setDraft] = useState<HomeCameraGrantDraft>({ ...HOME_CAMERA_GRANT_EMPTY, camera });
  const [tried, setTried] = useState(false);
  const choice = homeCameraGrantChoice(draft, cameras, people.data?.people ?? []);
  const outcome = changeText(change.state, o, new Map());
  const failed = outcome?.alert ? outcome.text : null;
  const set = (next: Partial<HomeCameraGrantDraft>) => {
    change.dismiss();
    setDraft((d) => ({ ...d, ...next }));
  };
  const give = async () => {
    setTried(true);
    if (!choice.ok || revision === null) return;
    const done = await change.give({ ...choice.input, revision });
    if (done.status === 'given') onClose();
  };
  const missing = tried && !choice.ok ? choice.missing : [];
  const line = { borderTopWidth: 1, borderTopColor: theme.colors.line } as const;
  const missingLine = (what: (typeof missing)[number]) =>
    missing.includes(what) ? (
      <Text size={12.5} lh={1.4} color={theme.colors.warnText} accessibilityLiveRegion="polite">
        {homeCameraGrantMissingText(what, o)}
      </Text>
    ) : null;
  return (
    <View style={[{ padding: 16, gap: 8 }, line]} testID="camera-grant">
      <Text size={15} weight={700} accessibilityRole="header">
        {w.access.form.title}
      </Text>
      {failed ? (
        <View accessibilityRole="alert" testID="camera-grant-problem">
          <Note icon="warn">{failed}</Note>
        </View>
      ) : null}
      <Legend>{w.access.form.person}</Legend>
      {people.isError ? (
        <ErrorLine text={homeAppErrorText(people.error, o)} />
      ) : !people.data ? (
        <MoveChip tone="plain" text={w.access.loading} busy />
      ) : (
        <View accessibilityRole="radiogroup" accessibilityLabel={w.access.form.person} style={{ gap: 2 }}>
          {options.map((p) => (
            <View key={p.person}>
              <Pill
                label={p.label}
                role="radio"
                chosen={draft.person === p.person}
                onPress={() => set({ person: p.person })}
                testID={`camera-grant-person-${p.person}`}
              />
              <Text size={12.5} lh={1.4} color={theme.colors.mut}>
                {p.roleLine}
              </Text>
            </View>
          ))}
        </View>
      )}
      {missingLine('person')}
      <Legend>{w.access.form.camera}</Legend>
      {cameras.length === 0 ? (
        <Text size={13} color={theme.colors.mut}>
          {w.access.form.noCameras}
        </Text>
      ) : (
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={w.access.form.camera}
          style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
        >
          {cameras.map((cam) => {
            const key = homeCameraKey(cam);
            return (
              <Pill
                key={key}
                label={cam.name}
                role="radio"
                chosen={draft.camera === key}
                onPress={() => set({ camera: key })}
                testID={`camera-grant-camera-${key}`}
              />
            );
          })}
        </View>
      )}
      {missingLine('camera')}
      <Legend>{w.access.form.media}</Legend>
      {CAMERA_MEDIA_OPS.map((op) => (
        <Tick
          key={op}
          label={w.access.what[op]}
          checked={draft.ops.includes(op)}
          onChange={(on) => set({ ops: on ? [...draft.ops, op] : draft.ops.filter((x) => x !== op) })}
          testID={`camera-grant-media-${op}`}
        >
          {op === 'stream' ? (
            <Text size={12.5} lh={1.4} color={theme.colors.mut}>
              {homeCameraGrantStreamText(homeCamerasAccess(place.version, place), o)}
            </Text>
          ) : null}
        </Tick>
      ))}
      {missingLine('media')}
      <Legend>{w.access.form.days}</Legend>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={w.access.form.days}
        style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 8 }}
      >
        {HOME_CAMERA_GRANT_DAYS.map((d) => (
          <Pill
            key={d}
            label={homeCameraDaysText(d, o)}
            role="radio"
            chosen={draft.days === d}
            onPress={() => set({ days: d })}
            testID={`camera-grant-days-${d}`}
          />
        ))}
      </View>
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {w.access.form.daysLine}
      </Text>
      {missingLine('days')}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8, marginTop: 8 }}>
        <Button
          label={change.sending ? w.access.giving : w.access.give}
          busy={change.sending}
          disabled={revision === null}
          onPress={() => void give()}
        />
        <Button label={w.access.form.cancel} variant="secondary" onPress={onClose} />
      </View>
    </View>
  );
}

function Legend({ children }: { children: string }) {
  const theme = useTheme();
  return (
    <Text size={13} weight={600} color={theme.colors.ink} accessibilityRole="header" style={{ marginTop: 6 }}>
      {children}
    </Text>
  );
}

function Note({ children, icon, testID }: { children: string; icon: 'privacy' | 'warn'; testID?: string }) {
  const theme = useTheme();
  const warn = icon === 'warn';
  const Glyph = warn ? TriangleAlert : ShieldCheck;
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        gap: 10,
        padding: 12,
        borderRadius: 12,
        backgroundColor: warn ? tint(theme.colors.warn, 0.1) : theme.colors.sf2,
      }}
    >
      <Glyph
        size={16}
        color={warn ? theme.colors.warnText : theme.colors.mut}
        strokeWidth={1.75}
        style={{ marginTop: 1 }}
      />
      <Text size={13.5} lh={1.45} color={theme.colors.ink2} style={{ flex: 1 }}>
        {children}
      </Text>
    </View>
  );
}
