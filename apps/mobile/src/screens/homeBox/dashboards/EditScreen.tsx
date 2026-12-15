/**
 * Edit mode in the phone app: the dark bar “Editing Family” with Cancel and Done, the pages as chips, the chosen page's
 * sections as blocks with their kind, ↑ ↓ and remove, the title as a field, and their items as chips with × and + Add.
 * A grip opens Move earlier and Move later. Add a section opens “What kind?” as a page of its own, then the kind's
 * picker. Done saves the whole dashboard once with the revision it was opened at; when someone else saved meanwhile
 * the app says so and opens their version.
 */
import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import { useQuery } from '@tanstack/react-query';
import type { DeviceRow, HomeViewOptions } from '@whombat/client/home-box';
import { homeBoxQueryKey, useHomeOverview } from '@whombat/client/home-box/react';
import {
  DASH_KINDS,
  type DashboardLightsPlace,
  type DashboardSectionKind,
  type DashboardView,
  type DashDraft,
  type DashEdit,
  type DashPickValue,
  dashCanAddItems,
  dashDraftOf,
  dashDraftSave,
  dashEdit,
  dashFigure,
  dashItems,
  dashKindMax,
  dashPickFound,
  dashPickGroups,
  dashPickKind,
  dashPickValues,
  dashSectionOf,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardPagesSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  homeDashboardConflict,
  useDashTitleField,
  useHomeDashboardEditing,
  useHomeDashboardPageNames,
  useHomeDashboardSave,
  useHomeScenes,
} from '@whombat/client/home-box-app/react';
import ChartLine from 'lucide-react-native/icons/chart-line';
import EvCharger from 'lucide-react-native/icons/ev-charger';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import List from 'lucide-react-native/icons/list';
import StickyNote from 'lucide-react-native/icons/sticky-note';
import Trash from 'lucide-react-native/icons/trash';
import { useEffect, useMemo, useReducer, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../../../data/toast';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import type { RootStackParamList } from '../../../navigation/routes';
import { Text } from '../../../theme/Text';
import { TextInput } from '../../../theme/TextInput';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import { Screen } from '../../../ui/headers';
import {
  Blinds,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  House,
  Lightbulb,
  Lock,
  type LucideIcon,
  Pencil,
  Plus,
  Power,
  Search,
  Sparkles,
  Sun,
  Thermometer,
  Users,
  X,
  Zap,
} from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { useHomeOptions } from '../parts';
import { DASH_ICONS, DASH_SIDE, DashLabel, DashMenu, DashQuiet, DashSwitch } from './parts';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

const KIND_ICONS: Record<DashboardSectionKind, LucideIcon> = {
  greeting: Sun,
  chips: List,
  people: Users,
  rooms: House,
  pages: ChevronRight,
  readings: ChartLine,
  lights: Lightbulb,
  all_lights: Power,
  scenes: Sparkles,
  blinds: Blinds,
  climate: Thermometer,
  switches: Lock,
  energy: Zap,
  charger: EvCharger,
  note: StickyNote,
};

type Made = NonNullable<ReturnType<typeof dashSectionOf>>;

export function DashboardEditPage({
  here,
  id,
  pageKey,
  navigation,
}: {
  here: HomeBoxHere;
  id: string;
  pageKey: string | null;
  navigation: Nav;
}) {
  const o = useHomeOptions();
  const w = homeDashboardWords(o.locale);
  const paged = here.state.phase === 'open' && homeDashboardPagesSpoken(here.state.api);
  // A live change reads the dashboard again but keeps the editor and its unsaved edits; a conflict on Done opens the
  // newer version.
  const { read, view, key, reopen } = useHomeDashboardEditing(here.app, id, paged ? { page: pageKey } : null);
  // Kept above the editor, which opens again on the newer revision after a conflict.
  const [problem, setProblem] = useState<string | null>(null);
  if (!view)
    return (
      <Screen>
        <View style={{ padding: DASH_SIDE }}>
          <DashQuiet text={read.isError ? w.page.failed : w.page.loading} />
        </View>
      </Screen>
    );
  return (
    <Editor
      key={key}
      here={here}
      view={view}
      pageKey={pageKey}
      o={o}
      w={w}
      navigation={navigation}
      problem={problem}
      setProblem={setProblem}
      reopen={reopen}
    />
  );
}

function Editor({
  here,
  view,
  pageKey,
  o,
  w,
  navigation,
  problem,
  setProblem,
  reopen,
}: {
  here: HomeBoxHere;
  view: DashboardView;
  pageKey: string | null;
  o: HomeViewOptions;
  w: HomeDashboardWords;
  navigation: Nav;
  problem: string | null;
  setProblem: (text: string | null) => void;
  /** After a conflict: open the newer revision the refusal names. */
  reopen: (revision: number) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const e = w.edit;
  const start = Math.max(
    0,
    view.dashboard.pages.findIndex((p) => p.key === pageKey),
  );
  const [draft, edit] = useReducer(dashEdit, undefined, () =>
    dashDraftOf(view, start, here.state.phase === 'open' ? here.state.api : null),
  );
  const [adding, setAdding] = useState<DashboardSectionKind | 'kinds' | null>(null);
  const [into, setInto] = useState<number | null>(null);
  const save = useHomeDashboardSave(here.app);
  const page = draft.pages[draft.page];
  // The names on the page being edited, from its own answer (Home API 2.15), for its item chips.
  const names = useHomeDashboardPageNames(here.app, view, page?.key);
  useEffect(() => {
    if (names) edit({ type: 'names', names });
  }, [names]);

  const done = () => {
    setProblem(null);
    save.mutate(dashDraftSave(draft), {
      onSuccess: () => navigation.goBack(),
      onError: (err) => {
        const code = homeAppError(err)?.code;
        const newer = homeDashboardConflict(err);
        if (newer !== null) reopen(newer);
        const text =
          code === 'conflict'
            ? e.conflict
            : code === 'too_big'
              ? e.tooBig
              : code === 'not_found'
                ? e.notFound
                : e.failed;
        setProblem(text);
        showToast(text);
      },
    });
  };

  if (adding)
    return (
      <Screen>
        <AddPage
          here={here}
          draft={draft}
          adding={adding}
          w={w}
          o={o}
          onKind={(k) => {
            if (dashPickKind(k) === null) {
              const made = dashSectionOf(k, {});
              if (made) edit({ type: 'sectionAdd', section: made.section, names: made.names });
              setAdding(null);
            } else setAdding(k);
          }}
          onBack={() => {
            setInto(null);
            setAdding('kinds');
          }}
          onClose={() => setAdding(null)}
          onAdd={(made) => {
            if (into !== null)
              edit({ type: 'itemsAdd', section: into, from: made.section, names: made.names });
            else edit({ type: 'sectionAdd', section: made.section, names: made.names });
            setAdding(null);
          }}
        />
      </Screen>
    );

  return (
    <Screen>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 32 + insets.bottom, gap: 10 }}
      >
        <View style={{ padding: 14, gap: 12, borderRadius: 16, backgroundColor: theme.colors.btn }}>
          <View style={{ flexDirection: 'row', gap: 12, alignItems: 'flex-start' }}>
            <Pencil size={18} color={theme.colors.btnfg} />
            <View style={{ flex: 1 }}>
              <Text size={15} weight={600} color={theme.colors.btnfg}>
                {fill(e.editing, { name: draft.name })}
              </Text>
              <Text size={13} color={theme.colors.btnfg} style={{ opacity: 0.7 }}>
                {draft.shared ? e.shared : e.personal}
              </Text>
            </View>
          </View>
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <EditBarButton label={e.cancel} onPress={() => navigation.goBack()} />
            <EditBarButton
              label={save.isPending ? e.saving : e.done}
              primary
              disabled={save.isPending}
              onPress={done}
            />
          </View>
        </View>
        {problem ? (
          <Text size={14} lh={1.45} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {problem}
          </Text>
        ) : null}
        <DashLabel>{e.pages}</DashLabel>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {draft.pages.map((p, i) => {
            const Icon = DASH_ICONS[p.icon];
            const current = i === draft.page;
            return (
              <View
                key={p.key}
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  minHeight: 44,
                  paddingRight: 2,
                  borderRadius: 12,
                  borderWidth: current ? 1.5 : 1,
                  borderColor: current ? theme.colors.ink2 : theme.colors.line2,
                  backgroundColor: theme.colors.sf,
                }}
              >
                <Grip
                  label={fill(e.drag, {})}
                  name={p.title}
                  w={w}
                  first={i === 0}
                  last={i === draft.pages.length - 1}
                  move={(by) => edit({ type: 'pageMove', index: i, by })}
                />
                <Touchable
                  accessibilityRole="button"
                  accessibilityState={{ selected: current }}
                  accessibilityLabel={p.bar ? `${p.title} · ${e.inBar}` : p.title}
                  onPress={() => edit({ type: 'page', index: i })}
                  feedback="wash"
                  style={{
                    flexDirection: 'row',
                    alignItems: 'center',
                    gap: 6,
                    minHeight: 44,
                    paddingHorizontal: 2,
                  }}
                >
                  <Icon size={15} color={theme.colors.ink2} />
                  <Text size={14.5} weight={current ? 600 : 500}>
                    {p.title}
                  </Text>
                  {p.bar ? (
                    <Text size={10} mono color={theme.colors.mut}>
                      {`· ${e.inBar}`}
                    </Text>
                  ) : null}
                </Touchable>
                <SmallX
                  label={fill(e.removeItem, { name: p.title })}
                  disabled={draft.pages.length <= 1}
                  onPress={() => edit({ type: 'pageRemove', index: i })}
                />
              </View>
            );
          })}
          <DashedButton label={e.addPage} onPress={() => edit({ type: 'pageAdd', title: e.newPage })} />
        </View>
        {page ? (
          <>
            <FormField
              key={`${page.key}-title`}
              label={e.pageTitle}
              value={page.title}
              onChangeText={(title) => edit({ type: 'pageTitle', index: draft.page, title })}
              maxLength={80}
            />
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44 }}>
              <Text size={14.5} style={{ flex: 1 }}>
                {fill(page.bar ? e.barOff : e.barOn, { name: page.title })}
              </Text>
              <DashSwitch
                on={page.bar}
                label={fill(page.bar ? e.barOff : e.barOn, { name: page.title })}
                onChange={() => edit({ type: 'pageBar', index: draft.page })}
              />
            </View>
            <DashLabel>{fill(e.sections, { page: page.title })}</DashLabel>
            {page.sections.length === 0 ? <DashQuiet text={w.page.empty} /> : null}
            {page.sections.map((sec, i) => (
              <EditSection
                // biome-ignore lint/suspicious/noArrayIndexKey: sections have no id; their place on the page is their key
                key={`${page.key}-${i}-${sec.kind}`}
                draft={draft}
                index={i}
                count={page.sections.length}
                w={w}
                edit={edit}
                onAddItems={() => {
                  setInto(i);
                  setAdding(sec.kind);
                }}
              />
            ))}
            <DashedButton
              label={e.addSection}
              wide
              onPress={() => {
                setInto(null);
                setAdding('kinds');
              }}
            />
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

function EditBarButton({
  label,
  primary = false,
  disabled = false,
  onPress,
}: {
  label: string;
  primary?: boolean;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      feedback="fade"
      ringRadius={12}
      style={{
        flex: 1,
        height: 44,
        borderRadius: 12,
        alignItems: 'center',
        justifyContent: 'center',
        borderWidth: 1,
        borderColor: primary ? theme.colors.btnfg : `${theme.colors.btnfg}59`,
        backgroundColor: primary ? theme.colors.btnfg : 'transparent',
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <Text size={15} weight={600} color={primary ? theme.colors.btn : theme.colors.btnfg}>
        {label}
      </Text>
    </Touchable>
  );
}

function DashedButton({
  label,
  wide = false,
  onPress,
}: {
  label: string;
  wide?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      onPress={onPress}
      feedback="wash"
      ringRadius={wide ? 16 : 12}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 7,
        height: wide ? 56 : 44,
        paddingHorizontal: 14,
        borderRadius: wide ? 16 : 12,
        borderWidth: 1.5,
        borderStyle: 'dashed',
        borderColor: theme.colors.line2,
        marginTop: wide ? 4 : 0,
      }}
    >
      <Plus size={wide ? 17 : 15} color={theme.colors.ink2} />
      <Text size={14.5} weight={600} color={theme.colors.ink2}>
        {label}
      </Text>
    </Touchable>
  );
}

function SmallX({
  label,
  disabled = false,
  onPress,
}: {
  label: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      hitSlop={hitSlopFor(36)}
      feedback="wash"
      ringRadius={10}
      style={{
        width: 36,
        height: 44,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <X size={14} color={theme.colors.mut} />
    </Touchable>
  );
}

/** A grip: Move earlier and Move later, from a menu (a phone has no dragging here). */
function Grip({
  label,
  name,
  w,
  first,
  last,
  move,
}: {
  label: string;
  name: string;
  w: HomeDashboardWords;
  first: boolean;
  last: boolean;
  move: (by: -1 | 1) => void;
}) {
  const theme = useTheme();
  const items = [
    ...(first ? [] : [{ id: 'earlier', title: fill(w.edit.earlier, { name }), onPick: () => move(-1) }]),
    ...(last ? [] : [{ id: 'later', title: fill(w.edit.later, { name }), onPick: () => move(1) }]),
  ];
  if (items.length === 0) return <View style={{ width: 28 }} />;
  return (
    <DashMenu
      label={`${label}: ${name}`}
      title={name}
      items={items}
      style={{ width: 28, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <GripVertical size={14} color={theme.colors.mut} />
    </DashMenu>
  );
}

function EditSection({
  draft,
  index,
  count,
  w,
  edit,
  onAddItems,
}: {
  draft: DashDraft;
  index: number;
  count: number;
  w: HomeDashboardWords;
  edit: (a: DashEdit) => void;
  onAddItems: () => void;
}) {
  const theme = useTheme();
  const e = w.edit;
  const sec = draft.pages[draft.page]?.sections[index];
  const [title, setTitle] = useDashTitleField(sec?.title ?? '');
  if (!sec) return null;
  const items = dashItems(draft, sec, e.lightsOn, { item: e.offItem, home: w.chips.home });
  const kind = w.kinds[sec.kind].name;
  const square = (label: string, Icon: LucideIcon, disabled: boolean, onPress: () => void) => (
    <Touchable
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      feedback="wash"
      ringRadius={10}
      style={{
        width: 44,
        height: 44,
        borderRadius: 10,
        borderWidth: 1,
        borderColor: theme.colors.line,
        alignItems: 'center',
        justifyContent: 'center',
        opacity: disabled ? 0.35 : 1,
      }}
    >
      <Icon size={16} color={theme.colors.ink2} />
    </Touchable>
  );
  return (
    <View
      style={{
        borderRadius: 16,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        padding: 10,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <Grip
          label={e.drag}
          name={sec.title ?? kind}
          w={w}
          first={index === 0}
          last={index === count - 1}
          move={(by) => edit({ type: 'sectionMove', index, by })}
        />
        <View
          style={{
            paddingHorizontal: 12,
            height: 36,
            borderRadius: 18,
            borderWidth: 1,
            borderColor: theme.colors.line,
            justifyContent: 'center',
          }}
        >
          <Text size={10.5} weight={500} mono uppercase tracking={0.12} color={theme.colors.mut}>
            {kind}
          </Text>
        </View>
        {square(e.up, ChevronUp, index === 0, () => edit({ type: 'sectionMove', index, by: -1 }))}
        {square(e.down, ChevronDown, index === count - 1, () => edit({ type: 'sectionMove', index, by: 1 }))}
        {square(e.remove, Trash, false, () => edit({ type: 'sectionRemove', index }))}
      </View>
      <TextInput
        accessibilityLabel={e.titleLabel}
        placeholder={e.noTitle}
        placeholderTextColor={theme.colors.mut}
        value={title}
        maxLength={40}
        onChangeText={setTitle}
        onEndEditing={(ev) => edit({ type: 'sectionTitle', index, title: ev.nativeEvent.text })}
        style={{
          height: 44,
          paddingHorizontal: 12,
          borderRadius: 10,
          borderWidth: 1,
          borderColor: theme.colors.line,
          fontSize: 15,
          fontWeight: '600',
          color: theme.colors.ink,
        }}
      />
      {items.length > 0 ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
          {items.map((it, j) => (
            <View
              key={it.key}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                minHeight: 44,
                paddingLeft: 0,
                borderRadius: 10,
                backgroundColor: theme.colors.sf2,
              }}
            >
              <Grip
                label={e.drag}
                name={it.name}
                w={w}
                first={j === 0}
                last={j === items.length - 1}
                move={(by) => edit({ type: 'itemMove', section: index, item: j, by })}
              />
              <Text size={14}>{it.name}</Text>
              <SmallX
                label={fill(e.removeItem, { name: it.name })}
                onPress={() => edit({ type: 'itemRemove', section: index, item: j })}
              />
            </View>
          ))}
          {dashCanAddItems(sec) ? <DashedButton label={e.add} onPress={onAddItems} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/* What kind, and the kind's picker -------------------------------------------------------------------------------- */

function AddPage({
  here,
  draft,
  adding,
  w,
  o,
  onKind,
  onBack,
  onClose,
  onAdd,
}: {
  here: HomeBoxHere;
  draft: DashDraft;
  adding: DashboardSectionKind | 'kinds';
  w: HomeDashboardWords;
  o: HomeViewOptions;
  onKind: (k: DashboardSectionKind) => void;
  onBack: () => void;
  onClose: () => void;
  onAdd: (made: Made) => void;
}) {
  const theme = useTheme();
  const e = w.edit;
  if (adding === 'kinds')
    return (
      <ScrollView contentContainerStyle={{ padding: DASH_SIDE, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text size={20} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
            {e.whatKind}
          </Text>
          <CloseButton label={e.close} onPress={onClose} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {DASH_KINDS.map((k) => {
            const Icon = KIND_ICONS[k];
            return (
              <Touchable
                key={k}
                accessibilityLabel={`${w.kinds[k].name}. ${w.kinds[k].line}`}
                onPress={() => onKind(k)}
                feedback="wash"
                ringRadius={12}
                style={{
                  width: '48.5%',
                  flexGrow: 1,
                  maxWidth: '50%',
                  gap: 6,
                  padding: 12,
                  borderRadius: 12,
                  borderWidth: 1,
                  borderColor: theme.colors.line,
                  backgroundColor: theme.colors.sf,
                }}
              >
                <Icon size={18} color={theme.colors.ink2} />
                <Text size={14.5} weight={600}>
                  {w.kinds[k].name}
                </Text>
                <Text size={12.5} lh={1.35} color={theme.colors.mut}>
                  {w.kinds[k].line}
                </Text>
              </Touchable>
            );
          })}
        </View>
      </ScrollView>
    );
  return (
    <Picker
      key={adding}
      here={here}
      draft={draft}
      kind={adding}
      w={w}
      o={o}
      onBack={onBack}
      onClose={onClose}
      onAdd={onAdd}
    />
  );
}

function CloseButton({ label, onPress }: { label: string; onPress: () => void }) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityLabel={label}
      onPress={onPress}
      feedback="wash"
      ringRadius={22}
      style={{ width: 44, height: 44, alignItems: 'center', justifyContent: 'center' }}
    >
      <X size={18} color={theme.colors.ink2} />
    </Touchable>
  );
}

const LIGHTS_ON = 'lights_on';

/** One of the chips picker's All off rows: the whole home (`where` null), a floor or a room. */
type OffRow = { key: string; where: DashboardLightsPlace | null; name: string; line: string | null };

function pickTitle(kind: DashboardSectionKind, e: HomeDashboardWords['edit']): string {
  switch (kind) {
    case 'climate':
    case 'greeting':
    case 'lights':
    case 'blinds':
    case 'switches':
    case 'chips':
      return e.pick[kind];
    default: {
      const pick = dashPickKind(kind);
      return pick === 'rooms'
        ? e.pick.rooms
        : pick === 'scenes'
          ? e.pick.scenes
          : pick === 'pages'
            ? e.pick.pages
            : pick === 'note'
              ? e.pick.note
              : e.pick.values;
    }
  }
}

function Picker({
  here,
  draft,
  kind,
  w,
  o,
  onBack,
  onClose,
  onAdd,
}: {
  here: HomeBoxHere;
  draft: DashDraft;
  kind: DashboardSectionKind;
  w: HomeDashboardWords;
  o: HomeViewOptions;
  onBack: () => void;
  onClose: () => void;
  onAdd: (made: Made) => void;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const e = w.edit;
  const pick = dashPickKind(kind);
  const max = dashKindMax(kind, draft);
  // Chips offer All off for the whole home, a floor or a room, on a Home box that has it.
  const offering = kind === 'chips' && draft.allOff;
  const devices = useQuery({
    queryKey: homeBoxQueryKey('devices', { all: true }),
    queryFn: async () => {
      const rows: DeviceRow[] = [];
      let after: string | undefined;
      for (let n = 0; n < 8; n++) {
        const out = await here.api.call('devices', { limit: 200, ...(after ? { after } : {}) });
        rows.push(...out.rows);
        if (!out.next) break;
        after = out.next;
      }
      return { rows };
    },
    enabled: pick === 'values',
  });
  const overview = useHomeOverview(here.api, pick === 'rooms' || offering);
  const scenes = useHomeScenes(here.app, undefined, pick === 'scenes');
  const [find, setFind] = useState('');
  const [picked, setPicked] = useState<string[]>([]);
  const [chart, setChart] = useState(true);
  const [all, setAll] = useState(true);
  const [style, setStyle] = useState<'tiles' | 'rows'>('tiles');
  const [text, setText] = useState('');
  const values: DashPickValue[] = useMemo(() => dashPickValues(devices.data?.rows ?? []), [devices.data]);
  const toggle = (key: string) =>
    setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : p.length >= max ? p : [...p, key]));
  const rooms = (overview.data?.floors ?? []).flatMap((f) =>
    f.rooms.map((r) => ({ room: r.id, name: r.name })),
  );
  const offs: OffRow[] = offering
    ? [
        { key: 'off:home', where: null, name: w.chips.home, line: null },
        ...(overview.data?.floors ?? []).map((f) => ({
          key: `off:floor:${f.id}`,
          where: { floor: f.id },
          name: f.name,
          line: e.offFloor,
        })),
        ...(overview.data?.floors ?? []).flatMap((f) =>
          f.rooms.map((r) => ({
            key: `off:room:${r.id}`,
            where: { room: r.id },
            name: r.name,
            line: f.name,
          })),
        ),
      ]
    : [];
  const sceneList = (scenes.data ?? []).map((x) => ({ scene: x.scene, name: x.name }));
  const pageList = draft.pages
    .filter((_, i) => i !== draft.page)
    .map((p) => ({ key: p.key, title: p.title }));
  const groups = pick === 'values' ? dashPickGroups(kind, values, find, e.noRoom) : [];
  // Find goes by Lights on and All off too; one picked and hidden by it stays picked.
  const lightsOnShown = kind === 'chips' && dashPickFound(find, e.lightsOn);
  const offsShown = offs.filter((r) => dashPickFound(find, e.allOff, r.name, r.line));

  const made = ((): Made | null => {
    switch (pick) {
      case 'values': {
        const chosen = picked.flatMap((k) => values.find((v) => v.value === k) ?? []);
        const devicesPicked = new Set(chosen.map((v) => v.device));
        return dashSectionOf(kind, {
          values: chosen,
          deviceValues: values.filter((v) => devicesPicked.has(v.device)),
          chart,
          all,
          lightsOn: picked.includes(LIGHTS_ON),
          offs: offs.filter((r) => picked.includes(r.key)).map(({ where, name }) => ({ where, name })),
        });
      }
      case 'rooms':
        return dashSectionOf(kind, {
          rooms: picked.map((room) => {
            const pageOf = draft.pages.find((p) => p.room === room)?.key;
            return {
              room,
              name: rooms.find((r) => r.room === room)?.name ?? room,
              ...(pageOf ? { page: pageOf } : {}),
            };
          }),
          style,
        });
      case 'scenes':
        return dashSectionOf(kind, {
          scenes: picked.map((scene) => ({
            scene,
            name: sceneList.find((x) => x.scene === scene)?.name ?? scene,
          })),
        });
      case 'pages':
        return dashSectionOf(kind, { pages: picked });
      default:
        return dashSectionOf(kind, { text });
    }
  })();
  const loading =
    (pick === 'values' && devices.isPending) ||
    ((pick === 'rooms' || offering) && overview.isPending) ||
    (pick === 'scenes' && scenes.isPending);
  const empty =
    !loading &&
    ((pick === 'values' && groups.length === 0 && !lightsOnShown && offsShown.length === 0) ||
      (pick === 'rooms' && rooms.length === 0) ||
      (pick === 'scenes' && sceneList.length === 0) ||
      (pick === 'pages' && pageList.length === 0));

  const row = (key: string, name: string, line: string | null, val: string | null) => {
    const on = picked.includes(key);
    return (
      <Touchable
        key={key}
        accessibilityRole="checkbox"
        accessibilityState={{ checked: on }}
        accessibilityLabel={line ? `${name}, ${line}` : name}
        onPress={() => toggle(key)}
        feedback="wash"
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: 56,
          paddingHorizontal: DASH_SIDE,
        }}
      >
        <View
          style={{
            width: 22,
            height: 22,
            borderRadius: 6,
            borderWidth: on ? 0 : 1.5,
            borderColor: theme.colors.line2,
            backgroundColor: on ? theme.colors.btn : 'transparent',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          {on ? <Check size={14} color={theme.colors.btnfg} /> : null}
        </View>
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={15} weight={600} numberOfLines={1}>
            {name}
          </Text>
          {line ? (
            <Text size={12.5} color={theme.colors.mut} numberOfLines={1}>
              {line}
            </Text>
          ) : null}
        </View>
        {val ? (
          <Text size={13.5} mono color={theme.colors.ink2}>
            {val}
          </Text>
        ) : null}
      </Touchable>
    );
  };
  const head = (title: string) => (
    <Text
      key={`h:${title}`}
      size={10.5}
      weight={500}
      mono
      uppercase
      tracking={0.12}
      color={theme.colors.mut}
      style={{ paddingHorizontal: DASH_SIDE, paddingTop: 14, paddingBottom: 4 }}
    >
      {title}
    </Text>
  );

  return (
    <View style={{ flex: 1 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingHorizontal: DASH_SIDE - 6 }}>
        <Touchable
          accessibilityLabel={e.backKinds}
          onPress={onBack}
          feedback="wash"
          ringRadius={12}
          style={{ flexDirection: 'row', alignItems: 'center', gap: 2, minHeight: 44, paddingHorizontal: 6 }}
        >
          <ChevronLeft size={18} color={theme.colors.brand} />
          <Text size={16} color={theme.colors.brand}>
            {e.backKinds}
          </Text>
        </Touchable>
        <View style={{ flex: 1 }} />
        <CloseButton label={e.close} onPress={onClose} />
      </View>
      <View style={{ paddingHorizontal: DASH_SIDE, gap: 10 }}>
        <Text size={20} weight={700} accessibilityRole="header">
          {pickTitle(kind, e)}
        </Text>
        {pick === 'values' ? (
          <View
            style={{
              flexDirection: 'row',
              alignItems: 'center',
              gap: 8,
              height: 44,
              paddingHorizontal: 12,
              borderRadius: 12,
              borderWidth: 1,
              borderColor: theme.colors.line2,
            }}
          >
            <Search size={16} color={theme.colors.mut} />
            <TextInput
              accessibilityLabel={e.find}
              placeholder={e.find}
              placeholderTextColor={theme.colors.mut}
              value={find}
              onChangeText={setFind}
              style={{ flex: 1, fontSize: 15, color: theme.colors.ink }}
            />
          </View>
        ) : null}
        {pick !== 'note' ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 36 }}>
            {kind === 'readings' ? <DashSwitch on={chart} label={e.chart} onChange={setChart} /> : null}
            {kind === 'readings' ? <Text size={14}>{e.chart}</Text> : null}
            {kind === 'lights' ? <DashSwitch on={all} label={e.allRow} onChange={setAll} /> : null}
            {kind === 'lights' ? <Text size={14}>{e.allRow}</Text> : null}
            {kind === 'rooms'
              ? (['tiles', 'rows'] as const).map((x) => (
                  <Button
                    key={x}
                    label={e.style[x]}
                    variant={style === x ? 'primary' : 'secondary'}
                    accessibilityState={{ selected: style === x }}
                    onPress={() => setStyle(x)}
                  />
                ))
              : null}
            <Text size={13.5} color={theme.colors.mut} style={{ marginLeft: 'auto' }}>
              {fill(e.max, { n: max })}
            </Text>
          </View>
        ) : null}
      </View>
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
        {loading ? <DashQuiet text={e.loading} /> : null}
        {lightsOnShown ? row(LIGHTS_ON, e.lightsOn, null, null) : null}
        {offsShown.length > 0
          ? [head(e.allOff), ...offsShown.map((r) => row(r.key, r.name, r.line, null))]
          : null}
        {groups.flatMap((g) => [
          head(g.room),
          ...g.values.map((v) => row(v.value, v.name, v.deviceName, dashFigure(v.reading, o.locale).text)),
        ])}
        {pick === 'rooms' ? rooms.map((r) => row(r.room, r.name, null, null)) : null}
        {pick === 'scenes' ? sceneList.map((x) => row(x.scene, x.name, null, null)) : null}
        {pick === 'pages' ? pageList.map((p) => row(p.key, p.title, null, null)) : null}
        {pick === 'note' ? (
          <View style={{ padding: DASH_SIDE }}>
            <FormField label={e.pick.note} value={text} onChangeText={setText} multiline maxLength={280} />
          </View>
        ) : null}
        {empty ? <DashQuiet text={e.nothing} /> : null}
      </ScrollView>
      <View
        style={{
          flexDirection: 'row',
          gap: 8,
          padding: DASH_SIDE,
          paddingBottom: DASH_SIDE + insets.bottom,
          borderTopWidth: 1,
          borderTopColor: theme.colors.line,
        }}
      >
        {pick !== 'note' ? (
          <View style={{ flex: 1, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Text size={14.5} weight={500} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {fill(e.picked, { n: picked.length })}
            </Text>
          </View>
        ) : null}
        <Button
          label={pick === 'note' || picked.length <= 1 ? e.addIt : fill(e.addN, { n: picked.length })}
          disabled={!made}
          onPress={() => made && onAdd(made)}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
