/** Adding or changing KNX devices on the phone: first the kind, then only the parts that kind has. An address can be
 * typed, picked by name from an ETS project, or found by using the thing itself. */
import {
  fillWords,
  KNX_KINDS,
  KNX_SENDS,
  type KnxAddressField,
  type KnxDeviceRow,
  type KnxDevicesDraft,
  type KnxFormField,
  type KnxFormIssue,
  type KnxKeyRow,
  type KnxPointRow,
  knxCanInvert,
  knxCanRemovePoint,
  knxDeviceName,
  knxGateWord,
  knxInvertWord,
  knxIssueText,
  knxKeyTypes,
  knxMorePoints,
  knxPointFields,
  knxPointTypes,
} from '@whombat/client/home-box-app';
import { type ReactNode, useState } from 'react';
import { View } from 'react-native';
import { HomeCard, HomeCardHead, HomeHeading } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField, FormMessage } from '../ui/formField';
import { ChevronDown, ChevronUp, FileText, Plus, Radio, Trash } from '../ui/icons';
import { Button } from '../ui/primitives';
import { SheetScrollView } from '../ui/sheet';
import { Touchable } from '../ui/Touchable';
import { Tick } from './HomeChoices';
import { KNX_KIND_ICONS, type KnxForm, KnxProjectLine } from './HomeKnxSetupDevices';
import { Choice } from './HomeKnxSetupDraft';
import { KnxFindSheet, KnxProjectSheet } from './HomeKnxSetupFind';
import { Choices, Hint } from './parts';

const PLAIN = {
  autoComplete: 'off',
  autoCorrect: false,
  importantForAutofill: 'no',
} as const;

export function KnxDeviceForm({ k, w, draft }: KnxForm & { draft: KnxDevicesDraft }) {
  const [another, setAnother] = useState(false);
  const [picking, setPicking] = useState<KnxAddressField | null>(null);
  const count = draft.rows.length;
  const choosing = !count || another;
  const title = draft.base ? fillWords(w.form.change, { name: draft.base.name }) : w.form.add;
  return (
    <View style={{ gap: 14 }}>
      <HomeHeading title={title} />
      {count ? (
        <>
          <Hint>{w.form.guide}</Hint>
          {!k.project ? <KnxProjectLine k={k} w={w} /> : null}
        </>
      ) : null}
      {draft.rows.map((row, index) => (
        <DeviceFields
          key={row.id}
          k={k}
          w={w}
          row={row}
          index={index}
          numbered={count > 1}
          remove={!draft.base && count > 1}
          pick={setPicking}
        />
      ))}
      {choosing ? (
        <Kinds
          w={w}
          gate={knxGateWord(k.minor, w)}
          choose={(kind) => {
            k.addDevice(kind, w);
            setAnother(false);
          }}
        />
      ) : (
        <>
          <Button
            wrap
            label={draft.base ? w.form.reviewChange : w.form.review}
            disabled={!!k.busy}
            onPress={() => void k.reviewDraft()}
          />
          {k.canAddRow ? (
            <Button
              wrap
              variant="secondary"
              icon={Plus}
              label={w.form.another}
              disabled={!!k.busy}
              onPress={() => setAnother(true)}
            />
          ) : null}
        </>
      )}
      <Button
        wrap
        variant="secondary"
        label={w.cancel}
        disabled={!!k.busy}
        onPress={() => (another && count ? setAnother(false) : k.cancelDraft())}
      />
      <KnxFindSheet k={k} w={w} />
      <KnxProjectSheet k={k} w={w} target={picking} close={() => setPicking(null)} />
    </View>
  );
}

function Kinds({
  w,
  gate,
  choose,
}: Pick<KnxForm, 'w'> & { gate: string; choose: (kind: (typeof KNX_KINDS)[number]) => void }) {
  const theme = useTheme();
  return (
    <View style={{ gap: 10 }}>
      <Text size={15} weight={600}>
        {w.kinds}
      </Text>
      <HomeCard>
        {KNX_KINDS.map((kind, i) => {
          const Icon = KNX_KIND_ICONS[kind];
          return (
            <Touchable
              key={kind}
              accessibilityRole="button"
              accessibilityLabel={w.kind[kind]}
              accessibilityHint={w.kindSub[kind]}
              feedback="wash"
              onPress={() => choose(kind)}
              style={{
                minHeight: 60,
                flexDirection: 'row',
                alignItems: 'center',
                gap: 14,
                paddingHorizontal: 16,
                paddingVertical: 10,
                borderTopWidth: i ? 1 : 0,
                borderTopColor: theme.colors.line,
              }}
            >
              <Icon size={20} color={theme.colors.ink2} />
              <View style={{ flex: 1, gap: 2 }}>
                <Text size={15.5} weight={600}>
                  {w.kind[kind]}
                </Text>
                <Hint>{w.kindSub[kind]}</Hint>
              </View>
            </Touchable>
          );
        })}
      </HomeCard>
      <Hint>{gate}</Hint>
    </View>
  );
}

interface RowProps extends KnxForm {
  row: KnxDeviceRow;
  index: number;
  pick: (target: KnxAddressField) => void;
}

function issueOf({ k, w, row, index }: RowProps, at: KnxFormIssue['at'], field: KnxFormField | null) {
  const issue = k.issues.find((i) => i.index === index && i.at === at && i.field === field);
  return issue ? knxIssueText(issue, row, knxDeviceName(k.status, issue.device), w) : null;
}

const roomTitle = (room: KnxForm['k']['rooms'][number]) => `${room.name} · ${room.floor}`;

function DeviceFields(props: RowProps & { numbered: boolean; remove: boolean }) {
  const { k, w, row, index, numbered, remove } = props;
  const busy = !!k.busy;
  const title = numbered ? `${index + 1} · ${w.kind[row.kind]}` : w.kind[row.kind];
  const room = k.rooms.find((one) => one.id === row.room);
  const more = knxMorePoints(row);
  const fields = new Set(row.points.flatMap((p) => knxPointFields(p.point)));
  const explain = [fields.has('command') && w.form.setBy, fields.has('feedback') && w.form.reportsOn]
    .filter(Boolean)
    .join(' ');
  return (
    <HomeCard>
      <HomeCardHead icon={KNX_KIND_ICONS[row.kind]} title={title} />
      <View style={{ padding: 16, paddingTop: 4, gap: 14 }}>
        <FormField
          {...PLAIN}
          label={w.form.name}
          accessibilityLabel={`${title} · ${w.form.name}`}
          value={row.name}
          maxLength={80}
          editable={!busy}
          error={issueOf(props, null, 'name')}
          onChangeText={(name) => k.editDevice(index, { name })}
        />
        <Choice
          title={title}
          label={w.form.room}
          value={room ? roomTitle(room) : w.noRoom}
          disabled={busy}
          cancel={w.cancel}
        >
          {(close) => (
            <SheetScrollView>
              <Choices
                label={w.form.room}
                value={row.room ?? ''}
                options={[
                  { value: '', label: w.noRoom },
                  ...k.rooms.map((one) => ({ value: one.id, label: roomTitle(one) })),
                ]}
                onChange={(id) => {
                  k.editDevice(index, { room: id || null });
                  close();
                }}
              />
            </SheetScrollView>
          )}
        </Choice>
        <FormMessage text={issueOf(props, null, 'room')} />
        <FormMessage text={issueOf(props, null, null)} />
        {explain ? <Hint>{explain}</Hint> : null}
        {row.points.map((point) => (
          <PointFields key={point.point} {...props} point={point} />
        ))}
        {row.keys.map((key) => (
          <KeyFields key={key.key} {...props} item={key} />
        ))}
        {more.length ? (
          <View style={{ gap: 8 }}>
            <Text size={13.5} weight={600}>
              {row.points.length ? w.form.more : w.form.measures}
            </Text>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
              {more.map((point) => (
                <Button
                  key={point}
                  variant="secondary"
                  icon={Plus}
                  label={w.point[point]}
                  disabled={busy}
                  onPress={() => k.addPoint(index, point)}
                />
              ))}
            </View>
          </View>
        ) : null}
        {row.kind === 'button' && row.keys.length < 16 ? (
          <Button
            wrap
            variant="secondary"
            icon={Plus}
            label={w.key.add}
            disabled={busy}
            onPress={() => k.addKey(index, w)}
          />
        ) : null}
        {remove ? (
          <Button
            wrap
            variant="quiet"
            icon={Trash}
            label={w.form.removeDevice}
            accessibilityLabel={`${w.form.removeDevice} · ${row.name || title}`}
            disabled={busy}
            onPress={() => k.removeDevice(index)}
          />
        ) : null}
      </View>
    </HomeCard>
  );
}

/** One part or key: its name, a way to take it away, and what it needs. */
function Part({
  name,
  remove,
  children,
}: {
  name: string;
  remove: { label: string; run: () => void } | null;
  children: ReactNode;
}) {
  const theme = useTheme();
  return (
    <View style={{ gap: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 32 }}>
        <Text size={15.5} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
          {name}
        </Text>
        {remove ? (
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={remove.label}
            feedback="wash"
            onPress={remove.run}
            style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
          >
            <Trash size={18} color={theme.colors.mut} />
          </Touchable>
        ) : null}
      </View>
      {children}
    </View>
  );
}

function PointFields(props: RowProps & { point: KnxPointRow }) {
  const { k, w, row, index, point: p } = props;
  const name = w.point[p.point];
  const hints: Partial<Record<string, string>> = w.form.partHint;
  const hint = hints[p.point];
  const fields = knxPointFields(p.point);
  return (
    <Part
      name={name}
      remove={
        knxCanRemovePoint(row.kind)
          ? {
              label: fillWords(w.form.removePart, { part: name }),
              run: () => k.removePoint(index, p.point),
            }
          : null
      }
    >
      {hint ? <Hint>{hint}</Hint> : null}
      {fields.map((field) => (
        <AddressField
          key={field}
          {...props}
          at={p.point}
          part={name}
          field={field}
          label={w.form[field]}
          placeholder={field === 'command' && fields.length > 1 ? w.form.commandNone : '1/2/3'}
          value={p[field]}
          change={(value) => k.editPoint(index, p.point, { [field]: value })}
        />
      ))}
      <Settings
        w={w}
        name={name}
        types={knxPointTypes(p.point)}
        dpt={p.dpt}
        issue={issueOf(props, p.point, 'dpt')}
        setDpt={(dpt) => k.editPoint(index, p.point, { dpt })}
        invert={
          knxCanInvert(p.point)
            ? {
                label: knxInvertWord(p.point, w),
                on: p.invert,
                set: (invert) => k.editPoint(index, p.point, { invert }),
              }
            : null
        }
      />
    </Part>
  );
}

function AddressField({
  at,
  part,
  field,
  label,
  placeholder,
  value,
  change,
  ...props
}: RowProps & {
  at: KnxFormIssue['at'];
  part: string;
  field: KnxAddressField['field'];
  label: string;
  placeholder: string;
  value: string;
  change: (value: string) => void;
}) {
  const { k, w, index, pick } = props;
  const target = { index, at, field };
  const said = `${part} · ${label}`;
  const issue = issueOf(props, at, field);
  const known = k.project?.groups.find((group) => group.address === value.trim());
  const busy = !!k.busy;
  return (
    <View style={{ gap: 8 }}>
      <FormField
        {...PLAIN}
        label={label}
        accessibilityLabel={said}
        value={value}
        placeholder={placeholder}
        editable={!busy}
        autoCapitalize="none"
        keyboardType="numbers-and-punctuation"
        mono
        error={issue}
        hint={known && !issue ? [...known.under, known.name].filter(Boolean).join(' › ') : null}
        onChangeText={change}
      />
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {k.project ? (
          <Button
            variant="secondary"
            icon={FileText}
            label={w.ets.choose}
            accessibilityLabel={`${w.ets.choose} · ${said}`}
            disabled={busy}
            onPress={() => pick(target)}
          />
        ) : null}
        {k.canMap ? (
          <Button
            variant="secondary"
            icon={Radio}
            label={w.find.open}
            accessibilityLabel={`${w.find.open} · ${said}`}
            disabled={busy}
            onPress={() => void k.find(target)}
          />
        ) : null}
      </View>
    </View>
  );
}

/** What most people never touch: folded away until it is needed. */
function Settings({
  w,
  name,
  types,
  dpt,
  issue,
  setDpt,
  invert,
}: Pick<KnxForm, 'w'> & {
  name: string;
  types: readonly string[];
  dpt: string;
  issue: string | null;
  setDpt: (dpt: string) => void;
  invert: { label: string; on: boolean; set: (on: boolean) => void } | null;
}) {
  const theme = useTheme();
  const [chosen, setOpen] = useState(!!invert?.on);
  if (types.length < 2 && !invert) return null;
  const open = chosen || !!issue;
  const Fold = open ? ChevronUp : ChevronDown;
  // A brought-in device can have a type this list doesn't: show it, so it isn't changed unseen.
  const all = types.includes(dpt) ? types : [dpt, ...types];
  return (
    <View style={{ gap: 8 }}>
      <Touchable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={`${w.form.settings} · ${name}`}
        feedback="wash"
        onPress={() => setOpen(!open)}
        style={{ minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 8 }}
      >
        <Text size={13.5} color={theme.colors.ink2} style={{ flex: 1 }}>
          {[w.form.settings, `DPT ${dpt}`, invert?.on ? invert.label : null].filter(Boolean).join(' · ')}
        </Text>
        <Fold size={16} color={theme.colors.mut} />
      </Touchable>
      {open && types.length > 1 ? (
        <Choices
          label={`${w.form.dpt} · ${name}`}
          value={dpt}
          options={all.map((type) => ({ value: type, label: `DPT ${type}` }))}
          onChange={setDpt}
        />
      ) : null}
      <FormMessage text={issue} />
      {open && invert ? <Tick label={invert.label} checked={invert.on} onChange={invert.set} /> : null}
    </View>
  );
}

function KeyFields(props: RowProps & { item: KnxKeyRow }) {
  const { k, w, row, index, item } = props;
  const busy = !!k.busy;
  const number = String(item.key);
  const title = fillWords(w.key.title, { number });
  const edit = (patch: Partial<Omit<KnxKeyRow, 'key'>>) => k.editKey(index, item.key, patch);
  const plainPush = item.sends === 'press' && !item.release;
  return (
    <Part
      name={title}
      remove={
        row.keys.length > 1
          ? { label: fillWords(w.key.remove, { number }), run: () => k.removeKey(index, item.key) }
          : null
      }
    >
      <FormField
        {...PLAIN}
        label={w.key.name}
        accessibilityLabel={`${title} · ${w.key.name}`}
        value={item.name}
        maxLength={80}
        editable={!busy}
        error={issueOf(props, item.key, 'name')}
        onChangeText={(name) => edit({ name })}
      />
      <Choice
        title={title}
        label={w.key.sends}
        value={w.key.send[item.sends]}
        disabled={busy}
        cancel={w.cancel}
      >
        {(close) => (
          <Choices
            label={w.key.sends}
            value={item.sends}
            options={KNX_SENDS.map((sends) => ({ value: sends, label: w.key.send[sends] }))}
            onChange={(sends) => {
              edit({ sends });
              close();
            }}
          />
        )}
      </Choice>
      <AddressField
        {...props}
        at={item.key}
        part={title}
        field="address"
        label={w.form.address}
        placeholder="1/2/3"
        value={item.address}
        change={(address) => edit({ address })}
      />
      {item.sends === 'press' ? (
        <>
          <Tick
            label={w.key.release}
            checked={item.release}
            disabled={busy}
            onChange={(release) => edit({ release })}
          />
          <Hint>{w.key.releaseHint}</Hint>
        </>
      ) : null}
      {item.sends === 'scene' ? (
        <View style={{ gap: 8 }}>
          <Text size={13.5} weight={600}>
            {w.key.scenes}
          </Text>
          <Hint>{w.key.sceneHint}</Hint>
          {item.scenes.map((scene, i) => {
            const set = (patch: Partial<typeof scene>) =>
              edit({ scenes: item.scenes.map((one, j) => (i === j ? { ...one, ...patch } : one)) });
            return (
              <View
                // biome-ignore lint/suspicious/noArrayIndexKey: a half-typed number is no key; its place is.
                key={i}
                style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}
              >
                <View style={{ width: 84 }}>
                  <FormField
                    {...PLAIN}
                    label={w.key.sceneNumber}
                    value={scene.number}
                    maxLength={2}
                    keyboardType="number-pad"
                    editable={!busy}
                    onChangeText={(value) => set({ number: value })}
                  />
                </View>
                <View style={{ flex: 1 }}>
                  <FormField
                    {...PLAIN}
                    label={w.key.sceneName}
                    value={scene.name}
                    maxLength={80}
                    editable={!busy}
                    onChangeText={(name) => set({ name })}
                  />
                </View>
                <Touchable
                  accessibilityRole="button"
                  accessibilityLabel={fillWords(w.key.removeScene, { number: scene.number })}
                  feedback="wash"
                  disabled={busy}
                  onPress={() => edit({ scenes: item.scenes.filter((_, j) => i !== j) })}
                  style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
                >
                  <Trash size={18} />
                </Touchable>
              </View>
            );
          })}
          <FormMessage text={issueOf(props, item.key, 'scenes')} />
          <Button
            wrap
            variant="secondary"
            icon={Plus}
            label={w.key.addScene}
            disabled={busy}
            onPress={() => edit({ scenes: [...item.scenes, { number: '', name: '' }] })}
          />
        </View>
      ) : null}
      {plainPush ? null : (
        <Settings
          w={w}
          name={title}
          types={knxKeyTypes(item.sends)}
          dpt={item.dpt || (item.sends === 'dim' ? '3.007' : '1.001')}
          issue={null}
          setDpt={(dpt) => edit({ dpt })}
          invert={
            item.sends === 'scene'
              ? null
              : { label: w.form.invert, on: item.invert, set: (invert) => edit({ invert }) }
          }
        />
      )}
    </Part>
  );
}
