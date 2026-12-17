/* Edit Home's own widgets in place. The library and picker share the dashboard's cards. */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import type { HomeViewOptions } from '@whombat/client/home-box';
import {
  DASH_ALERT_LIMIT,
  DASH_ALERT_MINUTES,
  DASH_POWER_WATTS,
  DASH_TILE_ICONS,
  DASH_TILE_TAPS,
  DASH_TILE_TONES,
  type DashboardSection,
  type DashboardSectionKind,
  type DashboardView,
  type DashDraft,
  type DashEdit,
  type DashShowWhen,
  type DashWidth,
  dashAirSlot,
  dashboardSectionWidth,
  dashCanAddItems,
  dashDraftSave,
  dashFigure,
  dashGroupOf,
  dashGroups,
  dashItemFixed,
  dashItems,
  dashPageShowWhen,
  dashPickKind,
  dashWidthOf,
  dashWidthsFor,
  type HomeDashboardWords,
  homeAppError,
  homeDashboardPagesSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  type DashboardEditor,
  homeDashboardConflict,
  LIGHTS_ON,
  useDashboardEditor,
  useDashPicker,
  useDashTitleField,
  useHomeDashboardEditing,
  useHomeDashboardSave,
} from '@whombat/client/home-box-app/react';
import GripVertical from 'lucide-react-native/icons/grip-vertical';
import SlidersHorizontal from 'lucide-react-native/icons/sliders-horizontal';
import Trash from 'lucide-react-native/icons/trash';
import { useEffect, useRef, useState } from 'react';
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
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  Eye,
  type LucideIcon,
  Pencil,
  Plus,
  Search,
  X,
} from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { hitSlopFor } from '../../../ui/touchTarget';
import { HomeCard, HomeCardHead, HomeHeading, useHomeOptions } from '../parts';
import { PagePreview, WidgetLibrary, WidgetPreview } from './DashboardPreview';
import { DASH_SIDE, DashMenu, DashQuiet, DashSwitch } from './parts';
import { useWidgetDrag, WidgetGrip } from './WidgetDrag';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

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
  const editor = useDashboardEditor(
    here,
    view,
    pageKey,
    here.state.phase === 'open' ? here.state.api : null,
    o,
  );
  const { draft, edit, adding, preview } = editor;
  const move = useWidgetDrag(editor);
  const scroll = useRef<ScrollView>(null);
  const reveal = useRef<number | null>(null);
  const { into, input } = editor;
  useEffect(() => {
    if (adding) reveal.current = into ?? input.page.sections.length;
  }, [adding, into, input.page.sections.length]);
  const [pageTitle, setPageTitle] = useDashTitleField(input.page.title);
  const save = useHomeDashboardSave(here.app);
  const page = draft.pages[draft.page];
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

  if (preview)
    return (
      <Screen>
        {draft.layout ? (
          <View style={{ paddingHorizontal: DASH_SIDE, paddingTop: DASH_SIDE, gap: 10 }}>
            <View style={{ gap: 2 }}>
              <Text size={15} weight={600}>
                {e.previewTitle}
              </Text>
              <Text size={13.5} color={theme.colors.mut}>
                {e.previewHint}
              </Text>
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
            {problem ? (
              <Text size={14} lh={1.45} color={theme.colors.bad} accessibilityLiveRegion="polite">
                {problem}
              </Text>
            ) : null}
          </View>
        ) : null}
        <PagePreview editor={editor} state={here.state} />
      </Screen>
    );
  if (adding)
    return (
      <Screen>
        {adding === 'kinds' ? (
          <WidgetLibrary editor={editor} />
        ) : (
          <Picker key={adding} editor={editor} kind={adding} />
        )}
      </Screen>
    );
  return (
    <Screen>
      <ScrollView
        ref={scroll}
        onContentSizeChange={() => {
          const index = reveal.current;
          if (index === null || index !== editor.selected) return;
          const row = move.bounds.current.get(index);
          if (!row) return;
          reveal.current = null;
          scroll.current?.scrollTo({ y: Math.max(0, row.y - 10), animated: false });
        }}
        scrollEnabled={!move.drag}
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 32 + insets.bottom, gap: 10 }}
      >
        <HomeCard>
          <HomeCardHead
            icon={Pencil}
            title={fill(e.editing, { name: draft.name })}
            sub={draft.shared ? e.shared : e.personal}
          />
          <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 16 }}>
            <EditBarButton label={e.cancel} onPress={() => navigation.goBack()} />
            <EditBarButton
              label={save.isPending ? e.saving : e.done}
              primary
              disabled={save.isPending}
              onPress={done}
            />
          </View>
        </HomeCard>
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <EditBarButton label={e.undo} disabled={!editor.canUndo} onPress={() => edit({ type: 'undo' })} />
          <EditBarButton label={e.preview} onPress={() => editor.setPreview(true)} />
        </View>
        <DashedButton label={e.addSection} wide onPress={() => editor.browse()} />
        {draft.layout ? (
          <>
            <DashedButton label={e.section} onPress={() => editor.choose('heading')} />
            <View style={{ gap: 2 }}>
              <Text size={15} weight={600}>
                {e.arrange}
              </Text>
              <Text size={13.5} color={theme.colors.mut}>
                {e.arrangeHint}
              </Text>
            </View>
          </>
        ) : (
          <Text size={13.5} color={theme.colors.mut}>
            {e.hint}
          </Text>
        )}
        {problem ? (
          <Text size={14} lh={1.45} color={theme.colors.bad} accessibilityLiveRegion="polite">
            {problem}
          </Text>
        ) : null}
        <View style={{ marginTop: 8 }}>
          <HomeHeading title={e.pages} />
        </View>
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
          {draft.pages.map((p, i) => {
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
                  <Text size={14.5} weight={current ? 600 : 500}>
                    {p.title}
                  </Text>
                  {p.bar ? <Tag text={e.inBar} /> : null}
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
              value={pageTitle}
              onChangeText={setPageTitle}
              onEndEditing={(ev) => {
                const title = ev.nativeEvent.text.trim();
                setPageTitle(title || page.title);
                if (title && title !== page.title) edit({ type: 'pageTitle', index: draft.page, title });
              }}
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
            <View style={{ marginTop: 8 }}>
              <HomeHeading title={fill(e.sections, { page: page.title })} />
            </View>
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
                editor={editor}
                move={move}
                onAddItems={() => editor.browse(i)}
              />
            ))}
            {page.sections.length ? (
              <DashedButton label={e.addSection} wide onPress={() => editor.browse()} />
            ) : null}
          </>
        ) : null}
      </ScrollView>
    </Screen>
  );
}

/** A small tag in mono capitals on the second surface: a page's Tab, a section's kind. */
function Tag({ text }: { text: string }) {
  const theme = useTheme();
  return (
    <View
      style={{
        paddingHorizontal: 6,
        height: 20,
        borderRadius: 5,
        justifyContent: 'center',
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={10} weight={500} mono uppercase tracking={0.08} color={theme.colors.mut} numberOfLines={1}>
        {text}
      </Text>
    </View>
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
        borderColor: primary ? theme.colors.btn : theme.colors.line2,
        backgroundColor: primary ? theme.colors.btn : theme.colors.sf,
        opacity: disabled ? 0.6 : 1,
      }}
    >
      <Text size={15} weight={600} color={primary ? theme.colors.btnfg : theme.colors.ink}>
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
  editor,
  move,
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
  editor: DashboardEditor;
  move: ReturnType<typeof useWidgetDrag>;
  onAddItems: () => void;
}) {
  const theme = useTheme();
  const e = w.edit;
  const sec = draft.pages[draft.page]?.sections[index];
  const [title, setTitle] = useDashTitleField(sec?.title ?? '');
  if (!sec) return null;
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
  if (sec.kind === 'heading') {
    const n =
      dashGroups(draft.pages[draft.page]?.sections ?? []).find((g) => g.heading === index)?.members.length ??
      0;
    return (
      <View
        onLayout={({ nativeEvent }) => move.bounds.current.set(index, nativeEvent.layout)}
        style={{
          marginTop: 12,
          borderRadius: 16,
          borderWidth: 1,
          borderStyle: 'dashed',
          opacity: move.drag?.from === index ? 0.55 : 1,
          borderColor: move.drag?.to === index ? theme.colors.brand : theme.colors.line2,
          padding: 10,
          gap: 8,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <WidgetGrip index={index} move={move} />
          <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
            <Text size={13} color={theme.colors.mut}>
              {e.widgetCount(n, { count: n })}
            </Text>
          </View>
          {square(e.earlierShort, ChevronUp, index === 0, () => edit({ type: 'sectionMove', index, by: -1 }))}
          {square(e.laterShort, ChevronDown, index === count - 1, () =>
            edit({ type: 'sectionMove', index, by: 1 }),
          )}
          {square(e.remove, Trash, false, () => edit({ type: 'sectionRemove', index }))}
        </View>
        <TextInput
          accessibilityLabel={e.headingLabel}
          value={title}
          maxLength={40}
          onChangeText={setTitle}
          onEndEditing={(ev) => {
            const next = ev.nativeEvent.text.trim();
            if (!next) setTitle(sec.title);
            else if (next !== sec.title) edit({ type: 'sectionTitle', index, title: next });
          }}
          style={{
            height: 44,
            paddingHorizontal: 12,
            borderRadius: 10,
            borderWidth: 1,
            borderColor: theme.colors.line,
            fontSize: 17,
            fontWeight: '700',
            color: theme.colors.ink,
          }}
        />
        {n === 0 ? (
          <Text size={13} color={theme.colors.mut}>
            {e.emptySection}
          </Text>
        ) : null}
      </View>
    );
  }
  const items = dashItems(draft, sec, e.lightsOn, { item: e.offItem, home: w.chips.home });
  const selected = editor.selected === index;
  const setOption = (option: string | boolean) => edit({ type: 'sectionOptions', index, option });
  const section = editor.sections.find((x) => x.key === `${index}-${sec.kind}`);
  const arranging = editor.arranging === index;
  const width = section ? (dashboardSectionWidth(section) as DashWidth) : dashWidthOf(sec);
  const toggle =
    sec.kind === 'lights'
      ? { on: sec.all, label: e.allRow }
      : sec.kind === 'readings'
        ? { on: sec.items.every((item) => item.chart), label: e.chart }
        : sec.kind === 'greeting'
          ? { on: sec.mode, label: e.showMode }
          : null;
  return (
    <View
      onLayout={({ nativeEvent }) => move.bounds.current.set(index, nativeEvent.layout)}
      style={{
        borderRadius: 16,
        borderWidth: 1,
        opacity: move.drag?.from === index ? 0.55 : 1,
        borderColor: move.drag?.to === index || selected ? theme.colors.brand : theme.colors.line2,
        backgroundColor: theme.colors.sf,
        padding: 10,
        gap: 10,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        <WidgetGrip index={index} move={move} />
        <View style={{ flex: 1, minWidth: 0, alignItems: 'flex-start' }}>
          <Tag text={kind} />
        </View>
        {draft.layout ? null : (
          <>
            {square(e.up, ChevronUp, index === 0, () => edit({ type: 'sectionMove', index, by: -1 }))}
            {square(e.down, ChevronDown, index === count - 1, () =>
              edit({ type: 'sectionMove', index, by: 1 }),
            )}
          </>
        )}
        {square(e.remove, Trash, false, () => edit({ type: 'sectionRemove', index }))}
      </View>
      <TextInput
        accessibilityLabel={e.titleLabel}
        placeholder={e.noTitle}
        placeholderTextColor={theme.colors.mut}
        value={title}
        maxLength={40}
        onChangeText={setTitle}
        onEndEditing={(ev) => {
          if (ev.nativeEvent.text.trim() !== (sec.title ?? ''))
            edit({ type: 'sectionTitle', index, title: ev.nativeEvent.text });
        }}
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
      <Touchable
        accessibilityLabel={fill(e.editWidget, { name: sec.title ?? kind })}
        accessibilityState={{ expanded: selected }}
        onPress={() => editor.select(selected ? null : index)}
        ringRadius={12}
      >
        <WidgetPreview editor={editor} section={section} />
      </Touchable>
      {draft.layout ? (
        // The mock's tools under a widget: earlier, its size (and so its layout), later.
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {square(e.earlierShort, ChevronUp, index === 0, () => edit({ type: 'sectionMove', index, by: -1 }))}
          <Touchable
            accessibilityLabel={fill(e.layoutFor, { name: sec.title ?? kind })}
            accessibilityState={{ expanded: arranging }}
            onPress={() => editor.arrange(arranging ? null : index)}
            feedback="wash"
            ringRadius={10}
            style={{
              flex: 1,
              height: 44,
              flexDirection: 'row',
              alignItems: 'center',
              justifyContent: 'center',
              gap: 6,
              borderRadius: 10,
              borderWidth: 1,
              borderColor: arranging ? theme.colors.brand : theme.colors.line,
            }}
          >
            <SlidersHorizontal size={15} color={theme.colors.brand} />
            <Text size={14} weight={600} color={theme.colors.brand}>
              {e.widths[width]}
            </Text>
          </Touchable>
          {square(e.laterShort, ChevronDown, index === count - 1, () =>
            edit({ type: 'sectionMove', index, by: 1 }),
          )}
        </View>
      ) : null}
      {arranging ? (
        <LayoutPanel e={e} draft={draft} index={index} sec={sec} width={width} edit={edit} />
      ) : null}
      {draft.widgets && !draft.layout ? (
        <ShowWhen
          e={e}
          choices={dashPageShowWhen(draft)}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
        />
      ) : null}
      {selected ? (
        <View style={{ gap: 10 }}>
          <WidgetSettings
            e={e}
            sec={sec}
            rooms={(editor.overview.data?.floors ?? []).flatMap((f) => f.rooms)}
            set={(set) => edit({ type: 'sectionSet', index, set })}
          />
          {sec.kind === 'gauge' ? (
            <GaugeRange
              key={`${sec.value}-${sec.min}-${sec.max}`}
              e={e}
              min={sec.min}
              max={sec.max}
              onChange={(min, max) => edit({ type: 'sectionRange', index, min, max })}
            />
          ) : null}
          {toggle ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 44 }}>
              <DashSwitch on={toggle.on} label={toggle.label} onChange={setOption} />
              <Text size={14}>{toggle.label}</Text>
            </View>
          ) : null}
          {sec.kind === 'rooms' ? (
            <View style={{ flexDirection: 'row', gap: 8 }}>
              {(['tiles', 'rows'] as const).map((x) => (
                <Button
                  key={x}
                  label={e.style[x]}
                  variant={sec.style === x ? 'primary' : 'secondary'}
                  onPress={() => setOption(x)}
                />
              ))}
            </View>
          ) : null}
          {sec.kind === 'note' ? <NoteText text={sec.text} label={e.pick.note} save={setOption} /> : null}
        </View>
      ) : null}
      {selected && (items.length > 0 || dashCanAddItems(sec)) ? (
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
              <Text size={14} style={dashItemFixed(sec, j) ? { paddingRight: 12 } : undefined}>
                {it.name}
              </Text>
              {dashItemFixed(sec, j) ? null : (
                <SmallX
                  label={fill(e.removeItem, { name: it.name })}
                  onPress={() => edit({ type: 'itemRemove', section: index, item: j })}
                />
              )}
            </View>
          ))}
          {dashCanAddItems(sec) ? <DashedButton label={e.add} onPress={onAddItems} /> : null}
        </View>
      ) : null}
    </View>
  );
}

/** When a widget shows (Home API 2.38), from a menu as the mock's edit row; every widget shows while editing. */
function ShowWhen({
  e,
  choices,
  when,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  choices: readonly DashShowWhen[];
  when: DashShowWhen | null;
  onChange: (when: DashShowWhen | null) => void;
}) {
  const theme = useTheme();
  const now = when ? e.when[when] : e.when.always;
  return (
    <View style={{ gap: 4 }}>
      <DashMenu
        label={`${e.showWhen}: ${now}`}
        title={e.showWhen}
        items={[
          { id: 'always', title: e.when.always, checked: when === null, onPick: () => onChange(null) },
          ...choices.map((x) => ({
            id: x,
            title: e.when[x],
            checked: when === x,
            onPick: () => onChange(x),
          })),
        ]}
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 9,
          minHeight: 44,
          paddingHorizontal: 12,
          borderRadius: 12,
          backgroundColor: theme.colors.sf2,
        }}
      >
        <Eye size={17} color={theme.colors.ink2} />
        <Text size={14} color={theme.colors.ink2} numberOfLines={1} style={{ flex: 1 }}>
          {now}
        </Text>
        <ChevronRight size={16} color={theme.colors.mut} />
      </DashMenu>
      {when ? (
        <Text size={12.5} lh={1.4} color={theme.colors.mut}>
          {e.showWhenHint}
        </Text>
      ) : null}
    </View>
  );
}

/** One choice from a menu, drawn as Show when's row: its name, what it is now, and a chevron. */
function MenuRow<T extends string>({
  label,
  value,
  choices,
  onPick,
}: {
  label: string;
  value: T;
  choices: readonly { id: T; title: string }[];
  onPick: (id: T) => void;
}) {
  const theme = useTheme();
  const now = choices.find((c) => c.id === value)?.title ?? '';
  return (
    <DashMenu
      label={`${label}: ${now}`}
      title={label}
      items={choices.map((c) => ({
        id: c.id,
        title: c.title,
        checked: c.id === value,
        onPick: () => onPick(c.id),
      }))}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 9,
        minHeight: 44,
        paddingHorizontal: 12,
        borderRadius: 12,
        backgroundColor: theme.colors.sf2,
      }}
    >
      <Text size={14} weight={600} color={theme.colors.ink2}>
        {label}
      </Text>
      <Text size={14} color={theme.colors.ink2} numberOfLines={1} style={{ flex: 1, textAlign: 'right' }}>
        {now}
      </Text>
      <ChevronRight size={16} color={theme.colors.mut} />
    </DashMenu>
  );
}

/** The columns a width sample draws: Wide two of three, the rest equal parts of the row. */
const SAMPLE: Record<DashWidth, number[]> = {
  small: [1, 1, 1, 1],
  third: [1, 1, 1],
  half: [1, 1],
  wide: [2, 1],
  full: [1],
};

/** A widget's layout, as the mock's: its width on larger screens, its section and when it shows (Home API 2.39). */
function LayoutPanel({
  e,
  draft,
  index,
  sec,
  width,
  edit,
}: {
  e: HomeDashboardWords['edit'];
  draft: DashDraft;
  index: number;
  sec: DashboardSection;
  width: DashWidth;
  edit: (a: DashEdit) => void;
}) {
  const theme = useTheme();
  const sections = draft.pages[draft.page]?.sections ?? [];
  const groups = dashGroups(sections);
  const group = dashGroupOf(sections, index);
  return (
    <View
      style={{
        gap: 10,
        padding: 12,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line,
        backgroundColor: theme.colors.bg,
      }}
    >
      <Text size={15} weight={600}>
        {e.layout}
      </Text>
      <Text size={13} color={theme.colors.mut}>
        {e.width}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        {dashWidthsFor(sec.kind).map((x) => {
          const on = x === width;
          return (
            <Touchable
              key={x}
              accessibilityRole="button"
              accessibilityLabel={e.widths[x]}
              accessibilityState={{ selected: on }}
              onPress={() => edit({ type: 'sectionWidth', index, width: x })}
              feedback="wash"
              ringRadius={10}
              style={{
                flexGrow: 1,
                flexBasis: 64,
                minHeight: 64,
                alignItems: 'center',
                justifyContent: 'center',
                gap: 6,
                padding: 6,
                borderRadius: 10,
                borderWidth: 1,
                borderColor: on ? theme.colors.brand : theme.colors.line,
                backgroundColor: on ? theme.colors.sel : theme.colors.sf,
              }}
            >
              <View style={{ flexDirection: 'row', gap: 3, width: '90%' }}>
                {SAMPLE[x].map((flex, j) => (
                  <View
                    // biome-ignore lint/suspicious/noArrayIndexKey: a fixed drawing of columns
                    key={j}
                    style={{
                      flex,
                      height: 22,
                      borderRadius: 4,
                      backgroundColor: j === 0 ? theme.colors.ink2 : theme.colors.line,
                    }}
                  />
                ))}
              </View>
              <Text size={13} weight={on ? 600 : 400}>
                {e.widths[x]}
              </Text>
            </Touchable>
          );
        })}
      </View>
      {groups.length > 1 ? (
        <MenuRow
          label={e.inSection}
          value={String(group)}
          choices={groups.map((g) => ({ id: String(g.heading), title: g.title ?? e.noSection }))}
          onPick={(id) => edit({ type: 'sectionGroup', index, heading: Number(id) })}
        />
      ) : null}
      {draft.widgets ? (
        <ShowWhen
          e={e}
          choices={dashPageShowWhen(draft)}
          when={sec.showWhen ?? null}
          onChange={(when) => edit({ type: 'sectionShowWhen', index, when })}
        />
      ) : null}
      <Text size={12.5} lh={1.4} color={theme.colors.mut}>
        {e.layoutHint}
      </Text>
    </View>
  );
}

/** The settings of a 2.39 widget: a clock's format, a tile's look and tap, an alert's limits, a power filter's. */
function WidgetSettings({
  e,
  sec,
  rooms,
  set,
}: {
  e: HomeDashboardWords['edit'];
  sec: DashboardSection;
  rooms: readonly { id: string; name: string }[];
  set: (set: Extract<DashEdit, { type: 'sectionSet' }>['set']) => void;
}) {
  switch (sec.kind) {
    case 'clock':
      return (
        <View style={{ flexDirection: 'row', gap: 8 }} accessibilityLabel={e.timeFormat}>
          <Button
            label={e.hour24}
            variant={sec.hour12 ? 'secondary' : 'primary'}
            accessibilityState={{ selected: !sec.hour12 }}
            onPress={() => set({ hour12: false })}
          />
          <Button
            label={e.hour12}
            variant={sec.hour12 ? 'primary' : 'secondary'}
            accessibilityState={{ selected: !!sec.hour12 }}
            onPress={() => set({ hour12: true })}
          />
        </View>
      );
    case 'tile':
      return (
        <View style={{ gap: 8 }}>
          <MenuRow
            label={e.icon}
            value={sec.icon ?? 'switch'}
            choices={DASH_TILE_ICONS.map((x) => ({ id: x, title: e.icons[x] }))}
            onPick={(icon) => set({ icon })}
          />
          <MenuRow
            label={e.tone}
            value={sec.tone ?? 'amber'}
            choices={DASH_TILE_TONES.map((x) => ({ id: x, title: e.tones[x] }))}
            onPick={(tone) => set({ tone })}
          />
          <MenuRow
            label={e.tap}
            value={sec.tap ?? 'control'}
            choices={DASH_TILE_TAPS.map((x) => ({ id: x, title: e.taps[x] }))}
            onPick={(tap) => set({ tap })}
          />
        </View>
      );
    case 'alerts':
      return (
        <View style={{ gap: 8 }}>
          {sec.humidity ? (
            <NumberSetting
              key={`limit-${sec.limit}`}
              e={e}
              label={e.limit}
              value={sec.limit ?? DASH_ALERT_LIMIT}
              min={0}
              max={100}
              onChange={(limit) => set({ limit })}
            />
          ) : null}
          {sec.contacts ? (
            <NumberSetting
              key={`minutes-${sec.minutes}`}
              e={e}
              label={e.minutes}
              value={sec.minutes ?? DASH_ALERT_MINUTES}
              min={0}
              max={1440}
              whole
              onChange={(minutes) => set({ minutes })}
            />
          ) : null}
        </View>
      );
    case 'power_filter':
      return (
        <View style={{ gap: 8 }}>
          <NumberSetting
            key={`watts-${sec.watts}`}
            e={e}
            label={e.watts}
            value={sec.watts ?? DASH_POWER_WATTS}
            min={0}
            max={10_000_000}
            onChange={(watts) => set({ watts })}
          />
          <MenuRow
            label={e.room}
            value={sec.room ?? ''}
            choices={[
              { id: '', title: e.anyRoom },
              ...rooms.map((r) => ({ id: r.id, title: r.name })),
              ...(sec.room && !rooms.some((r) => r.id === sec.room)
                ? [{ id: sec.room, title: sec.room }]
                : []),
            ]}
            onPick={(room) => set({ room: room || null })}
          />
        </View>
      );
    default:
      return null;
  }
}

/** A number a widget keeps, saved when it is one in range. */
function NumberSetting({
  e,
  label,
  value,
  min,
  max,
  whole = false,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  label: string;
  value: number;
  min: number;
  max: number;
  whole?: boolean;
  onChange: (value: number) => void;
}) {
  const theme = useTheme();
  const [text, setText] = useState(String(value));
  const n = Number(text.replace(',', '.'));
  const bad =
    text.trim() === '' || !Number.isFinite(n) || n < min || n > max || (whole && !Number.isInteger(n));
  return (
    <View style={{ gap: 4 }}>
      <FormField
        label={label}
        value={text}
        onChangeText={setText}
        onEndEditing={() => {
          if (!bad && n !== value) onChange(n);
        }}
        keyboardType={whole ? 'number-pad' : 'numbers-and-punctuation'}
      />
      {bad ? (
        <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {fill(e.numberBad, { min, max })}
        </Text>
      ) : null}
    </View>
  );
}

/** A gauge's range, saved when both ends make sense. */
function GaugeRange({
  e,
  min,
  max,
  onChange,
}: {
  e: HomeDashboardWords['edit'];
  min: number;
  max: number;
  onChange: (min: number, max: number) => void;
}) {
  const theme = useTheme();
  const [low, setLow] = useState(String(min));
  const [high, setHigh] = useState(String(max));
  const lo = Number(low.replace(',', '.'));
  const hi = Number(high.replace(',', '.'));
  const bad =
    low.trim() === '' || high.trim() === '' || !Number.isFinite(lo) || !Number.isFinite(hi) || lo >= hi;
  const commit = () => {
    if (!bad && (lo !== min || hi !== max)) onChange(lo, hi);
  };
  return (
    <View style={{ gap: 6 }} accessibilityLabel={e.range}>
      <View style={{ flexDirection: 'row', gap: 10 }}>
        <View style={{ flex: 1 }}>
          <FormField
            label={e.rangeMin}
            value={low}
            onChangeText={setLow}
            onEndEditing={commit}
            keyboardType="numbers-and-punctuation"
          />
        </View>
        <View style={{ flex: 1 }}>
          <FormField
            label={e.rangeMax}
            value={high}
            onChangeText={setHigh}
            onEndEditing={commit}
            keyboardType="numbers-and-punctuation"
          />
        </View>
      </View>
      {bad ? (
        <Text size={13} color={theme.colors.bad} accessibilityLiveRegion="polite">
          {e.rangeBad}
        </Text>
      ) : null}
    </View>
  );
}

function NoteText({ text, label, save }: { text: string; label: string; save: (value: string) => void }) {
  const [value, setValue] = useDashTitleField(text);
  const theme = useTheme();
  return (
    <TextInput
      multiline
      accessibilityLabel={label}
      value={value}
      maxLength={280}
      onChangeText={setValue}
      onEndEditing={(ev) => {
        const next = ev.nativeEvent.text.trim();
        setValue(next || text);
        if (next && next !== text) save(next);
      }}
      style={{
        minHeight: 80,
        padding: 12,
        fontSize: 15,
        color: theme.colors.ink,
        borderColor: theme.colors.line2,
        borderWidth: 1,
        borderRadius: 10,
      }}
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

function pickTitle(kind: DashboardSectionKind, e: HomeDashboardWords['edit']): string {
  if (kind in e.pickMore) return e.pickMore[kind as keyof typeof e.pickMore];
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

function Picker({ editor, kind }: { editor: DashboardEditor; kind: DashboardSectionKind }) {
  const {
    w,
    input: { o },
    close: onClose,
    add: onAdd,
  } = editor;
  const onBack = () => editor.browse();
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const e = w.edit;
  const {
    pick,
    max,
    min,
    unit,
    find,
    setFind,
    picked,
    chart,
    setChart,
    all,
    setAll,
    style,
    setStyle,
    text,
    setText,
    toggle,
    rooms,
    sceneList,
    pageList,
    groups,
    lightsOnShown,
    offsShown,
    made,
    loading,
    empty,
    sample,
  } = useDashPicker(editor, kind);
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
        {pick !== 'note' && pick !== 'heading' ? (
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
            {unit ? (
              <Text size={13.5} color={theme.colors.mut} numberOfLines={1} style={{ flexShrink: 1 }}>
                {fill(e.sameUnit, { unit })}
              </Text>
            ) : null}
            <Text size={13.5} color={theme.colors.mut} style={{ marginLeft: 'auto' }}>
              {min > 1 && picked.length < min ? fill(e.atLeast, { n: min }) : fill(e.max, { n: max })}
            </Text>
          </View>
        ) : null}
      </View>
      <ScrollView style={{ flex: 1 }} keyboardShouldPersistTaps="handled">
        {sample ? (
          <View style={{ padding: DASH_SIDE }}>
            <WidgetPreview editor={editor} section={sample} compact />
          </View>
        ) : null}
        {loading ? <DashQuiet text={e.loading} /> : null}
        {lightsOnShown ? row(LIGHTS_ON, e.lightsOn, null, null) : null}
        {offsShown.length > 0
          ? [head(e.allOff), ...offsShown.map((r) => row(r.key, r.name, r.line, null))]
          : null}
        {groups.flatMap((g) => [
          head(g.room),
          ...g.values.map((v) => {
            const slot = kind === 'air' ? dashAirSlot(v) : null;
            return row(
              v.value,
              v.name,
              slot ? `${e.slots[slot]} · ${v.deviceName}` : v.deviceName,
              dashFigure(v.reading, o.locale).text,
            );
          }),
        ])}
        {pick === 'rooms' ? rooms.map((r) => row(r.room, r.name, null, null)) : null}
        {pick === 'scenes' ? sceneList.map((x) => row(x.scene, x.name, null, null)) : null}
        {pick === 'pages' ? pageList.map((p) => row(p.key, p.title, null, null)) : null}
        {pick === 'note' ? (
          <View style={{ padding: DASH_SIDE }}>
            <FormField label={e.pick.note} value={text} onChangeText={setText} multiline maxLength={280} />
          </View>
        ) : null}
        {pick === 'heading' ? (
          <View style={{ padding: DASH_SIDE }}>
            <FormField label={e.heading} value={text} onChangeText={setText} maxLength={40} autoFocus />
          </View>
        ) : null}
        {empty ? (
          <DashQuiet text={kind in e.needs ? e.needs[kind as keyof typeof e.needs] : e.nothing} />
        ) : null}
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
        {pick !== 'note' && pick !== 'heading' ? (
          <View style={{ flex: 1, height: 44, alignItems: 'center', justifyContent: 'center' }}>
            <Text size={14.5} weight={500} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {fill(e.picked, { n: picked.length })}
            </Text>
          </View>
        ) : null}
        <Button
          label={
            pick === 'note' || pick === 'heading' || picked.length <= 1
              ? e.addIt
              : fill(e.addN, { n: picked.length })
          }
          disabled={!made}
          onPress={() => made && onAdd(made)}
          style={{ flex: 1 }}
        />
      </View>
    </View>
  );
}
