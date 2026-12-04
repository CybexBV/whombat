/**
 * House settings → People for the household on the phone (docs/decisions/house-members.md): one row per member with
 * what they may do, the note about the assistant, and each member's page: their House permissions, the tiles their For
 * you starts with, and their access to the assistant (changed in Settings → People).
 */
import { membersWords } from '@whombat/client';
import {
  addHouseStartTile,
  formatHouseError,
  formatHouseMemberPermissions,
  formatHouseTechnicalName,
  HOUSE_PERMISSION_ORDER,
  type HouseForYouOptionKind,
  houseMembersWords,
  houseRefusal,
  houseStartOptions,
  houseStartTiles,
  houseTileRefKey,
  sameHouseMemberPermissions,
  setHouseMemberPermission,
} from '@whombat/client/house';
import { useHouseDevicesPages, useHouseOverview, useHousePermissionsSet } from '@whombat/client/house/react';
import { HOUSE_FOR_YOU_MAX, type HouseMemberPermissionRow, type HouseTileRef } from '@whombat/core';
import { interpolate } from '@whombat/core/i18n';
import { useState } from 'react';
import { Platform, Switch, TextInput, View } from 'react-native';
import { useI18n, useMobileT } from '../../i18n';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';
import { switchColors } from '../../ui/switchColors';
import { HouseSectionLabel } from './HouseIcons';
import { sameDraft, useUnsavedChanges } from './settingsGuard';

const KIND_WORD = {
  room: 'house.kindRoom',
  light: 'house.kindLight',
  switch: 'house.kindSwitch',
  cover: 'house.kindCover',
  climate: 'house.kindClimate',
  door: 'house.kindDoor',
  technical: 'house.kindTechnical',
} as const satisfies Record<HouseForYouOptionKind, string>;

/** A row of House settings: a name, a line under it and, at the end, one button. */
export function HouseRow({
  title,
  sub,
  first = false,
  lead,
  children,
}: {
  title: string;
  sub?: string | null;
  first?: boolean;
  /** Before the words: a maker's mark. */
  lead?: React.ReactNode;
  children?: React.ReactNode;
}) {
  const theme = useTheme();
  return (
    <View
      style={{
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'space-between',
        gap: 12,
        paddingVertical: 10,
        borderTopWidth: first ? 0 : 1,
        borderTopColor: theme.colors.line,
      }}
    >
      {lead}
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text size={15} weight={600}>
          {title}
        </Text>
        {sub ? (
          <Text size={12.5} color={theme.colors.mut}>
            {sub}
          </Text>
        ) : null}
      </View>
      {children}
    </View>
  );
}

/** The members' rows under People in House settings, and the note about the assistant below them. */
export function HouseMemberRows({
  members,
  assistantName,
  onOpen,
}: {
  members: readonly HouseMemberPermissionRow[];
  assistantName: string;
  onOpen: (principalId: string) => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  if (members.length === 0) return null;
  const w = houseMembersWords(locale);
  return (
    <>
      {members.map((m) => (
        <HouseRow
          key={m.principalId}
          title={m.name}
          sub={formatHouseMemberPermissions(m.permissions, locale)}
        >
          <Button
            label={t('house.forYouChange')}
            accessibilityLabel={`${t('house.forYouChange')}: ${m.name}`}
            variant="secondary"
            onPress={() => onOpen(m.principalId)}
          />
        </HouseRow>
      ))}
      <Text size={12.5} color={theme.colors.mut} style={{ paddingTop: 6 }}>
        {interpolate(w.note, { assistant: assistantName })}
      </Text>
    </>
  );
}

/** One member's House: what they may do, what their For you starts with, and their access to the assistant. */
export function HouseMemberPage({
  burrow,
  member,
  assistantName,
  onSaved,
  onError,
  onPeople,
}: {
  burrow: string;
  member: HouseMemberPermissionRow;
  assistantName: string;
  onSaved: (message: string) => void;
  onError: (message: string) => void;
  /** Opens Settings → People, where the member's access to the assistant changes. */
  onPeople: () => void;
}) {
  const { rawLocale } = useI18n();
  const locale = rawLocale ?? 'en';
  const { t } = useMobileT();
  const theme = useTheme();
  const w = houseMembersWords(locale);
  const mw = membersWords(locale);
  const save = useHousePermissionsSet(burrow);
  const overview = useHouseOverview({ params: { burrow } }).data;
  const [query, setQuery] = useState('');
  const [adding, setAdding] = useState(false);
  const devices = useHouseDevicesPages(burrow, 'all', query, { enabled: adding });
  const [permissions, setPermissions] = useState(member.permissions);
  const [picked, setPicked] = useState<HouseTileRef[]>(() => [...member.defaultForYou]);
  useUnsavedChanges(
    !sameDraft({ permissions, picked }, { permissions: member.permissions, picked: member.defaultForYou }),
  );

  const technicalWord = t('house.technical');
  const technicalName = (overview && formatHouseTechnicalName(overview, locale)) ?? technicalWord;
  const parts = overview ?? { groups: [], doors: null, technical: null };
  const tiles = houseStartTiles(picked, parts, devices.devices);
  const options = adding
    ? houseStartOptions(picked, parts, devices.devices, {
        query,
        technicalNames: [technicalName, technicalWord],
      })
    : [];
  const changed =
    !sameHouseMemberPermissions(permissions, member.permissions) ||
    picked.length !== member.defaultForYou.length ||
    picked.some((r, i) => {
      const before = member.defaultForYou[i];
      return !before || houseTileRefKey(r) !== houseTileRefKey(before);
    });
  const access = mw.access[member.access];
  const tileLabel = (name: string | null, kind: string) =>
    name ?? (kind === 'technical' ? technicalName : w.editor.forYouDevice);
  const kindLabel = (kind: string, where: string | null) =>
    [kind in KIND_WORD ? t(KIND_WORD[kind as HouseForYouOptionKind]) : null, where]
      .filter(Boolean)
      .join(' · ');
  const inputStyle = {
    minHeight: 44,
    paddingHorizontal: 12,
    borderRadius: 10,
    borderWidth: 1,
    borderColor: theme.colors.line2,
    backgroundColor: theme.colors.sf,
    color: theme.colors.ink,
    fontSize: 15,
  } as const;

  return (
    <View style={{ gap: 16 }}>
      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{interpolate(w.editor.title, { name: member.name })}</HouseSectionLabel>
        <View>
          {HOUSE_PERMISSION_ORDER.map((p, idx) => {
            const row = w.editor.rows[p];
            return (
              <HouseRow key={p} title={row.label} sub={row.hint} first={idx === 0}>
                <View style={{ minHeight: 44, justifyContent: 'center' }}>
                  <Switch
                    value={permissions[p]}
                    accessibilityLabel={row.label}
                    onValueChange={(on) => setPermissions((cur) => setHouseMemberPermission(cur, p, on))}
                    accessibilityRole="switch"
                    {...switchColors(theme, permissions[p])}
                    // iOS draws its switch at the top of a taller frame: the 44dp box around it centres it there.
                    style={Platform.OS === 'android' ? { minHeight: 44 } : undefined}
                  />
                </View>
              </HouseRow>
            );
          })}
        </View>
        {!permissions.see ? (
          <Text size={12.5} color={theme.colors.mut}>
            {w.editor.seeFirst}
          </Text>
        ) : null}
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>
          {`${w.editor.forYouTitle} · ${interpolate(w.editor.forYouCount, { count: picked.length, max: HOUSE_FOR_YOU_MAX })}`}
        </HouseSectionLabel>
        <View>
          {tiles.length === 0 ? (
            <Text size={14} color={theme.colors.mut}>
              {w.editor.forYouEmpty}
            </Text>
          ) : null}
          {tiles.map((tile, idx) => {
            const label = tileLabel(tile.name, tile.kind);
            return (
              <HouseRow key={tile.key} title={label} sub={kindLabel(tile.kind, tile.where)} first={idx === 0}>
                <Button
                  label={t('house.settings.remove')}
                  accessibilityLabel={interpolate(w.editor.forYouRemove, { name: label })}
                  variant="secondary"
                  onPress={() => setPicked((cur) => cur.filter((r) => houseTileRefKey(r) !== tile.key))}
                />
              </HouseRow>
            );
          })}
        </View>
        {adding ? (
          <View style={{ gap: 6 }}>
            <TextInput
              style={inputStyle}
              value={query}
              onChangeText={setQuery}
              placeholder={t('house.pick.search')}
              placeholderTextColor={theme.colors.mut}
              accessibilityLabel={t('house.pick.search')}
              autoCapitalize="none"
            />
            {options.length === 0 && !devices.isFetching ? (
              <Text size={14} color={theme.colors.mut}>
                {query.trim() ? t('house.pick.noMatch', { query: query.trim() }) : t('house.pick.empty')}
              </Text>
            ) : (
              options.map((opt, idx) => {
                const label = tileLabel(opt.name, opt.kind);
                return (
                  <HouseRow
                    key={opt.key}
                    title={label}
                    sub={kindLabel(opt.kind, opt.where)}
                    first={idx === 0}
                  >
                    <Button
                      label={w.editor.forYouPick}
                      accessibilityLabel={`${w.editor.forYouPick}: ${label}`}
                      variant="secondary"
                      disabled={picked.length >= HOUSE_FOR_YOU_MAX}
                      onPress={() => setPicked((cur) => addHouseStartTile(cur, opt.ref))}
                    />
                  </HouseRow>
                );
              })
            )}
            {devices.hasMore ? (
              <Button
                label={t('house.pick.more')}
                variant="secondary"
                disabled={devices.isFetching}
                onPress={devices.more}
              />
            ) : null}
          </View>
        ) : picked.length < HOUSE_FOR_YOU_MAX ? (
          <Button label={w.editor.forYouAdd} variant="secondary" onPress={() => setAdding(true)} />
        ) : null}
        <Text size={12.5} color={theme.colors.mut}>
          {interpolate(w.editor.forYouHint, { name: member.name })}
        </Text>
      </View>

      <View style={{ gap: 6 }}>
        <HouseSectionLabel>{assistantName}</HouseSectionLabel>
        <HouseRow
          title={access.label}
          sub={`${interpolate(access.hint, { assistant: assistantName })} ${w.editor.accessWhere}`}
          first
        >
          <Button label={w.editor.people} variant="secondary" onPress={onPeople} />
        </HouseRow>
      </View>

      <Button
        label={w.editor.save}
        variant="primary"
        busy={save.isPending}
        disabled={!changed}
        onPress={async () => {
          try {
            await save.mutateAsync({ principalId: member.principalId, permissions, defaultForYou: picked });
            onSaved(interpolate(w.editor.saved, { name: member.name }));
          } catch (err) {
            const refusal = houseRefusal(err);
            onError(formatHouseError(refusal?.code, locale, { reason: refusal?.reason }));
          }
        }}
      />
    </View>
  );
}
