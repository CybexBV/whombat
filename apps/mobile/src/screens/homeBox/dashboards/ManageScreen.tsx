/**
 * Manage dashboards in the phone app, in Whombat Home's own look (HOM-287): every dashboard this person may see in one
 * card, their start marked “Your start”, Make it my start, Open, and ⋯ (Rename, Edit, Share with everyone or Only me,
 * Delete) for who may change it; New dashboard at the title.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  dashDraftNew,
  dashDraftSave,
  dashFullText,
  dashLayoutWords,
  dashManageRows,
  homeAppError,
  homeDashboardLayoutSpoken,
  homeDashboardWidgetsSpoken,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  useDashboardLayout,
  useHomeDashboardChange,
  useHomeDashboardDelete,
  useHomeDashboardSave,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../../../data/toast';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import type { RootStackParamList } from '../../../navigation/routes';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import { tint } from '../../../ui/glanceColors';
import { BackBar, Screen } from '../../../ui/headers';
import { Ellipsis, Info, Plus, Star } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Sheet } from '../../../ui/sheet';
import { HomeCard, useHomeOptions } from '../parts';
import { DASH_SIDE, DashMenu, DashQuiet } from './parts';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

function PageTitle({ children }: { children: string }) {
  return (
    <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header" style={{ flex: 1 }}>
      {children}
    </Text>
  );
}

export function DashboardsManagePage({
  here,
  navigation,
  back,
}: {
  here: HomeBoxHere;
  navigation: Nav;
  back?: string;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  const o = useHomeOptions();
  const w = homeDashboardWords(o.locale);
  const m = w.manage;
  const list = useHomeDashboards(here.app);
  const people = useHomePeople(here.app);
  const start = useHomeDashboardStart(here.app);
  const del = useHomeDashboardDelete(here.app);
  const save = useHomeDashboardSave(here.app);
  const layout = useDashboardLayout(here, o.locale);
  const change = useHomeDashboardChange(here.app);
  const [renaming, setRenaming] = useState<{ id: string; name: string } | null>(null);
  const role = here.role;
  const admin = role === 'owner' || role === 'admin';
  const names = new Map((people.data?.people ?? []).map((p) => [p.person, p.name] as const));
  const rows = list.data ? dashManageRows(list.data, names, role, o) : [];
  const api = here.state.phase === 'open' ? here.state.api : null;
  // `full` says which limit a new or re-shared dashboard reached: the shared ones, or the person's own.
  const failedAs = (shared: boolean) => (e: unknown) =>
    showToast(homeAppError(e)?.code === 'full' ? dashFullText(shared, api, o) : m.failed);
  const failed = failedAs(false);
  const edit = (id: string) => navigation.push('HomeBoxDashboardEdit', { box: here.box, dashboard: id });
  const createLayout = (style?: 'everyday') =>
    layout.mutate(style, {
      onSuccess: (d) =>
        navigation.push('HomeBoxDashboard', { box: here.box, dashboard: d.id, back: m.title }),
      onError: failed,
    });
  const create = () =>
    save.mutate(dashDraftSave(dashDraftNew(m.newName, w.edit.firstPage, false, api)), {
      onSuccess: (d) => edit(d.id),
      onError: failed,
    });
  const share = (id: string, shared: boolean) => {
    const run = () => change.mutate({ id, shared }, { onError: failedAs(shared) });
    if (!homeDashboardLayoutSpoken(api)) return run();
    const label = shared ? m.makeShared : m.makePersonal;
    Alert.alert(label, dashLayoutWords(o.locale).changeAudience, [
      { text: w.edit.cancel, style: 'cancel' },
      { text: label, onPress: run },
    ]);
  };
  const askDelete = (id: string, name: string) =>
    Alert.alert(fill(m.deleteTitle, { name }), m.deleteText, [
      { text: m.deleteKeep, style: 'cancel' },
      { text: m.deleteYes, style: 'destructive', onPress: () => del.mutate(id, { onError: failed }) },
    ]);

  return (
    <Screen>
      <BackBar label={back ?? w.top.home} onPress={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 28 + insets.bottom, gap: 12 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 4 }}>
          <PageTitle>{m.title}</PageTitle>
          <Button
            label={m.new}
            icon={Plus}
            onPress={create}
            busy={save.isPending}
            disabled={layout.isPending}
          />
        </View>
        <Text size={14.5} lh={1.45} color={theme.colors.mut} style={{ marginTop: -4 }}>
          {m.sub}
        </Text>
        {homeDashboardLayoutSpoken(api) ? (
          <Button
            label={dashLayoutWords(o.locale).everydayCreate}
            onPress={() => createLayout('everyday')}
            busy={layout.isPending}
            disabled={save.isPending}
            variant="secondary"
          />
        ) : null}
        {homeDashboardWidgetsSpoken(api) ? (
          <Button
            label={dashLayoutWords(o.locale).create}
            onPress={() => createLayout()}
            busy={layout.isPending}
            disabled={save.isPending}
            variant="secondary"
          />
        ) : null}
        <HomeCard>
          {rows.length === 0 && list.data ? <DashQuiet text={m.empty} /> : null}
          {rows.map((r, i) => (
            <View
              key={r.id}
              style={{
                padding: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <View style={{ gap: 3 }}>
                <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                  <Text size={15.5} weight={600}>
                    {r.name}
                  </Text>
                  {r.start ? (
                    <View
                      style={{
                        flexDirection: 'row',
                        alignItems: 'center',
                        gap: 4,
                        paddingHorizontal: 8,
                        height: 24,
                        borderRadius: 12,
                        backgroundColor: tint(theme.colors.ok, 0.12),
                      }}
                    >
                      <Star size={13} color={theme.colors.okText} strokeWidth={1.75} />
                      <Text size={12.5} weight={600} color={theme.colors.okText}>
                        {m.yourStart}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text size={13} color={theme.colors.mut}>
                  {r.meta}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 10 }}>
                  {r.start ? null : (
                    <Button
                      label={m.makeStart}
                      variant="secondary"
                      disabled={start.isPending}
                      onPress={() => start.mutate(r.id, { onError: failed })}
                    />
                  )}
                  <Button
                    label={m.open}
                    variant="secondary"
                    style={{ flex: 1 }}
                    onPress={() =>
                      r.start
                        ? navigation.navigate('HomeBox', { box: here.box })
                        : navigation.push('HomeBoxDashboard', {
                            box: here.box,
                            dashboard: r.id,
                            back: m.title,
                          })
                    }
                  />
                  {r.mayChange ? (
                    <DashMenu
                      label={fill(m.moreLabel, { name: r.name })}
                      title={r.name}
                      items={[
                        {
                          id: 'rename',
                          title: m.rename,
                          onPick: () => setRenaming({ id: r.id, name: r.name }),
                        },
                        { id: 'edit', title: m.edit, onPick: () => edit(r.id) },
                        ...(admin || r.shared
                          ? [
                              {
                                id: 'share',
                                title: r.shared ? m.makePersonal : m.makeShared,
                                onPick: () => share(r.id, !r.shared),
                              },
                            ]
                          : []),
                        {
                          id: 'delete',
                          title: m.delete,
                          destructive: true,
                          separated: true,
                          onPick: () => askDelete(r.id, r.name),
                        },
                      ]}
                      style={{
                        width: 44,
                        height: 44,
                        borderRadius: 10,
                        borderWidth: 1,
                        borderColor: theme.colors.line2,
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      <Ellipsis size={18} color={theme.colors.ink2} />
                    </DashMenu>
                  ) : null}
                </View>
              </View>
            </View>
          ))}
        </HomeCard>
        <View style={{ flexDirection: 'row', gap: 8, alignItems: 'flex-start' }}>
          <Info size={16} color={theme.colors.mut} />
          <Text size={13.5} lh={1.45} color={theme.colors.mut} style={{ flex: 1 }}>
            {admin ? m.none : `${m.none} ${m.memberNote}`}
          </Text>
        </View>
        {list.data?.start ? (
          <Button label={m.noStart} variant="quiet" onPress={() => start.mutate(null, { onError: failed })} />
        ) : null}
      </ScrollView>
      <RenameSheet
        open={renaming}
        words={m}
        onClose={() => setRenaming(null)}
        onSave={(name) =>
          renaming &&
          change.mutate({ id: renaming.id, name }, { onSuccess: () => setRenaming(null), onError: failed })
        }
      />
    </Screen>
  );
}

function RenameSheet({
  open,
  words: m,
  onClose,
  onSave,
}: {
  open: { id: string; name: string } | null;
  words: ReturnType<typeof homeDashboardWords>['manage'];
  onClose: () => void;
  onSave: (name: string) => void;
}) {
  const [name, setName] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  if (open && shown !== open.id) {
    setShown(open.id);
    setName(open.name);
  }
  const ok = name.trim().length > 0 && name.trim().length <= 80;
  return (
    <Sheet visible={open !== null} onClose={onClose} label={fill(m.renameTitle, { name: open?.name ?? '' })}>
      <View style={{ padding: 20, gap: 16 }}>
        <Text size={18} weight={700}>
          {fill(m.renameTitle, { name: open?.name ?? '' })}
        </Text>
        <FormField label={m.name} value={name} onChangeText={setName} maxLength={80} autoFocus />
        <View style={{ flexDirection: 'row', gap: 8 }}>
          <Button label={m.cancel} variant="secondary" onPress={onClose} style={{ flex: 1 }} />
          <Button label={m.save} disabled={!ok} onPress={() => onSave(name.trim())} style={{ flex: 1 }} />
        </View>
      </View>
    </Sheet>
  );
}
