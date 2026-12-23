/**
 * Learning devices, from Found on your network or the Home box's Settings. From Home API 2.21 it also lists the
 * connectors built for this home, with their versions, a repair and putting back a version that worked.
 */
import { homeBoxWords } from '@whombat/client/home-box';
import { useHomeOverview } from '@whombat/client/home-box/react';
import {
  calledWords,
  type DiscoveredDevice,
  type HomeTeaching,
  homeBrandLabel,
  type TeachingAction,
  type TeachingPanel,
} from '@whombat/client/home-box-app';
import { useHomeTeaching } from '@whombat/client/home-box-app/react';
import { useState } from 'react';
import { Switch, View } from 'react-native';
import type { HomeBoxHere } from '../../homeBoxApp/here';
import { useI18n, useMobileT } from '../../i18n';
import { openSignInPage } from '../../managed/openSignInPage';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { FormField, FormMessage } from '../../ui/formField';
import {
  Check,
  ChevronRight,
  CircleAlert,
  ExternalLink,
  History,
  Info,
  KeyRound,
  type LucideIcon,
  Minus,
  Plug,
  Plus,
  ShieldCheck,
  Sparkles,
} from '../../ui/icons';
import { Button } from '../../ui/primitives';
import { Sheet, SheetScrollView } from '../../ui/sheet';
import { switchColors } from '../../ui/switchColors';
import { Touchable } from '../../ui/Touchable';

import { HomeBrandMark } from './HomeBrandMark';
import { HomeCard, HomeCardHead, HomeIconTile, HomeRow, HomeSmallButton } from './parts';
import { RoomChoice } from './RoomChoice';

function LearningRow({ teaching }: { teaching: HomeTeaching }) {
  const theme = useTheme();
  const { settings, hint, busy } = teaching;
  return (
    <HomeCard>
      <Touchable
        accessibilityRole="button"
        accessibilityLabel={settings.label}
        accessibilityHint={hint}
        disabled={busy || settings.disabled}
        feedback="wash"
        onPress={settings.run}
      >
        <HomeCardHead
          icon={Sparkles}
          title={settings.label}
          sub={hint}
          right={<ChevronRight size={17} color={theme.colors.mut} />}
        />
      </Touchable>
    </HomeCard>
  );
}

export function HomeLearningSettings({ here }: { here: HomeBoxHere }) {
  const { rawLocale } = useI18n();
  const teaching = useHomeTeaching(here.app, here.state, rawLocale);
  if (!teaching) return null;
  const { panel, close, busy } = teaching;
  return (
    <>
      <LearningRow teaching={teaching} />
      <Sheet
        visible={!!panel}
        label={panel?.title ?? teaching.settings.label}
        onClose={teaching.exit?.run ?? close.run}
        dismissible={!busy && !close.disabled}
        maxHeight="92%"
      >
        {panel ? (
          <SheetScrollView
            key={`${panel.kind}-${panel.key}`}
            contentContainerStyle={{ padding: 16, gap: 14, paddingBottom: 28 }}
          >
            <HomeTeachingPanel here={here} teaching={teaching} panel={panel} />
          </SheetScrollView>
        ) : null}
      </Sheet>
    </>
  );
}

export function HomeTeachingEntry({
  teaching,
  items,
}: {
  teaching: HomeTeaching;
  items: readonly DiscoveredDevice[];
}) {
  const theme = useTheme();
  const { current, busy, teach } = teaching;
  return (
    <>
      {current ? <Action action={current} busy={busy} /> : null}
      <LearningRow teaching={teaching} />
      {items.length > 0 ? (
        <HomeCard>
          {items.map((item, index) => (
            <View
              key={item.id}
              style={{
                gap: 8,
                paddingVertical: 12,
                paddingHorizontal: 16,
                borderTopColor: theme.colors.line,
                borderTopWidth: index ? 1 : 0,
              }}
            >
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                <HomeBrandMark brand={item.brand} kind={item.deviceKind} called={calledWords([item])} tile />
                <View style={{ flex: 1 }}>
                  <Text size={14.5} weight={600}>
                    {item.name}
                  </Text>
                  <Text size={13} lh={1.4} color={theme.colors.mut}>
                    {[homeBrandLabel(item.brand, item.maker), item.via === 'usb' ? null : item.address]
                      .filter(Boolean)
                      .join(' · ')}
                  </Text>
                </View>
              </View>
              <Button
                wrap
                label={teach}
                accessibilityLabel={`${teach}, ${item.name}`}
                disabled={busy}
                style={{ alignSelf: 'flex-end' }}
                onPress={() => teaching.ask(item)}
              />
            </View>
          ))}
        </HomeCard>
      ) : null}
    </>
  );
}

function Action({ action, busy }: { action: TeachingAction; busy: boolean }) {
  return (
    <Button
      wrap
      variant="secondary"
      label={action.label}
      accessibilityLabel={action.spoken}
      onPress={action.run}
      disabled={busy || action.disabled}
    />
  );
}

type Group = NonNullable<TeachingPanel['groups']>[number];
type Row = Group['rows'][number];

/** A row with a command (Put back) or a repair's change (+ new, − gone); plain rows are the section's own. */
function PanelRow({ row, first, busy }: { row: Row; first: boolean; busy: boolean }) {
  const theme = useTheme();
  if (row.open || (!row.action && !row.tone))
    return (
      <HomeRow
        plainName={!row.open}
        first={first}
        name={row.label}
        note={row.note}
        noteWarn={row.tone === 'warn'}
        value={row.value}
        label={[row.label, row.value, row.note].filter(Boolean).join(', ')}
        onPress={row.open && !busy ? row.open : undefined}
      />
    );
  const Mark = row.tone === 'new' ? Plus : row.tone === 'gone' ? Minus : null;
  return (
    <View
      style={{
        flexDirection: 'row',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
        minHeight: 56,
        paddingVertical: 10,
        paddingHorizontal: 16,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View
        accessible
        accessibilityLabel={[row.label, row.value, row.note].filter(Boolean).join(', ')}
        style={{ flex: 1, minWidth: 160, flexDirection: 'row', alignItems: 'center', gap: 10 }}
      >
        {Mark ? <Mark size={15} color={theme.colors.mut} /> : null}
        <View style={{ flex: 1, minWidth: 0, gap: 1 }}>
          <Text size={14.5} weight={500} lh={1.35}>
            {row.label}
          </Text>
          {row.note ? (
            <Text size={13} lh={1.4} color={row.tone === 'warn' ? theme.colors.warnText : theme.colors.mut}>
              {row.note}
            </Text>
          ) : null}
        </View>
        {row.value ? (
          <Text size={14} weight={500} mono style={{ textAlign: 'right', flexShrink: 1, maxWidth: '45%' }}>
            {row.value}
          </Text>
        ) : null}
      </View>
      {row.action ? (
        <HomeSmallButton
          label={row.action.label}
          accessibilityLabel={row.action.spoken}
          disabled={busy || row.action.disabled}
          onPress={row.action.run}
        />
      ) : null}
    </View>
  );
}

/** The tick before a repair or a restore: a real checkbox, 44 tall, read out with its state. */
function Understand({
  text,
  on,
  onChange,
  disabled,
}: {
  text: string;
  on: boolean;
  onChange: (on: boolean) => void;
  disabled: boolean;
}) {
  const theme = useTheme();
  return (
    <Touchable
      accessibilityRole="checkbox"
      accessibilityLabel={text}
      accessibilityState={{ checked: on, disabled }}
      disabled={disabled}
      feedback="wash"
      ringRadius={10}
      onPress={() => onChange(!on)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 44, paddingVertical: 6 }}
    >
      <View
        style={{
          width: 22,
          height: 22,
          borderRadius: 6,
          borderWidth: 1.5,
          borderColor: on ? theme.colors.btn : theme.colors.line2,
          backgroundColor: on ? theme.colors.btn : 'transparent',
          alignItems: 'center',
          justifyContent: 'center',
        }}
      >
        {on ? <Check size={15} color={theme.colors.btnfg} strokeWidth={2.5} /> : null}
      </View>
      <Text size={14} lh={1.45} style={{ flex: 1 }}>
        {text}
      </Text>
    </Touchable>
  );
}

function LearningControls({
  settings,
  busy,
  inline,
}: {
  settings: NonNullable<TeachingPanel['settings']>;
  busy: boolean;
  inline: boolean;
}) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { readings } = homeBoxWords(rawLocale);
  return (
    <HomeCard>
      {inline ? <HomeCardHead title={settings.title} /> : null}
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          paddingHorizontal: 16,
          gap: 12,
          paddingTop: inline ? 0 : 14,
          paddingBottom: 12,
        }}
      >
        <View style={{ flex: 1, gap: 3 }}>
          <Text size={14.5} weight={600}>
            {settings.learning}
          </Text>
          <Text size={13} lh={1.45} color={theme.colors.mut}>
            {settings.hint}
          </Text>
        </View>
        {settings.toggle ? (
          <Switch
            value={settings.on}
            onValueChange={settings.toggle}
            accessibilityLabel={settings.learning}
            disabled={busy}
            {...switchColors(theme, settings.on)}
            style={{ minHeight: 44 }}
          />
        ) : (
          <Text
            size={13}
            weight={500}
            color={theme.colors.ink2}
            style={{
              borderRadius: 16,
              overflow: 'hidden',
              paddingHorizontal: 10,
              paddingVertical: 4,
              backgroundColor: theme.colors.sf2,
            }}
          >
            {settings.on ? readings.on : readings.off}
          </Text>
        )}
      </View>
      <View
        style={{
          gap: 6,
          paddingVertical: 12,
          paddingHorizontal: 16,
          borderTopColor: theme.colors.line,
          borderTopWidth: 1,
        }}
      >
        <Text size={14.5} weight={600}>
          {settings.ai}
        </Text>
        <Text size={13} lh={1.45} color={theme.colors.mut}>
          {settings.account}
        </Text>
        {settings.action ? <Action action={settings.action} busy={busy} /> : null}
      </View>
    </HomeCard>
  );
}

function Progress({ steps, failed }: { steps: NonNullable<TeachingPanel['steps']>; failed: boolean }) {
  const theme = useTheme();
  return (
    <HomeCard>
      <View accessibilityLiveRegion="polite">
        <HomeCardHead title={steps.label} />
      </View>
      <View style={{ paddingHorizontal: 16, paddingBottom: 10 }}>
        {steps.items.map((item, index) => {
          const selected = index === steps.current;
          const color = selected ? (failed ? theme.colors.warnText : theme.colors.brand) : theme.colors.mut;
          return (
            <View
              key={item}
              accessible
              accessibilityState={{ selected }}
              style={{
                flexDirection: 'row',
                alignItems: 'center',
                gap: 12,
                minHeight: 44,
                borderTopWidth: index ? 1 : 0,
                borderTopColor: theme.colors.line,
              }}
            >
              {index < steps.current ? (
                <Check size={24} color={theme.colors.okText} />
              ) : (
                <View
                  style={{
                    width: 24,
                    height: 24,
                    alignItems: 'center',
                    justifyContent: 'center',
                    borderRadius: 12,
                    borderWidth: selected ? 2 : 1,
                    borderColor: selected ? color : theme.colors.line2,
                  }}
                >
                  <Text size={12} mono color={color}>
                    {index + 1}
                  </Text>
                </View>
              )}
              <Text
                size={15}
                weight={selected ? 600 : 400}
                color={index > steps.current ? theme.colors.mut : theme.colors.ink}
                style={{ flex: 1 }}
              >
                {item}
              </Text>
            </View>
          );
        })}
      </View>
    </HomeCard>
  );
}

const panelIcons: Record<TeachingPanel['kind'], LucideIcon> = {
  ask: Sparkles,
  settings: Sparkles,
  running: Sparkles,
  signin: KeyRound,
  setup: Plug,
  ready: Check,
  done: Check,
  failed: CircleAlert,
  connector: History,
  repair: Sparkles,
  review: Check,
  permissions: ShieldCheck,
  restore: History,
  repaired: Check,
};

/** The scroll view is keyed by the panel. Every new step starts at the top with fresh fields. */
export function HomeTeachingPanel({
  teaching,
  here,
  panel,
}: {
  teaching: HomeTeaching;
  here: HomeBoxHere;
  panel: TeachingPanel;
}) {
  const theme = useTheme();
  const { t } = useMobileT();
  const { busy, close } = teaching;
  const { primary, link, fields, room, kind } = panel;
  const [values, setValues] = useState<Record<string, string>>(() =>
    Object.fromEntries((fields ?? []).map((field) => [field.key, field.secret ? '' : (field.initial ?? '')])),
  );
  const [roomId, setRoomId] = useState('');
  const [linkFailed, setLinkFailed] = useState(false);
  const [ticked, setTicked] = useState(false);
  const overview = useHomeOverview(here.api, !!room);
  const incomplete =
    (!!panel.understand && !ticked) ||
    fields?.some((field) => {
      const value = values[field.key] ?? '';
      if (field.optional) return false;
      return field.digits ? value.length !== field.digits || /[^0-9]/.test(value) : !value.trim();
    });
  // Cancel on the question, Not now and Done already take the person back.
  const hasClose = primary?.run === close.run || panel.secondary?.some((action) => action.run === close.run);
  const submit = () => {
    if (!primary || busy || primary.disabled || incomplete) return;
    primary.run({
      ...values,
      ...(roomId ? { room: roomId } : {}),
      ...(panel.understand ? { understood: 'yes' } : {}),
    });
    if (fields?.some((field) => field.secret)) {
      setValues(
        Object.fromEntries(fields.map((field) => [field.key, field.secret ? '' : (values[field.key] ?? '')])),
      );
    }
  };
  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 12 }}>
        <HomeIconTile icon={panelIcons[kind]} warn={kind === 'failed'} />
        <View style={{ flex: 1, gap: 4 }}>
          <Text
            size={20}
            weight={700}
            tracking={-0.01}
            accessibilityRole="header"
            accessibilityLiveRegion="polite"
          >
            {panel.title}
          </Text>
          {panel.subtitle ? (
            <Text size={13.5} lh={1.45} color={theme.colors.mut}>
              {panel.subtitle}
            </Text>
          ) : null}
        </View>
      </View>
      {panel.detail ? (
        <Text size={15} lh={1.5} color={theme.colors.ink2}>
          {panel.detail}
        </Text>
      ) : null}
      {panel.steps ? <Progress steps={panel.steps} failed={kind === 'failed'} /> : null}
      {panel.settings ? (
        <LearningControls settings={panel.settings} busy={busy} inline={kind !== 'settings'} />
      ) : null}
      {panel.groups?.map((group) => (
        <HomeCard key={group.title}>
          <HomeCardHead title={group.title} />
          {group.note ? (
            <Text
              size={13.5}
              lh={1.5}
              color={theme.colors.mut}
              style={{ paddingHorizontal: 16, paddingBottom: 14 }}
            >
              {group.note}
            </Text>
          ) : null}
          {group.rows.map((row, i) => (
            <PanelRow key={row.label} row={row} first={i === 0} busy={busy} />
          ))}
        </HomeCard>
      ))}
      {link ? (
        <Button
          wrap
          icon={ExternalLink}
          variant="secondary"
          label={link.label}
          disabled={busy}
          onPress={() => {
            setLinkFailed(false);
            void openSignInPage(link.url).catch(() => setLinkFailed(true));
          }}
        />
      ) : null}
      {linkFailed ? <FormMessage text={t('copy.copy.phone.errors.failed.text')} /> : null}
      {fields?.map((field) => (
        <FormField
          key={field.key}
          label={field.label}
          value={values[field.key] ?? ''}
          onChangeText={(text) => setValues((v) => ({ ...v, [field.key]: text }))}
          editable={!busy}
          secret={field.secret}
          mono={field.secret || !!field.digits || !!field.optional}
          autoCorrect={false}
          autoCapitalize="none"
          keyboardType={field.digits ? 'number-pad' : 'default'}
          maxLength={field.digits ?? field.maxLength ?? (kind === 'ready' ? 80 : 256)}
          hint={field.hint}
        />
      ))}
      {room ? (
        <RoomChoice
          rooms={(overview.data?.floors ?? []).flatMap((f) => f.rooms)}
          room={roomId}
          onRoom={setRoomId}
          label={room.label}
          none={room.none}
          disabled={busy}
        />
      ) : null}
      {panel.notice ? (
        <View
          style={{
            flexDirection: 'row',
            gap: 8,
            paddingTop: 12,
            borderTopWidth: 1,
            borderTopColor: theme.colors.line,
          }}
        >
          <Info size={15} color={theme.colors.mut} />
          <Text style={{ flex: 1 }} size={13} lh={1.45} color={theme.colors.mut}>
            {panel.notice}
          </Text>
        </View>
      ) : null}
      {panel.understand ? (
        <Understand
          text={panel.understand}
          on={ticked}
          onChange={setTicked}
          disabled={busy || !!primary?.disabled}
        />
      ) : null}
      <FormMessage text={panel.error} />
      <View style={{ gap: 8 }}>
        {primary ? (
          <Button
            wrap
            label={primary.label}
            onPress={submit}
            disabled={busy || primary.disabled || incomplete}
          />
        ) : null}
        {panel.secondary?.map((action) => (
          <Action key={action.label} action={action} busy={busy} />
        ))}
        {hasClose ? null : <Action action={close} busy={busy} />}
      </View>
    </>
  );
}
