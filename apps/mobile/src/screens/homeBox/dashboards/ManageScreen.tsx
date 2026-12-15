/**
 * Manage dashboards in the phone app: every dashboard this person may see, their start marked “Your start”, Make it
 * my start, Open, and ⋯ (Rename, Edit, Share with everyone or Only me, Delete) for who may change it; New dashboard;
 * Bring one in for owners and admins. Bring in: Home Assistant's dashboards to pick from, the name and who sees it,
 * then what Home copied, what stayed behind and why, and the way on to Home's AI for the rest.
 */

import type { NativeStackScreenProps } from '@react-navigation/native-stack';
import {
  type DashboardsBringInOutput,
  dashDraftNew,
  dashDraftSave,
  dashFullText,
  dashManageRows,
  type HaDashboard,
  homeAppError,
  homeDashboardWords,
} from '@whombat/client/home-box-app';
import {
  useHomeDashboardBringIn,
  useHomeDashboardChange,
  useHomeDashboardDelete,
  useHomeDashboardSave,
  useHomeDashboardStart,
  useHomeDashboards,
  useHomeHaDashboards,
  useHomePeople,
} from '@whombat/client/home-box-app/react';
import { formatLocaleOf } from '@whombat/core/i18n';
import LayoutDashboard from 'lucide-react-native/icons/layout-dashboard';
import { useState } from 'react';
import { Alert, ScrollView, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { showToast } from '../../../data/toast';
import type { HomeBoxHere } from '../../../homeBoxApp/here';
import { HaMark } from '../../../homeBoxApp/migrateParts';
import type { RootStackParamList } from '../../../navigation/routes';
import { Text } from '../../../theme/Text';
import { useTheme } from '../../../theme/theme';
import { FormField } from '../../../ui/formField';
import { tint } from '../../../ui/glanceColors';
import { BackBar, Screen } from '../../../ui/headers';
import { Check, Ellipsis, Info, Plus, Sparkles, Star } from '../../../ui/icons';
import { Button } from '../../../ui/primitives';
import { Sheet } from '../../../ui/sheet';
import { Touchable } from '../../../ui/Touchable';
import { useHomeOptions } from '../parts';
import { Aic, DASH_SIDE, DashCard, DashMenu, DashQuiet } from './parts';

type Nav = NativeStackScreenProps<RootStackParamList, 'HomeBox'>['navigation'];

const fill = (text: string, vars: Record<string, string | number>) =>
  text.replace(/\{(\w+)\}/g, (all, key: string) => (key in vars ? String(vars[key]) : all));

function PageTitle({ children }: { children: string }) {
  return (
    <Text size={28} weight={700} tracking={-0.02} accessibilityRole="header" style={{ marginTop: 4 }}>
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
  const create = () =>
    save.mutate(dashDraftSave(dashDraftNew(m.newName, w.edit.firstPage, false, api)), {
      onSuccess: (d) => edit(d.id),
      onError: failed,
    });
  const askDelete = (id: string, name: string) =>
    Alert.alert(fill(m.deleteTitle, { name }), m.deleteText, [
      { text: m.deleteKeep, style: 'cancel' },
      { text: m.deleteYes, style: 'destructive', onPress: () => del.mutate(id, { onError: failed }) },
    ]);

  return (
    <Screen>
      <BackBar label={back ?? w.top.home} onPress={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 28 + insets.bottom, gap: 12 }}>
        <PageTitle>{m.title}</PageTitle>
        <View style={{ flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
          {admin ? (
            <Button
              label={m.bringIn}
              variant="secondary"
              onPress={() => navigation.push('HomeBoxDashboardBringIn', { box: here.box, back: m.title })}
            />
          ) : null}
          <Button label={m.new} icon={Plus} onPress={create} busy={save.isPending} />
        </View>
        <Text size={14.5} color={theme.colors.ink2}>
          {m.sub}
        </Text>
        <DashCard>
          {rows.length === 0 && list.data ? <DashQuiet text={m.empty} /> : null}
          {rows.map((r, i) => (
            <View
              key={r.id}
              style={{
                flexDirection: 'row',
                gap: 14,
                padding: 16,
                borderTopWidth: i === 0 ? 0 : 1,
                borderTopColor: theme.colors.line,
              }}
            >
              <Aic icon={LayoutDashboard} size={34} off />
              <View style={{ flex: 1, minWidth: 0, gap: 4 }}>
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
                      <Star size={13} color={theme.colors.okText} />
                      <Text size={12.5} weight={600} color={theme.colors.okText}>
                        {m.yourStart}
                      </Text>
                    </View>
                  ) : null}
                </View>
                <Text size={13} color={theme.colors.mut}>
                  {r.meta}
                </Text>
                <View style={{ flexDirection: 'row', gap: 8, marginTop: 8, flexWrap: 'wrap' }}>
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
                                onPick: () =>
                                  change.mutate(
                                    { id: r.id, shared: !r.shared },
                                    { onError: failedAs(!r.shared) },
                                  ),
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
                        borderRadius: 12,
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
        </DashCard>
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

/* Bring in a dashboard -------------------------------------------------------------------------------------------- */

export function DashboardsBringInPage({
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
  const b = w.bringIn;
  const ha = useHomeHaDashboards(here.app);
  const bring = useHomeDashboardBringIn(here.app);
  // After it came in: offered as the person's own start, never made anyone's by itself.
  const mine = useHomeDashboards(here.app);
  const start = useHomeDashboardStart(here.app);
  const [picked, setPicked] = useState<string | null>(null);
  const [name, setName] = useState<string | null>(null);
  const [shared, setShared] = useState(true);
  const [done, setDone] = useState<{ out: DashboardsBringInOutput; from: HaDashboard } | null>(null);
  const list = ha.data?.dashboards ?? [];
  const chosen = list.find((d) => d.path === picked) ?? list.find((d) => !d.broughtIn) ?? list[0] ?? null;
  const shownName = name ?? chosen?.title ?? '';
  const day = (at: string) =>
    new Intl.DateTimeFormat(formatLocaleOf(o.locale), {
      day: 'numeric',
      month: 'long',
      ...(o.timeZone ? { timeZone: o.timeZone } : {}),
    }).format(new Date(at));

  const kicker = (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <HaMark size={14} />
      <Text size={11} weight={500} mono uppercase tracking={0.1} color={theme.colors.mut}>
        {b.kicker}
      </Text>
    </View>
  );

  if (done) {
    const { out, from } = done;
    const copied = Math.max(0, from.cards - out.notCopied.length);
    return (
      <Screen>
        <BackBar label={back ?? w.manage.title} onPress={() => navigation.goBack()} />
        <ScrollView
          contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 28 + insets.bottom, gap: 14 }}
        >
          {kicker}
          <PageTitle>{b.title}</PageTitle>
          <View
            accessibilityRole="summary"
            style={{
              flexDirection: 'row',
              gap: 12,
              padding: 14,
              borderRadius: 14,
              backgroundColor: tint(theme.colors.ok, 0.1),
              borderWidth: 1,
              borderColor: tint(theme.colors.ok, 0.35),
            }}
          >
            <Check size={18} color={theme.colors.okText} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text size={15} weight={600}>
                {fill(b.doneTitle, { name: out.dashboard.name })}
              </Text>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {b.doneText(out.dashboard.pages.length, { copied, cards: from.cards })}
              </Text>
            </View>
          </View>
          {out.notCopied.length > 0 ? (
            <DashCard>
              <View style={{ padding: 16, gap: 2 }}>
                <Text size={16} weight={700}>
                  {fill(b.notCopied, { n: out.notCopied.length })}
                </Text>
                <Text size={13} color={theme.colors.mut}>
                  {b.notCopiedSub}
                </Text>
              </View>
              {out.notCopied.map((n, i) => (
                <View
                  // biome-ignore lint/suspicious/noArrayIndexKey: one card may be left out twice for different reasons
                  key={`${n.what}-${i}`}
                  style={{
                    paddingHorizontal: 16,
                    paddingVertical: 11,
                    gap: 3,
                    borderTopWidth: 1,
                    borderTopColor: theme.colors.line,
                  }}
                >
                  <Text size={13} mono>
                    {n.what}
                  </Text>
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {b.why[n.why]}
                  </Text>
                </View>
              ))}
            </DashCard>
          ) : null}
          {out.notCopied.length > 0 ? (
            <DashCard style={{ padding: 16, gap: 10 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <Aic icon={Sparkles} size={36} color={theme.chart.chart4} />
                <Text size={15.5} weight={700} style={{ flex: 1 }}>
                  {b.aiTitle}
                </Text>
              </View>
              <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
                {b.aiText}
              </Text>
              <Button
                label={b.aiGo}
                icon={Sparkles}
                onPress={() =>
                  navigation.push('HomeBoxMigrate', { box: here.box, back: b.title, sort: true })
                }
              />
            </DashCard>
          ) : null}
          {mine.data?.start === out.dashboard.id ? (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, alignSelf: 'center' }}>
              <Star size={15} color={theme.colors.okText} />
              <Text size={14} weight={600} color={theme.colors.okText}>
                {w.manage.yourStart}
              </Text>
            </View>
          ) : mine.data ? (
            <Button
              label={w.manage.makeStart}
              variant="secondary"
              size="lg"
              disabled={start.isPending}
              onPress={() => start.mutate(out.dashboard.id, { onError: () => showToast(w.manage.failed) })}
            />
          ) : null}
          <Button
            label={b.open}
            size="lg"
            onPress={() =>
              navigation.replace('HomeBoxDashboard', {
                box: here.box,
                dashboard: out.dashboard.id,
                back: w.manage.title,
              })
            }
          />
        </ScrollView>
      </Screen>
    );
  }

  return (
    <Screen>
      <BackBar label={back ?? w.manage.title} onPress={() => navigation.goBack()} />
      <ScrollView contentContainerStyle={{ padding: DASH_SIDE, paddingBottom: 28 + insets.bottom, gap: 14 }}>
        {kicker}
        <PageTitle>{b.title}</PageTitle>
        <Text size={14.5} lh={1.45} color={theme.colors.ink2}>
          {b.lead}
        </Text>
        <DashCard>
          <Text size={16} weight={700} style={{ padding: 16, paddingBottom: 8 }}>
            {b.which}
          </Text>
          {ha.isError ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 16 }}>
              <Text size={14} color={theme.colors.bad}>
                {b.readFailed}
              </Text>
            </View>
          ) : list.length === 0 && ha.data ? (
            <View style={{ paddingHorizontal: 16, paddingBottom: 8 }}>
              <DashQuiet text={b.none} />
            </View>
          ) : (
            <View accessibilityRole="radiogroup" accessibilityLabel={b.which}>
              {list.map((d) => {
                const on = chosen?.path === d.path;
                return (
                  <Touchable
                    key={d.path}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: on }}
                    accessibilityLabel={d.title}
                    onPress={() => {
                      setPicked(d.path);
                      setName(null);
                    }}
                    feedback="wash"
                    style={{
                      flexDirection: 'row',
                      gap: 12,
                      paddingHorizontal: 16,
                      paddingVertical: 12,
                      borderTopWidth: 1,
                      borderTopColor: theme.colors.line,
                    }}
                  >
                    <View
                      style={{
                        marginTop: 2,
                        width: 20,
                        height: 20,
                        borderRadius: 10,
                        borderWidth: on ? 6 : 1.5,
                        borderColor: on ? theme.colors.btn : theme.colors.line2,
                      }}
                    />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text size={15} weight={600}>
                        {d.title}
                      </Text>
                      <Text size={12.5} color={theme.colors.mut}>
                        {b.views(d.views, { c: d.cards })}
                        {d.customCards > 0 ? ` · ${b.custom(d.customCards)}` : ''}
                        {' · '}
                        <Text size={12} mono color={theme.colors.mut}>
                          {d.path}
                          {d.path === 'lovelace' ? ` · ${b.default}` : ''}
                        </Text>
                      </Text>
                      {d.broughtIn ? (
                        <Text size={12.5} color={theme.colors.mut}>
                          {fill(b.already, { day: day(d.broughtIn) })}
                        </Text>
                      ) : null}
                    </View>
                  </Touchable>
                );
              })}
            </View>
          )}
        </DashCard>
        <FormField label={b.name} value={shownName} onChangeText={setName} maxLength={80} />
        <View style={{ gap: 6 }}>
          <Text size={13} weight={500} color={theme.colors.ink2}>
            {b.whoSees}
          </Text>
          <View
            accessibilityLabel={b.whoSees}
            style={{
              flexDirection: 'row',
              padding: 4,
              gap: 4,
              borderRadius: 12,
              backgroundColor: theme.colors.sf2,
            }}
          >
            {[
              { on: shared, label: b.everyone, pick: () => setShared(true) },
              { on: !shared, label: b.onlyMe, pick: () => setShared(false) },
            ].map((x) => (
              <Touchable
                key={x.label}
                accessibilityRole="button"
                accessibilityState={{ selected: x.on }}
                onPress={x.pick}
                feedback="wash"
                ringRadius={9}
                style={{
                  flex: 1,
                  height: 44,
                  alignItems: 'center',
                  justifyContent: 'center',
                  borderRadius: 9,
                  backgroundColor: x.on ? theme.colors.sf : 'transparent',
                }}
              >
                <Text size={14} weight={x.on ? 600 : 500}>
                  {x.label}
                </Text>
              </Touchable>
            ))}
          </View>
        </View>
        <Text size={13} color={theme.colors.mut}>
          {b.note}
        </Text>
        {bring.isError ? (
          <Text size={14} color={theme.colors.bad}>
            {homeAppError(bring.error)?.code === 'full'
              ? dashFullText(shared, here.state.phase === 'open' ? here.state.api : null, o)
              : w.manage.failed}
          </Text>
        ) : null}
        <Button
          label={bring.isPending ? b.going : b.go}
          size="lg"
          disabled={!chosen || bring.isPending || !shownName.trim()}
          onPress={() =>
            chosen &&
            bring.mutate(
              { dashboard: chosen.path, name: shownName.trim(), shared },
              { onSuccess: (out) => setDone({ out, from: chosen }) },
            )
          }
        />
        <Button label={b.cancel} variant="quiet" onPress={() => navigation.goBack()} />
      </ScrollView>
    </Screen>
  );
}
