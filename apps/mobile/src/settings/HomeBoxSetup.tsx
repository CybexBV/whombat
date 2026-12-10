/**
 * Settings → Whombat Home's parts for setting the Home box up from the phone (docs/decisions/home.md, Home API 1.1),
 * owners only: What it reads with each source's address, pace and state, and the sheet that changes them; the backups
 * Whombat keeps (each one can be deleted), the recovery code's state and Restore from a backup with that code; and,
 * once unpaired, the card with the backups that stay. A Home box before 1.1 answers `unknown_call`: the page then shows
 * what it showed before. The words, the views and the rules are the shared `@whombat/client/home-box`'s.
 */
import {
  type HomeBackupRowView,
  type HomeBoxApi,
  type HomeBoxSettings,
  type HomeBoxSettingsRowsView,
  type HomeModbusMaker,
  type HomeShellyDraft,
  type HomeSourceRowView,
  type HomeSourcesDraft,
  homeBackupsView,
  homeBoxErrorCode,
  homeBoxErrorText,
  homeRecoveryInput,
  homeRecoveryReady,
  homeRecoveryView,
  homeSetupWords,
  homeShellyDraft,
  homeSourceFloor,
  homeSourcesCheck,
  homeSourcesDraft,
  homeSourcesView,
} from '@whombat/client/home-box';
import {
  useHomeBackupDelete,
  useHomeBackupRestore,
  useHomeBackups,
  useHomeBoxStatus,
  useHomeRecoveryWritten,
  useHomeSources,
  useHomeSourcesSave,
} from '@whombat/client/home-box/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { Switch, View } from 'react-native';
import { useIsOwner } from '../data/role';
import { toasts } from '../data/toast';
import { Card, ErrorLine, IconTile } from '../managed/ui';
import { HomeBrandMark } from '../screens/homeBox/HomeBrandMark';
import { HomeDot, HomeSmallButton, useHomeOptions } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { FormField } from '../ui/formField';
import { Archive } from '../ui/icons';
import { Button } from '../ui/primitives';
import { RadioCards } from '../ui/radioCards';
import { Sheet, SheetScrollView } from '../ui/sheet';
import { switchColors } from '../ui/switchColors';
import { Touchable } from '../ui/Touchable';

/** A row of the Home box's card: its label (with a button at its right) over its words. */
export function Part({ title, right, children }: { title: string; right?: ReactNode; children: ReactNode }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 16,
        paddingVertical: 13,
        gap: 4,
        borderTopWidth: 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {right ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginVertical: -6 }}>
          <Text size={14} weight={600} style={{ flex: 1 }} accessibilityRole="header">
            {title}
          </Text>
          {right}
        </View>
      ) : (
        <Text size={14} weight={600} accessibilityRole="header">
          {title}
        </Text>
      )}
      {children}
    </View>
  );
}

/** A quiet link in a part (Devices, Bring in from Home Assistant): the brand colour, 44 tall. */
export function PartLink({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="link"
      accessibilityLabel={label}
      feedback="wash"
      ringRadius={8}
      onPress={onPress}
      style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 2 }}
    >
      <Text size={14} weight={600} color={theme.colors.brand}>
        {label}
      </Text>
    </Touchable>
  );
}

const unknownCall = (error: unknown) => homeBoxErrorCode(error) === 'unknown_call';

/* What it reads ------------------------------------------------------------------------------------------------ */

/**
 * What it reads: for an owner, each source with its address in mono, its pace and its state (a dot), the Shellys one
 * line each and the port sleeping Shellys push to, with Change; for everyone else, and from a Home box before 1.1,
 * the one line it always had (`fallback`).
 */
export function HomeSourcesPart({
  api,
  title,
  fallback,
  after,
}: {
  api: HomeBoxApi | null;
  title: string;
  fallback: ReactNode;
  /** The links under it (Devices, Bring in). */
  after: ReactNode;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const owner = useIsOwner();
  const w = homeSetupWords(o.locale).sources;
  const sources = useHomeSources(api, owner);
  const [editing, setEditing] = useState(false);
  const data = owner && sources.data ? sources.data : null;
  const view = data ? homeSourcesView(data, o) : null;
  return (
    <Part
      title={title}
      right={
        view ? (
          <HomeSmallButton
            label={w.change}
            accessibilityLabel={`${w.change}: ${w.title}`}
            onPress={() => setEditing(true)}
          />
        ) : null
      }
    >
      {view ? (
        <>
          <View style={{ marginTop: 4 }}>
            {view.rows.map((row) => (
              <SourceRow key={row.maker} row={row} />
            ))}
          </View>
          <Text size={13} lh={1.45} color={theme.colors.mut} style={{ marginTop: 4 }}>
            {view.pushPort}
          </Text>
        </>
      ) : (
        fallback
      )}
      {after}
      {data && api ? (
        <HomeSourcesSheet
          api={api}
          visible={editing}
          settings={data.settings}
          onClose={() => setEditing(false)}
        />
      ) : null}
      {sources.isError && !unknownCall(sources.error) && owner ? (
        <Text size={13} color={theme.colors.mut}>
          {homeBoxErrorText(sources.error, { locale: o.locale })}
        </Text>
      ) : null}
    </Part>
  );
}

/** A source: its dot and name with its pace at the right, the address in mono, its state, the Shellys under it. */
function SourceRow({ row }: { row: HomeSourceRowView }) {
  const theme = useTheme();
  const spoken = [row.name, row.stateText, row.address, row.pace, row.devices, ...row.shellys]
    .filter(Boolean)
    .join(', ');
  return (
    <View
      accessible
      accessibilityLabel={spoken}
      style={{ flexDirection: 'row', gap: 10, paddingVertical: 7 }}
    >
      <View style={{ paddingTop: 6 }}>
        <HomeDot tone={row.tone === 'mute' ? 'off' : row.tone} size={7} />
      </View>
      <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <HomeBrandMark brand={row.brand} maker={row.maker} size={15} />
          <Text
            size={14}
            weight={600}
            style={{ flex: 1 }}
            color={row.on ? theme.colors.ink : theme.colors.mut}
          >
            {row.name}
          </Text>
          {row.pace && row.on ? (
            <Text size={12.5} mono color={theme.colors.mut}>
              {row.pace}
            </Text>
          ) : null}
        </View>
        {row.address && row.on ? (
          <Text size={12.5} mono color={theme.colors.ink2}>
            {row.address}
          </Text>
        ) : null}
        <Text size={13} lh={1.4} color={row.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}>
          {[row.stateText, row.on ? row.devices : null].filter(Boolean).join(' · ')}
        </Text>
        {row.on
          ? row.shellys.map((line) => (
              <Text key={line} size={12.5} lh={1.4} color={theme.colors.ink2}>
                {line}
              </Text>
            ))
          : null}
      </View>
    </View>
  );
}

/**
 * What the Home box reads, changed: each source on or off, its address and how often, the Shellys added and removed.
 * Problems show under their field once Save was tried, and Save sends only what the Home box takes.
 */
function HomeSourcesSheet({
  api,
  visible,
  settings,
  onClose,
}: {
  api: HomeBoxApi;
  visible: boolean;
  settings: Parameters<typeof homeSourcesDraft>[0];
  onClose: () => void;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const w = homeSetupWords(o.locale).sources;
  const save = useHomeSourcesSave(api);
  // Once the Home box switches (1.2), what it may send comes from Bring in, not from here: the lead says so.
  const status = useHomeBoxStatus(api);
  const switching = status.data?.paired === true && status.data.mode === 'switching';
  const [draft, setDraft] = useState<HomeSourcesDraft>(() => homeSourcesDraft(settings));
  const [tried, setTried] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const nextKey = useRef(0);
  const reset = save.reset;

  // Each opening starts from what the Home box reads now; a fresh read while the sheet is open leaves the typing alone.
  const latest = useRef(settings);
  latest.current = settings;
  useEffect(() => {
    if (!visible) return;
    setDraft(homeSourcesDraft(latest.current));
    setTried(false);
    setProblem(null);
    reset();
  }, [visible, reset]);

  const check = homeSourcesCheck(draft, o);
  const shown = tried ? check.problems : {};
  const set = (next: (d: HomeSourcesDraft) => HomeSourcesDraft) => setDraft((d) => next(d));
  const setShelly = (key: string, change: Partial<HomeShellyDraft>) =>
    set((d) => ({
      ...d,
      shelly: {
        ...d.shelly,
        devices: d.shelly.devices.map((x) => (x.key === key ? { ...x, ...change } : x)),
      },
    }));

  const submit = () => {
    setTried(true);
    setProblem(null);
    if (!check.settings || save.isPending) return;
    save.mutate(check.settings, {
      onSuccess: () => {
        toasts.show(w.saved);
        onClose();
      },
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: o.locale })),
    });
  };

  const modbus = (maker: HomeModbusMaker) => (
    <SourceBlock
      key={maker}
      name={w.makers[maker]}
      on={draft[maker].on}
      onToggle={(on) => set((d) => ({ ...d, [maker]: { ...d[maker], on } }))}
      hidden={[shown[`${maker}.address`], shown[`${maker}.every`]]}
    >
      <FormField
        label={w.address}
        value={draft[maker].address}
        onChangeText={(address) => set((d) => ({ ...d, [maker]: { ...d[maker], address } }))}
        placeholder={w.addressPlaceholder}
        error={shown[`${maker}.address`]}
        mono
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="numbers-and-punctuation"
        accessibilityLabel={`${w.makers[maker]}: ${w.address}`}
      />
      <FormField
        label={w.everySeconds}
        value={draft[maker].every}
        onChangeText={(every) => set((d) => ({ ...d, [maker]: { ...d[maker], every } }))}
        error={shown[`${maker}.every`]}
        hint={homeSourceFloor(maker, o)}
        mono
        keyboardType="number-pad"
        accessibilityLabel={`${w.makers[maker]}: ${w.everySeconds}`}
      />
    </SourceBlock>
  );

  return (
    <Sheet visible={visible} onClose={onClose} label={w.title} maxHeight="92%">
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}
      >
        <View style={{ gap: 6 }}>
          <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
            {w.title}
          </Text>
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {switching ? w.leadSwitching : w.lead}
          </Text>
        </View>
        <SourceBlock
          name={w.makers.knx}
          on={draft.knx.on}
          onToggle={(on) => set((d) => ({ ...d, knx: { ...d.knx, on } }))}
          hidden={[shown['knx.interface']]}
        >
          <FormField
            label={w.interface}
            value={draft.knx.interface}
            onChangeText={(value) => set((d) => ({ ...d, knx: { ...d.knx, interface: value } }))}
            placeholder={w.addressPlaceholder}
            error={shown['knx.interface']}
            mono
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="numbers-and-punctuation"
          />
        </SourceBlock>
        {(['victron', 'charger', 'menerga'] as const).map(modbus)}
        <SourceBlock
          name={w.makers.shelly}
          on={draft.shelly.on}
          onToggle={(on) => set((d) => ({ ...d, shelly: { ...d.shelly, on } }))}
          hidden={[shown.shelly, ...draft.shelly.devices.map((_, i) => shown[`shelly.${i}.address`])]}
        >
          {draft.shelly.devices.map((shelly, i) => (
            <ShellyBlock
              key={shelly.key}
              shelly={shelly}
              problem={shown[`shelly.${i}.address`]}
              onChange={(change) => setShelly(shelly.key, change)}
              onRemove={() =>
                set((d) => ({
                  ...d,
                  shelly: { ...d.shelly, devices: d.shelly.devices.filter((x) => x.key !== shelly.key) },
                }))
              }
            />
          ))}
          <ErrorLine text={shown.shelly} />
          <HomeSmallButton
            label={w.addShelly}
            onPress={() => {
              nextKey.current += 1;
              const key = `new-${nextKey.current}`;
              set((d) => ({
                ...d,
                shelly: { ...d.shelly, devices: [...d.shelly.devices, homeShellyDraft(key)] },
              }));
            }}
          />
        </SourceBlock>
        <ErrorLine text={problem ?? (tried ? shown.form : null)} />
        <View style={{ gap: 6, marginTop: 4 }}>
          <Button
            label={save.isPending ? w.saving : w.save}
            size="lg"
            busy={save.isPending}
            onPress={submit}
          />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

/** A source in the sheet: its name with its switch, its fields while it is on (a problem in a hidden field still shows). */
function SourceBlock({
  name,
  on,
  onToggle,
  hidden,
  children,
}: {
  name: string;
  on: boolean;
  onToggle: (on: boolean) => void;
  hidden: readonly (string | undefined)[];
  children: ReactNode;
}) {
  const theme = useTheme();
  const problems = on ? [] : [...new Set(hidden.filter((x): x is string => !!x))];
  return (
    <View
      style={{
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.sf,
        paddingHorizontal: 14,
        paddingBottom: on ? 14 : 4,
        paddingTop: 4,
        gap: 12,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48 }}>
        <Text size={15} weight={600} style={{ flex: 1 }}>
          {name}
        </Text>
        <Switch
          value={on}
          onValueChange={onToggle}
          accessibilityLabel={name}
          accessibilityRole="switch"
          {...switchColors(theme, on)}
          style={{ minHeight: 44 }}
        />
      </View>
      {on ? children : problems.map((p) => <ErrorLine key={p} text={p} />)}
    </View>
  );
}

/** One Shelly: its address, its name, its generation, whether it sleeps on a battery, and Remove. */
function ShellyBlock({
  shelly,
  problem,
  onChange,
  onRemove,
}: {
  shelly: HomeShellyDraft;
  problem: string | undefined;
  onChange: (change: Partial<HomeShellyDraft>) => void;
  onRemove: () => void;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const w = homeSetupWords(o.locale).sources;
  const named = shelly.name.trim() || shelly.address.trim();
  const generations = [1, 2, 3, 4] as const;
  return (
    <View style={{ gap: 10, paddingTop: 12, borderTopWidth: 1, borderTopColor: theme.colors.line }}>
      <FormField
        label={w.address}
        value={shelly.address}
        onChangeText={(address) => onChange({ address })}
        placeholder={w.addressPlaceholder}
        error={problem}
        mono
        autoCapitalize="none"
        autoCorrect={false}
        keyboardType="numbers-and-punctuation"
      />
      <FormField
        label={w.shellyName}
        value={shelly.name}
        onChangeText={(name) => onChange({ name })}
        maxLength={80}
      />
      <View style={{ gap: 6 }}>
        <Text size={13} weight={500} color={theme.colors.ink2}>
          {w.shellyGeneration}
        </Text>
        <View
          accessibilityRole="radiogroup"
          accessibilityLabel={w.shellyGeneration}
          style={{ flexDirection: 'row', gap: 6 }}
        >
          {generations.map((g) => {
            const chosen = shelly.generation === g;
            const label = w.shellyGenerationValue.replace('{generation}', String(g));
            return (
              <Touchable
                key={g}
                accessibilityRole="radio"
                accessibilityState={{ checked: chosen }}
                accessibilityLabel={label}
                feedback={chosen ? 'none' : 'wash'}
                ringRadius={10}
                onPress={() => onChange({ generation: g })}
                style={{
                  flex: 1,
                  minHeight: 44,
                  borderRadius: 10,
                  borderWidth: chosen ? 2 : 1,
                  borderColor: chosen ? theme.colors.ink : theme.colors.line2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Text size={14} weight={chosen ? 600 : 500}>
                  {label}
                </Text>
              </Touchable>
            );
          })}
        </View>
      </View>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
        <Text size={14.5} style={{ flex: 1 }}>
          {w.shellySleeps}
        </Text>
        <Switch
          value={shelly.sleeps}
          onValueChange={(sleeps) => onChange({ sleeps })}
          accessibilityLabel={w.shellySleeps}
          accessibilityRole="switch"
          {...switchColors(theme, shelly.sleeps)}
          style={{ minHeight: 44 }}
        />
      </View>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={named ? `${w.removeShelly}: ${named}` : w.removeShelly}
        feedback="wash"
        ringRadius={10}
        onPress={onRemove}
        style={{ alignSelf: 'flex-start', minHeight: 44, justifyContent: 'center', paddingHorizontal: 2 }}
      >
        <Text size={14} weight={600} color={theme.colors.bad}>
          {w.removeShelly}
        </Text>
      </Touchable>
    </View>
  );
}

/* Backups and the recovery code -------------------------------------------------------------------------------- */

/**
 * Backups, paired: how they are made and the last one; for an owner, the recovery code's state (with I wrote it down
 * while the Home box shows it), the backups Whombat keeps, each with Delete, and Restore from a backup.
 */
export function HomeBackupsPart({
  api,
  title,
  settings,
  rows,
}: {
  api: HomeBoxApi | null;
  title: string;
  settings: HomeBoxSettings;
  rows: HomeBoxSettingsRowsView;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const owner = useIsOwner();
  const words = homeSetupWords(o.locale);
  const w = words.backups;
  const backups = useHomeBackups(api, owner);
  const written = useHomeRecoveryWritten(api);
  const recovery = owner ? homeRecoveryView(settings, o) : null;
  const view = owner && backups.data ? homeBackupsView(backups.data, o) : null;
  const [deleting, setDeleting] = useState<HomeBackupRowView | null>(null);
  const [restoring, setRestoring] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  return (
    <Part title={title}>
      <Text size={14} lh={1.5} color={theme.colors.ink2}>
        {rows.backups}
      </Text>
      <Text size={13} lh={1.4} color={theme.colors.mut}>
        {rows.backupLast}
      </Text>
      {recovery ? (
        <View style={{ gap: 6, marginTop: 10 }} accessibilityLiveRegion="polite">
          <Text size={13.5} weight={600}>
            {words.recovery.title}
          </Text>
          <Text size={13.5} lh={1.5} color={recovery.action ? theme.colors.warnText : theme.colors.ink2}>
            {recovery.text}
          </Text>
          {recovery.action ? (
            <View style={{ alignSelf: 'flex-start' }}>
              <HomeSmallButton
                label={written.isPending ? words.recovery.saving : recovery.action}
                disabled={written.isPending}
                onPress={() =>
                  written.mutate(undefined, {
                    onSuccess: () => toasts.show(words.recovery.done),
                    onError: (error) => setProblem(homeBoxErrorText(error, { locale: o.locale })),
                  })
                }
              />
            </View>
          ) : null}
        </View>
      ) : null}
      {view ? (
        <View style={{ gap: 6, marginTop: 10 }}>
          <Text size={13.5} weight={600}>
            {w.title}
          </Text>
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {[view.summary, view.stay].filter(Boolean).join(' ')}
          </Text>
          <BackupRows rows={view.rows} onDelete={setDeleting} />
          {view.rows.length > 0 ? (
            <View style={{ alignSelf: 'flex-start', marginTop: 4 }}>
              <HomeSmallButton label={w.restore} onPress={() => setRestoring(true)} />
            </View>
          ) : null}
        </View>
      ) : null}
      <ErrorLine text={problem} />
      {api && view ? (
        <>
          <BackupDeleteSheet api={api} backup={deleting} onClose={() => setDeleting(null)} />
          <BackupRestoreSheet
            api={api}
            visible={restoring}
            rows={view.rows}
            onClose={() => setRestoring(false)}
          />
        </>
      ) : null}
    </Part>
  );
}

/**
 * Not paired: the backups Whombat still keeps of a Home box, for an owner, each with Delete. Nothing shows when there
 * are none, or on a Whombat before Home API 1.1.
 */
export function HomeUnpairedBackups({ api }: { api: HomeBoxApi | null }) {
  const o = useHomeOptions();
  const theme = useTheme();
  const owner = useIsOwner();
  const w = homeSetupWords(o.locale).backups;
  const backups = useHomeBackups(api, owner);
  const [deleting, setDeleting] = useState<HomeBackupRowView | null>(null);
  const view = owner && backups.data ? homeBackupsView(backups.data, o) : null;
  if (!view || view.rows.length === 0 || !api) return null;
  return (
    <Card>
      <View style={{ padding: 16, gap: 10 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
          <IconTile icon={Archive} />
          <View style={{ flex: 1, gap: 2 }}>
            <Text size={15} weight={600} lh={1.35} accessibilityRole="header">
              {w.unpairedTitle}
            </Text>
            <Text size={13} lh={1.4} color={theme.colors.mut}>
              {view.summary}
            </Text>
          </View>
        </View>
        <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
          {w.unpairedLine}
        </Text>
        <BackupRows rows={view.rows} onDelete={setDeleting} />
      </View>
      <BackupDeleteSheet api={api} backup={deleting} onClose={() => setDeleting(null)} />
    </Card>
  );
}

/** The kept backups, newest first: when and how big (the newest marked), each with Delete. */
function BackupRows({
  rows,
  onDelete,
}: {
  rows: readonly HomeBackupRowView[];
  onDelete: (row: HomeBackupRowView) => void;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const w = homeSetupWords(o.locale).backups;
  return (
    <View
      style={{
        borderRadius: 12,
        borderWidth: 1,
        borderColor: theme.colors.line,
        overflow: 'hidden',
      }}
    >
      {rows.map((row, i) => (
        <View
          key={row.name}
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            minHeight: 52,
            paddingLeft: 12,
            paddingRight: 4,
            paddingVertical: 6,
            borderTopWidth: i === 0 ? 0 : 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <View
            accessible
            accessibilityLabel={[row.when, row.size, row.newest ? w.newest : null].filter(Boolean).join(', ')}
            style={{ flex: 1, minWidth: 0, gap: 1 }}
          >
            <Text size={13.5} weight={500}>
              {row.when}
            </Text>
            <Text size={12.5} color={theme.colors.mut}>
              <Text size={12} mono color={theme.colors.mut}>
                {row.size}
              </Text>
              {row.newest ? ` · ${w.newest}` : ''}
            </Text>
          </View>
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={w.deleteLabel.replace('{when}', row.when)}
            feedback="wash"
            ringRadius={10}
            onPress={() => onDelete(row)}
            style={{ minHeight: 44, minWidth: 44, paddingHorizontal: 10, justifyContent: 'center' }}
          >
            <Text size={13.5} weight={600} color={theme.colors.bad}>
              {w.delete}
            </Text>
          </Touchable>
        </View>
      ))}
    </View>
  );
}

/** Delete this backup?: it goes for good. */
function BackupDeleteSheet({
  api,
  backup,
  onClose,
}: {
  api: HomeBoxApi;
  backup: HomeBackupRowView | null;
  onClose: () => void;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const w = homeSetupWords(o.locale).backups;
  const remove = useHomeBackupDelete(api);
  const [problem, setProblem] = useState<string | null>(null);
  // The sheet keeps the last backup's words while it slides away.
  const [shown, setShown] = useState<HomeBackupRowView | null>(backup);
  const reset = remove.reset;
  useEffect(() => {
    if (!backup) return;
    setShown(backup);
    setProblem(null);
    reset();
  }, [backup, reset]);
  const go = () => {
    if (!backup) return;
    remove.mutate(backup.name, {
      onSuccess: () => {
        toasts.show(w.deleted);
        onClose();
      },
      onError: (error) => setProblem(homeBoxErrorText(error, { locale: o.locale })),
    });
  };
  return (
    <Sheet visible={backup !== null} onClose={onClose} label={w.deleteTitle}>
      <SheetScrollView contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 12 }}>
        <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
          {w.deleteTitle}
        </Text>
        <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
          {w.deleteText.replace('{when}', shown?.when ?? '')}
        </Text>
        <ErrorLine text={problem} />
        <View style={{ gap: 6, marginTop: 4 }}>
          <Button
            label={remove.isPending ? w.deleting : w.delete}
            size="lg"
            busy={remove.isPending}
            onPress={go}
          />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}

/**
 * Restore from a backup: which one, then the recovery code as it was written down (groups of four in mono, any case,
 * spaces or dashes); Restore waits for all seven groups. A wrong code says so in plain words and changes nothing.
 */
function BackupRestoreSheet({
  api,
  visible,
  rows,
  onClose,
}: {
  api: HomeBoxApi;
  visible: boolean;
  rows: readonly HomeBackupRowView[];
  onClose: () => void;
}) {
  const o = useHomeOptions();
  const theme = useTheme();
  const w = homeSetupWords(o.locale).backups;
  const restore = useHomeBackupRestore(api);
  const [picked, setPicked] = useState<string>('');
  const [code, setCode] = useState('');
  const [problem, setProblem] = useState<{ code: boolean; text: string } | null>(null);
  const reset = restore.reset;
  const newest = rows[0]?.name ?? '';
  useEffect(() => {
    if (!visible) return;
    setPicked(newest);
    setCode('');
    setProblem(null);
    reset();
  }, [visible, newest, reset]);
  const ready = homeRecoveryReady(code);
  const row = rows.find((r) => r.name === picked) ?? null;
  const go = () => {
    if (!ready || !row || restore.isPending) return;
    setProblem(null);
    restore.mutate(
      { name: row.name, recoveryCode: ready },
      {
        onSuccess: () => {
          toasts.show(w.restored.replace('{when}', row.when));
          onClose();
        },
        onError: (error) =>
          setProblem({
            code: homeBoxErrorCode(error) === 'wrong_recovery_code',
            text: homeBoxErrorText(error, { locale: o.locale }),
          }),
      },
    );
  };
  return (
    <Sheet visible={visible} onClose={onClose} label={w.restoreTitle} maxHeight="92%">
      <SheetScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: 20, paddingBottom: 8, gap: 14 }}
      >
        <View style={{ gap: 6 }}>
          <Text size={19} weight={700} tracking={-0.01} accessibilityRole="header">
            {w.restoreTitle}
          </Text>
          <Text size={14.5} lh={1.5} color={theme.colors.ink2}>
            {w.restoreLead}
          </Text>
        </View>
        <View style={{ gap: 6 }}>
          <Text size={13} weight={500} color={theme.colors.ink2}>
            {w.restorePick}
          </Text>
          <RadioCards
            label={w.restorePick}
            value={picked}
            onChange={setPicked}
            options={rows.map((r) => ({
              value: r.name,
              title: r.when,
              line: r.size,
              tag: r.newest ? w.newest : null,
            }))}
          />
        </View>
        <FormField
          label={w.recoveryCode}
          value={code}
          onChangeText={(typed) => {
            setCode(homeRecoveryInput(typed));
            if (problem?.code) setProblem(null);
          }}
          placeholder={w.recoveryPlaceholder}
          hint={w.recoveryHint}
          error={problem?.code ? problem.text : null}
          mono
          autoCapitalize="characters"
          autoCorrect={false}
          autoComplete="off"
          spellCheck={false}
          importantForAutofill="no"
          returnKeyType="done"
          onSubmitEditing={go}
        />
        <ErrorLine text={problem && !problem.code ? problem.text : null} />
        <View style={{ gap: 6, marginTop: 4 }}>
          <Button
            label={restore.isPending ? w.restoring : w.restoreSubmit}
            size="lg"
            busy={restore.isPending}
            disabled={!ready || !row}
            onPress={go}
          />
          <Button label={w.cancel} variant="quiet" onPress={onClose} />
        </View>
      </SheetScrollView>
    </Sheet>
  );
}
