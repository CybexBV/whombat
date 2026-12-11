/**
 * The Settings tab (docs/decisions/settings-pages.md): one list of pages under four headings, the same as the web's —
 * You, the assistant by its name, Connected and This Whombat — each page a row with its icon, its name and one line on
 * what it holds (or how it is: the AI sign-in, the connections, the Whombat's update and backups, the
 * screens), opening its page. Above them a newer app (`UpdateCard`), “Search settings”, which filters the rows as you
 * type (old names too), and what needs you, one row each, opening the page that fixes it. This Whombat's state is read
 * here: while it loads or can't be read a card says so and every row keeps working. Sign out and Switch Whombat at the
 * end (none in the demo). Pulling the page down reads it again and asks for a newer app.
 */

import { useIsFocused } from '@react-navigation/native';
import { useQueryClient } from '@tanstack/react-query';
import { matchSettingsPages, settingsListWords, settingsPageWords } from '@whombat/client';
import { accountPageWords } from '@whombat/client/managed';
import { useEffect, useMemo, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { PersonAvatar, WhombatAvatar } from '../avatars/Avatars';
import { useBurrow } from '../data/BurrowProvider';
import { searchCopy } from '../data/search';
import { useTheAgentHere } from '../data/useAgent';
import { useI18n } from '../i18n';
import { useManaged } from '../managed/context';
import { managedCopy } from '../managed/copy';
import { usePhoneFrame } from '../managed/phoneFrame';
import { dotColor } from '../managed/ui';
import { useUpdateCheck } from '../managed/useAppUpdate';
import { useAppNavigation } from '../navigation/hooks';
import { useBeside } from '../navigation/panes';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { Screen } from '../ui/headers';
import { Search, Settings as SettingsIcon, User, X } from '../ui/icons';
import { KeyboardAvoidingView } from '../ui/keyboard';
import { PLACE_SIDE, PlaceCard, PlaceRow, PlaceSection, PlaceState } from '../ui/place';
import { SHELL_TARGET } from '../ui/places';
import { Button, ThemedRefreshControl } from '../ui/primitives';
import { useBottomRoom } from '../ui/screenBottom';
import { Touchable } from '../ui/Touchable';
import { TabTop } from '../ui/topRow';
import { PAGE_ICONS } from './pageIcons';
import { pageOfRoute, pageRoute, type SettingsListRow, settingsListSections } from './pages';
import { UpdateCard } from './UpdateCard';
import { useSettingsList } from './useSettingsFacts';
import { useSignOut } from './useSignOut';
import { WhombatsSheet } from './WhombatsSheet';

export function SettingsScreen() {
  const { rawLocale, tClient } = useI18n();
  const managedCopyHere = managedCopy(rawLocale);
  const words = settingsListWords(rawLocale);
  const theme = useTheme();
  const navigation = useAppNavigation();
  const { bootstrap } = useBurrow();
  const managed = useManaged();
  const beside = useBeside();
  const agent = useTheAgentHere();
  const agentName = agent?.name ?? '';
  const list = useSettingsList();
  const [switching, setSwitching] = useState(false);
  const signOut = useSignOut(managed ? () => managed.signOut() : null, rawLocale);
  // Your passkey, Whombat Link and signing out: the person's, on the Account screen.
  const account = usePhoneFrame()?.account ?? null;
  const accountWords = accountPageWords(rawLocale).screen;
  const [query, setQuery] = useState('');
  const input = useRef<TextInput>(null);

  // A search keeps only the pages it matches, by their names, lines and older names (“about”, “advanced”).
  const shown = useMemo(() => {
    const pageWords = settingsPageWords(agentName, rawLocale);
    const hits = new Set(
      matchSettingsPages(
        list.rows.map((r) => r.page),
        pageWords,
        query,
      ),
    );
    return settingsListSections(
      list.rows.filter((r) => hits.has(r.page)),
      agentName,
      rawLocale,
    );
  }, [list.rows, query, agentName, rawLocale]);
  const searching = query.trim() !== '';
  const besidePage = beside ? pageOfRoute(beside.name, beside.params as object | undefined) : null;

  // Back on the tab: the lines are read again (a backup set up on its page).
  const focused = useIsFocused();
  const qc = useQueryClient();
  useEffect(() => {
    if (focused) void qc.invalidateQueries({ queryKey: ['settings'] });
  }, [focused, qc]);
  const updateCheck = useUpdateCheck(managed?.updates, focused);
  // On an iPhone the list runs on under iOS's tab bar and ends above it.
  const bottomRoom = useBottomRoom();
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    await Promise.all([qc.invalidateQueries({ queryKey: ['settings'] }), updateCheck?.checkNow()]).catch(
      () => {},
    );
    setRefreshing(false);
  };
  const open = (row: Pick<SettingsListRow, 'page'>) =>
    (navigation.navigate as (name: string) => void)(pageRoute(row.page));
  const field = textMetrics({ size: 16, family: 'sans', lineHeight: 1.3 });

  return (
    <Screen>
      <TabTop title={words.title} />
      {/* The search field and the rows it finds stay clear of the keyboard. */}
      <KeyboardAvoidingView style={{ flex: 1 }}>
        <ScrollView
          style={{ flex: 1 }}
          contentContainerStyle={{
            paddingHorizontal: PLACE_SIDE,
            paddingTop: 14,
            paddingBottom: 24 + bottomRoom,
            gap: 22,
          }}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          showsVerticalScrollIndicator={false}
          refreshControl={<ThemedRefreshControl refreshing={refreshing} onRefresh={() => void refresh()} />}
        >
          <View
            style={{
              minHeight: 52,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingLeft: 14,
              paddingRight: 4,
              borderRadius: 14,
              borderWidth: 1,
              borderColor: theme.colors.line2,
              backgroundColor: theme.colors.sf,
            }}
          >
            <Search size={20} color={theme.colors.ink2} strokeWidth={1.75} />
            <TextInput
              ref={input}
              value={query}
              onChangeText={setQuery}
              placeholder={words.search}
              accessibilityLabel={words.search}
              placeholderTextColor={theme.colors.placeholder}
              selectionColor={theme.colors.brand}
              cursorColor={theme.colors.ink}
              returnKeyType="search"
              autoCorrect={false}
              autoCapitalize="none"
              style={{
                flex: 1,
                minHeight: SHELL_TARGET,
                paddingVertical: 10,
                color: theme.colors.ink,
                fontFamily: field.fontFamily,
                fontSize: field.fontSize,
                includeFontPadding: false,
              }}
            />
            {query ? (
              <Touchable
                onPress={() => {
                  setQuery('');
                  input.current?.focus();
                }}
                feedback="wash"
                ringRadius={SHELL_TARGET / 2}
                accessibilityRole="button"
                accessibilityLabel={searchCopy(rawLocale).clear}
                style={{
                  width: SHELL_TARGET,
                  height: SHELL_TARGET,
                  borderRadius: SHELL_TARGET / 2,
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <X size={18} color={theme.colors.ink2} strokeWidth={1.75} />
              </Touchable>
            ) : null}
          </View>

          {searching ? null : <UpdateCard />}

          {/* What needs you, worst first, each opening the page that fixes it. */}
          {!searching && list.needs.length > 0 ? (
            <PlaceCard>
              {list.needs.map((need, i) => (
                <PlaceRow
                  key={need.key}
                  first={i === 0}
                  mark={
                    <View
                      style={{
                        width: 10,
                        height: 10,
                        borderRadius: 5,
                        backgroundColor: dotColor(theme, need.dot),
                      }}
                    />
                  }
                  title={need.title}
                  line={need.line}
                  label={need.label}
                  selected={besidePage === need.page}
                  onPress={() => open(need)}
                />
              ))}
            </PlaceCard>
          ) : null}

          {/* This Whombat's state is read here; while it loads or can't be read, every row still works. */}
          {searching ? null : list.whombat === null ? (
            <PlaceState
              kind="failed"
              icon={SettingsIcon}
              title={tClient('settings.failedTitle')}
              line={tClient('settings.failedLine')}
              retryLabel={tClient('settings.retry')}
              onRetry={() => void qc.invalidateQueries({ queryKey: ['settings'] })}
            />
          ) : list.whombat === undefined ? (
            <PlaceState kind="loading" icon={SettingsIcon} title={tClient('settings.loading')} />
          ) : null}

          {shown.map((section) => (
            <PlaceSection key={section.heading} title={section.title}>
              <PlaceCard>
                {section.rows.map((row, i) => (
                  <PlaceRow
                    key={row.page}
                    first={i === 0}
                    icon={
                      row.page === 'assistant' || row.page === 'profile' ? undefined : PAGE_ICONS[row.page]
                    }
                    mark={
                      row.page === 'assistant' ? (
                        <WhombatAvatar size={28} />
                      ) : row.page === 'profile' ? (
                        <PersonAvatar person={bootstrap.me} size={28} />
                      ) : undefined
                    }
                    title={row.title}
                    line={row.line}
                    bad={row.tone === 'bad'}
                    warn={row.tone === 'warn'}
                    label={row.label}
                    selected={besidePage === row.page}
                    onPress={() => open(row)}
                  />
                ))}
              </PlaceCard>
            </PlaceSection>
          ))}
          {searching && shown.length === 0 ? (
            <Text size={15} lh={1.5} color={theme.colors.ink2} accessibilityLiveRegion="polite">
              {words.noMatch(query.trim())}
            </Text>
          ) : null}

          {/* Which Whombat this phone talks to: its sheet lists the organization's Whombats, or on a community box the
            ones this phone joined. The demo world has nothing to sign out of or switch. */}
          {managed && !searching ? (
            <>
              {account ? (
                <PlaceCard>
                  <PlaceRow
                    first
                    icon={User}
                    title={accountWords.row}
                    line={accountWords.rowMeta}
                    label={accountWords.row}
                    onPress={() => navigation.navigate('Account')}
                  />
                </PlaceCard>
              ) : null}
              <Button
                label={tClient('managed.appliances.signOut')}
                variant="secondary"
                size="lg"
                busy={signOut.busy}
                onPress={signOut.ask}
              />
              <Button
                label={managedCopyHere.whombat.switch}
                variant="quiet"
                onPress={() => setSwitching(true)}
              />
            </>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
      {managed ? <WhombatsSheet visible={switching} onClose={() => setSwitching(false)} /> : null}
    </Screen>
  );
}
