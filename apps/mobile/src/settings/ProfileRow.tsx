/**
 * Settings → Profile's head on the phone: your avatar, your name and your role on this Whombat, and Edit. Edit opens, in
 * place, your name (`me.updateProfile` with the name alone, so the title you keep on the web stays) and your photo
 * (contracts CT-265, docs/decisions/person-avatars.md PA-06): the avatar itself and “Change photo” open the library with
 * a square crop, “Remove photo” goes back to the initials. Account-wide, like the web's; never in the demo world (it has
 * no account). What happened is said under the buttons and announced.
 */

import { useQueryClient } from '@tanstack/react-query';
import {
  avatarCopy,
  avatarErrorText,
  membersErrorText,
  membersWords,
  settingsAssistantWords,
} from '@whombat/client';
import { queryKeys } from '@whombat/client/query';
import { useWhombat } from '@whombat/client/react';
import { type Person, PersonName } from '@whombat/core';
import { useState } from 'react';
import { AccessibilityInfo, View } from 'react-native';
import { PersonAvatar } from '../avatars/Avatars';
import { useRole } from '../data/role';
import { useI18n, useMobileT } from '../i18n';
import { Text } from '../theme/Text';
import { TextInput } from '../theme/TextInput';
import { useTheme } from '../theme/theme';
import { textMetrics } from '../theme/type';
import { Pencil } from '../ui/icons';
import { Button, SectionLabel } from '../ui/primitives';
import { Touchable } from '../ui/Touchable';
import { pickPhoto } from './photo';
import { profileLine } from './profileLine';

export function ProfileRow({ me, demo }: { me: Person; demo: boolean }) {
  const theme = useTheme();
  const { rawLocale } = useI18n();
  const { t } = useMobileT();
  const copy = avatarCopy(rawLocale);
  const common = settingsAssistantWords('', rawLocale).common;
  const role = useRole();
  const { client } = useWhombat();
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(me.name);
  const [busy, setBusy] = useState<'name' | 'photo' | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [note, setNote] = useState<{ text: string; bad: boolean } | null>(null);

  const say = (text: string, bad: boolean) => {
    setNote({ text, bad });
    AccessibilityInfo.announceForAccessibility(text);
  };
  /** You, in this burrow's bootstrap and the account (the account is everywhere: `person.updated` follows). */
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: queryKeys.scope('conversations.bootstrap') });
    void qc.invalidateQueries({ queryKey: queryKeys.me.get() });
  };

  /** A new photo (`pick` gives its base64, or null when cancelled) or none (`remove`). */
  const savePhoto = async (remove: boolean) => {
    setBusy('photo');
    try {
      const image = remove ? null : await pickPhoto();
      if (!remove && image === null) return;
      const result = await client.me.setAvatar({ body: { image } });
      if (result.status !== 'ok') return;
      refresh();
      say(remove ? copy.removed : copy.saved, false);
    } catch (error) {
      say(avatarErrorText(error, rawLocale), true);
    } finally {
      setBusy(null);
    }
  };

  const saveName = async () => {
    const parsed = PersonName.safeParse(name);
    if (!parsed.success) {
      setProblem(parsed.error.issues[0]?.message ?? null);
      return;
    }
    if (parsed.data === me.name) {
      setEditing(false);
      return;
    }
    setProblem(null);
    setBusy('name');
    try {
      // The name alone: the title stays as it is.
      const result = await client.me.updateProfile({ body: { name: parsed.data } });
      if (result.status !== 'ok') return;
      refresh();
      setEditing(false);
      say(t('settings3.profile.saved'), false);
    } catch (error) {
      // A refused name (a member taking the owner's or the assistant's) is said under the field.
      const text = membersErrorText(error, rawLocale);
      setProblem(text);
      AccessibilityInfo.announceForAccessibility(text);
    } finally {
      setBusy(null);
    }
  };

  const open = () => {
    setName(me.name);
    setProblem(null);
    setNote(null);
    setEditing(true);
  };

  const people = membersWords(rawLocale);
  const roleName =
    role.role === 'owner' ? people.owner : role.admin ? people.roles.admin.label : people.member;
  const line = demo ? profileLine(me, demo) : [roleName, me.title].filter(Boolean).join(' · ');
  const email = demo ? null : profileLine(me, demo);
  // Decorative: the name is right beside it.
  const avatar = <PersonAvatar person={me} size={56} />;
  const field = textMetrics({ size: 16 });
  return (
    <View style={{ gap: 12 }}>
      <View
        style={{
          flexDirection: 'row',
          alignItems: 'center',
          gap: 14,
          padding: 14,
          borderRadius: 18,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
        }}
      >
        {editing ? (
          // 56dp: the avatar is the touch target to a new photo, with its focus ring.
          <Touchable
            accessibilityRole="button"
            accessibilityLabel={copy.change}
            accessibilityState={{ disabled: busy !== null }}
            disabled={busy !== null}
            onPress={() => void savePhoto(false)}
            ringRadius={28}
            style={{ borderRadius: 28 }}
          >
            {avatar}
          </Touchable>
        ) : (
          avatar
        )}
        <View style={{ flex: 1, minWidth: 0 }}>
          <Text size={20} weight={700} tracking={-0.03} lh={1.2}>
            {me.name}
          </Text>
          {line ? (
            <Text size={13.5} lh={1.4} color={theme.colors.mut}>
              {line}
            </Text>
          ) : null}
          {email ? (
            <Text size={12} mono color={theme.colors.mut} numberOfLines={1}>
              {email}
            </Text>
          ) : null}
        </View>
        {demo || editing ? null : (
          <Button
            label={common.edit}
            icon={Pencil}
            variant="secondary"
            accessibilityLabel={t('settings3.profile.editTitle')}
            onPress={open}
          />
        )}
      </View>
      {editing ? (
        <View style={{ gap: 12 }}>
          <View>
            <SectionLabel>{t('settings3.profile.name').toUpperCase()}</SectionLabel>
            <TextInput
              accessibilityLabel={t('settings3.profile.name')}
              value={name}
              onChangeText={(v) => {
                setName(v);
                setProblem(null);
              }}
              maxLength={80}
              autoComplete="name"
              textContentType="name"
              autoCapitalize="words"
              returnKeyType="done"
              onSubmitEditing={() => void saveName()}
              editable={busy !== 'name'}
              placeholderTextColor={theme.colors.placeholder}
              selectionColor={theme.colors.brand}
              cursorColor={theme.colors.ink}
              style={{
                minHeight: 48,
                paddingHorizontal: 14,
                borderRadius: 14,
                borderWidth: 1,
                borderColor: problem ? theme.colors.bad : theme.colors.line2,
                backgroundColor: theme.colors.sf,
                color: theme.colors.ink,
                fontFamily: field.fontFamily,
                fontSize: field.fontSize,
                includeFontPadding: false,
              }}
            />
          </View>
          {problem ? (
            <Text
              size={13}
              color={theme.colors.bad}
              style={{ paddingHorizontal: 6 }}
              accessibilityLiveRegion="polite"
            >
              {problem}
            </Text>
          ) : null}
          <View style={{ flexDirection: 'row', gap: 8 }}>
            <Button
              label={copy.change}
              variant="secondary"
              busy={busy === 'photo'}
              disabled={busy === 'name'}
              onPress={() => void savePhoto(false)}
              style={{ flex: 1 }}
            />
            {me.avatarUrl ? (
              <Button
                label={copy.remove}
                variant="quiet"
                disabled={busy !== null}
                onPress={() => void savePhoto(true)}
                style={{ flex: 1 }}
              />
            ) : null}
          </View>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 8 }}>
            <Button
              label={common.cancel}
              variant="secondary"
              disabled={busy === 'name'}
              onPress={() => setEditing(false)}
            />
            <Button
              label={common.save}
              busy={busy === 'name'}
              disabled={busy !== null || !name.trim()}
              onPress={() => void saveName()}
            />
          </View>
        </View>
      ) : null}
      {note ? (
        <Text
          size={13}
          color={note.bad ? theme.colors.bad : theme.colors.mut}
          style={{ paddingHorizontal: 6 }}
          accessibilityLiveRegion="polite"
        >
          {note.text}
        </Text>
      ) : null}
    </View>
  );
}
