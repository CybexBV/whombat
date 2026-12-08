/**
 * The names a channel's box offers after `@` (Whombat members-channels.md; app members-channels.md): one 44dp
 * row each over the box, the face and the name, the assistant's with its own face. A tap puts `@Name ` in the box.
 */
import type { ChannelPerson } from '@whombat/core';
import { ScrollView, View } from 'react-native';
import { PersonAvatar, WhombatAvatar } from '../avatars/Avatars';
import { mentionName, mentionQuery, mentionSuggestions, withMention } from '../data/mentions';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { Touchable } from './Touchable';

export function MentionSuggestions({
  text,
  people,
  viewerId,
  maxHeight = 232,
  onPick,
}: {
  text: string;
  people: readonly ChannelPerson[];
  viewerId: string | null;
  maxHeight?: number;
  /** The box's new text, with the name put in. */
  onPick: (next: string) => void;
}) {
  const theme = useTheme();
  const at = mentionQuery(text);
  if (!at) return null;
  const shown = mentionSuggestions(people, at.query, viewerId);
  if (!shown.length) return null;
  return (
    <View
      accessibilityRole="list"
      style={{
        maxHeight,
        marginBottom: 8,
        borderRadius: 14,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        overflow: 'hidden',
      }}
    >
      <ScrollView keyboardShouldPersistTaps="always">
        {shown.map((p, i) => (
          <Touchable
            key={p.id}
            onPress={() => onPick(withMention(text, at.start, p, people))}
            feedback="wash"
            accessibilityRole="button"
            accessibilityLabel={`@${mentionName(p)}`}
            style={{
              minHeight: 44,
              flexDirection: 'row',
              alignItems: 'center',
              gap: 10,
              paddingHorizontal: 12,
              borderTopWidth: i === 0 ? 0 : 1,
              borderTopColor: theme.colors.line,
            }}
          >
            {p.kind === 'agent' ? (
              // The look the channels' people give it; a Whombat from before looks sends none, and the one on screen's
              // (its agent) is drawn.
              <WhombatAvatar size={24} look={p.look} label={p.name} />
            ) : (
              <PersonAvatar person={p} size={24} label={p.name} />
            )}
            <Text size={15} weight={500} numberOfLines={1} style={{ flexShrink: 1 }}>
              {p.name}
            </Text>
            {p.kind === 'person' && p.shortName !== p.name ? (
              <Text size={13} color={theme.colors.mut} numberOfLines={1}>
                {`@${p.shortName}`}
              </Text>
            ) : null}
          </Touchable>
        ))}
      </ScrollView>
    </View>
  );
}
