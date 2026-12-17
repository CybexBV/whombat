import {
  type DashSectionView,
  dashBar,
  dashboardClockBand,
  dashGreeting,
  dashHead,
  type HomeConnectionState,
} from '@whombat/client/home-box-app';
import {
  type DashboardEditor,
  useVisibleDashboardSections,
  useWidgetLibrary,
} from '@whombat/client/home-box-app/react';
import { ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { Text } from '../../../theme/Text';
import { TextInput } from '../../../theme/TextInput';
import { useTheme } from '../../../theme/theme';
import { Plus, Search, X } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Touchable } from '../../../ui/Touchable';
import { Tabs } from './DashboardScreen';
import { DASH_SIDE, DashQuiet } from './parts';
import { type DashCtx, DashDateLine, DashSections } from './sections';

/** The outer ScrollView or Touchable owns every gesture. A preview is never a second set of controls for VoiceOver. */
const passive = {
  pointerEvents: 'none',
  accessibilityElementsHidden: true,
  importantForAccessibility: 'no-hide-descendants',
} as const;
function context(editor: DashboardEditor, sections: readonly DashSectionView[]): DashCtx {
  const { input, here, w, live, overview } = editor;
  const { view, o } = input;
  return {
    view,
    o,
    w,
    app: here.app,
    api: here.api,
    act: () => {},
    press: null,
    open: () => {},
    still: !live,
    homeLightsOn: input.homeLights?.on,
    ...(input.page === view.dashboard.pages[0] && overview.data
      ? {
          luminous: {
            overview: overview.data,
            groups: sections.filter((s) => s.kind === 'rooms'),
            openRoom: () => {},
            hero: sections.find((s) => s.kind === 'chips' && s.tiles.some((t) => t.lights))?.key,
          },
        }
      : {}),
  };
}

export function WidgetPreview({
  editor,
  section,
  compact = false,
}: {
  editor: DashboardEditor;
  section: DashSectionView | undefined;
  compact?: boolean;
}) {
  const ctx = context(editor, !compact ? editor.sections : section ? [section] : []);
  return (
    <View
      {...passive}
      testID={`widget-preview-${section?.kind}`}
      style={{ minHeight: 44, ...(compact ? { maxHeight: 236, overflow: 'hidden' } : {}) }}
    >
      {!section ? (
        <DashQuiet text={editor.w.edit.unavailable} />
      ) : section.kind === 'greeting' ? (
        <DashDateLine section={section} ctx={ctx} />
      ) : (
        <DashSections sections={[section]} ctx={ctx} />
      )}
    </View>
  );
}

export function PagePreview({ editor, state }: { editor: DashboardEditor; state: HomeConnectionState }) {
  const insets = useSafeAreaInsets();
  const {
    input: { view, page, o, homeLights },
    sections: raw,
    w,
  } = editor;
  const sections = useVisibleDashboardSections(raw, view, homeLights?.on, editor.here.app, state);
  const clock = page.bar || page === view.dashboard.pages[0] ? dashboardClockBand(sections) : null;
  const ctx = context(editor, sections);
  const greeting = dashGreeting(sections);
  const head = dashHead(view, page, homeLights, o);
  const bar = dashBar(view, page.key, homeLights);
  return (
    <>
      <View style={{ padding: DASH_SIDE }}>
        <Button
          label={editor.draft.layout ? w.edit.backToEdit : w.edit.resume}
          onPress={() => editor.setPreview(false)}
        />
      </View>
      <ScrollView contentContainerStyle={{ paddingHorizontal: DASH_SIDE, paddingBottom: 28 + insets.bottom }}>
        <View {...passive} testID="dashboard-preview" style={{ gap: 18 }}>
          <View style={{ gap: 4 }}>
            <Text size={28} weight={700} tracking={-0.02}>
              {head.tab ? view.dashboard.name : head.title}
            </Text>
            {!head.tab && head.line.length ? <Text size={14}>{head.line.join(' · ')}</Text> : null}
            {greeting ? <DashDateLine section={greeting} ctx={ctx} /> : null}
            {clock ? <DashSections sections={[clock]} ctx={ctx} /> : null}
            {head.tab && bar.length > 1 ? (
              <Tabs
                bar={bar}
                label={w.top.pagesLabel}
                lightsOn={(n) => w.rooms.lightsOn(n)}
                onPressIn={() => {}}
                onPress={() => {}}
              />
            ) : null}
          </View>
          {sections.some((s) => s.kind !== 'greeting') ? (
            <DashSections sections={sections.filter((s) => s !== clock)} ctx={ctx} />
          ) : (
            <DashQuiet text={w.page.empty} />
          )}
        </View>
      </ScrollView>
    </>
  );
}

export function WidgetLibrary({ editor }: { editor: DashboardEditor }) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const { w, query, search, choose, close } = editor;
  const entries = useWidgetLibrary(editor);
  const e = w.edit;
  return (
    <>
      <View style={{ paddingHorizontal: DASH_SIDE, paddingBottom: 12, gap: 8 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center' }}>
          <Text size={20} weight={700} accessibilityRole="header" style={{ flex: 1 }}>
            {e.whatKind}
          </Text>
          <Touchable
            accessibilityLabel={e.close}
            onPress={close}
            style={{ width: 44, height: 44, justifyContent: 'center', alignItems: 'center' }}
          >
            <X size={18} color={theme.colors.ink} />
          </Touchable>
        </View>
        <View
          style={{
            flexDirection: 'row',
            alignItems: 'center',
            gap: 8,
            paddingHorizontal: 12,
            borderRadius: 12,
            borderWidth: 1,
            borderColor: theme.colors.line2,
          }}
        >
          <Search size={16} color={theme.colors.mut} />
          <TextInput
            value={query}
            onChangeText={search}
            accessibilityLabel={e.searchWidgets}
            placeholder={e.searchWidgets}
            placeholderTextColor={theme.colors.mut}
            style={{ minHeight: 44, flex: 1, color: theme.colors.ink, fontSize: 15 }}
          />
        </View>
      </View>
      <ScrollView
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ paddingHorizontal: DASH_SIDE, paddingBottom: 32 + insets.bottom, gap: 18 }}
      >
        {entries.map(({ kind, section, message }) => {
          const words = w.kinds[kind];
          return (
            <Touchable
              key={kind}
              accessibilityLabel={`${words.name}. ${words.line}${message ? ` ${message}` : ''}`}
              disabled={!!message}
              onPress={() => choose(kind)}
              feedback="wash"
              ringRadius={14}
              style={{ gap: 8, minHeight: 44 }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <View style={{ flex: 1, gap: 2 }}>
                  <Text size={16} weight={600}>
                    {words.name}
                  </Text>
                  <Text size={13.5} color={theme.colors.mut}>
                    {words.line}
                  </Text>
                </View>
                {!message ? <Plus size={19} color={theme.colors.brand} /> : null}
              </View>
              {message ? (
                <DashQuiet text={message} />
              ) : (
                <WidgetPreview editor={editor} section={section} compact />
              )}
            </Touchable>
          );
        })}
        {!entries.length ? <DashQuiet text={e.nothing} /> : null}
      </ScrollView>
    </>
  );
}
