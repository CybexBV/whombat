/**
 * The move from Home Assistant in a Home box's Settings on the phone, for owners and admins: the Home Assistant it moves
 * from and where the move stands, each with the way into the move. Apart from the card on Home, so Home's screens don't
 * load Settings' cards.
 */
import { homeSetupWords } from '@whombat/client/home-box';
import {
  homeClearImportMayRun,
  homeClearImportSpoken,
  homeMigrateHaRow,
  homeMigrateSettingsRow,
  homeMigrateWords,
  homeMoveInSpoken,
  homeMoveInWords,
} from '@whombat/client/home-box-app';
import { useHomeAssistantConnection, useHomeMigration } from '@whombat/client/home-box-app/react';
import { type ReactNode, useMemo } from 'react';
import { View } from 'react-native';
import { useI18n, useMobileT } from '../i18n';
import { Card } from '../managed/ui';
import { useAppNavigation } from '../navigation/hooks';
import { HomeSmallButton } from '../screens/homeBox/parts';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import type { HomeBoxHere } from './here';
import { MoveChip, SplitText, useMayMigrate } from './migrateParts';

/** A row of Settings' card: its title and words at the left, its button at the right. */
function SettingsRow({
  title,
  children,
  action,
  first = false,
  testID,
}: {
  title: string;
  children: ReactNode;
  action: ReactNode;
  first?: boolean;
  testID?: string;
}) {
  const theme = useTheme();
  return (
    <View
      testID={testID}
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        gap: 12,
        paddingHorizontal: 16,
        paddingVertical: 13,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      <View style={{ flex: 1, gap: 4 }}>
        <Text size={14} weight={600} accessibilityRole="header">
          {title}
        </Text>
        {children}
      </View>
      {action}
    </View>
  );
}

/**
 * Settings' rows for owners and admins, after Control: the Home Assistant the Home box moves from (Change picks
 * another, through the move's first step, never while Home runs part of the home), where the move stands, with the
 * way back into it, and Bring in from Home Assistant (also at the end of Rooms), to read it again at any time.
 */
export function HomeMigrateSettingsRows({
  here,
  back,
  first = false,
  card = false,
}: {
  here: HomeBoxHere;
  /** What the wizard's back says: Settings' own title. */
  back: string;
  first?: boolean;
  /** In a card of their own (an admin's Settings, which has no Control card to share). */
  card?: boolean;
}) {
  const { rawLocale } = useI18n();
  const theme = useTheme();
  const navigation = useAppNavigation();
  const w = useMemo(() => homeMigrateWords(rawLocale), [rawLocale]);
  const can = useMayMigrate(here);
  const { t } = useMobileT();
  const scoreless = here.state.phase === 'open' && homeMoveInSpoken(here.state.api);
  const migration = useHomeMigration(here.app, can);
  const conn = useHomeAssistantConnection(here.app, can);
  if (!can || !migration.data) return null;
  const o = { locale: rawLocale };
  const bringIn = homeSetupWords(rawLocale).bringIn;
  const ha = homeMigrateHaRow(migration.data, conn.data ?? null, here.name, o);
  const scored = homeMigrateSettingsRow(migration.data, {
    ...o,
    matched: scoreless ? null : (migration.data.shadow?.today?.matched ?? null),
  });
  // At 2.22 Shadow counts no good days: where it stands, and that Take over waits on nobody.
  const row =
    scoreless && migration.data.state === 'shadow'
      ? { ...scored, strong: t('homeMoveIn.move.rowShadow') }
      : scoreless && migration.data.state === 'not_started'
        ? { ...scored, text: t('homeMoveIn.move.startLine') }
        : scored;
  const started = migration.data.state !== 'not_started';
  // The owner's alone, even before the move starts again: an import may outlive the move's progress.
  const clearable =
    here.state.phase === 'open' && homeClearImportSpoken(here.state.api) && homeClearImportMayRun(here.role);
  const open = (extra: { take?: true; pick?: true; show?: 'restart' | 'clear' }) =>
    navigation.navigate('HomeBoxMigrate', { box: here.box, back, ...extra });
  const rows = (
    <>
      <SettingsRow
        first={first || card}
        title={ha.title}
        testID="home-migrate-ha-row"
        action={
          <HomeSmallButton
            label={ha.text ? w.change : w.start}
            accessibilityLabel={`${ha.text ? w.change : w.start}: ${ha.title}`}
            // Home runs part of the home: Hand back must reach the Home Assistant it took over from.
            disabled={ha.changeWaits !== null}
            onPress={() => open(ha.text && started ? { pick: true } : {})}
          />
        }
      >
        {ha.text ? (
          <SplitText s={ha.text} size={13.5} color={theme.colors.ink2} lh={1.5} />
        ) : (
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {ha.none ?? ''}
          </Text>
        )}
        {ha.state ? <MoveChip tone={ha.state.tone} text={ha.state.text} /> : null}
        {ha.changeWaits ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {ha.changeWaits}
          </Text>
        ) : null}
      </SettingsRow>
      <SettingsRow
        title={row.title}
        testID={`home-migrate-row-${migration.data.state}`}
        action={
          <HomeSmallButton
            label={row.action === 'start' ? w.start : row.action === 'take' ? w.takeOver.take : w.open}
            accessibilityLabel={`${row.action === 'start' ? w.start : row.action === 'take' ? w.takeOver.take : w.open}: ${row.title}`}
            onPress={() => open(row.action === 'take' ? { take: true } : {})}
          />
        }
      >
        {row.strong || row.text ? (
          <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
            {row.strong ? (
              <Text size={13.5} lh={1.5} weight={600} color={theme.colors.ink}>
                {row.strong}
              </Text>
            ) : null}
            {row.strong && row.text ? ' ' : null}
            {row.text ?? null}
          </Text>
        ) : null}
        {row.note ? (
          <Text size={12.5} lh={1.4} color={theme.colors.mut}>
            {row.note}
          </Text>
        ) : null}
        {started && scoreless ? (
          <HomeSmallButton
            label={homeMoveInWords(rawLocale).restart.label}
            onPress={() => open({ show: 'restart' })}
          />
        ) : null}
        {clearable ? (
          <HomeSmallButton
            label={homeMoveInWords(rawLocale).clear.label}
            onPress={() => open({ show: 'clear' })}
          />
        ) : null}
      </SettingsRow>
      <SettingsRow
        title={bringIn.menu}
        testID="home-migrate-bring-in-row"
        action={
          <HomeSmallButton
            label={w.open}
            accessibilityLabel={`${w.open}: ${bringIn.menu}`}
            onPress={() => navigation.navigate('HomeBringIn', { back, homeBox: here.box })}
          />
        }
      >
        <Text size={13.5} lh={1.5} color={theme.colors.ink2}>
          {conn.data && !conn.data.connection ? bringIn.fromHaBoxNone : bringIn.fromHaBoxLine}
        </Text>
      </SettingsRow>
    </>
  );
  return card ? <Card>{rows}</Card> : rows;
}
