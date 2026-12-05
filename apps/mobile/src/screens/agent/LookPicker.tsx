/**
 * Settings → the agent → Look on the phone (Whombat agent-looks.md): Dusty and his four friends side by side, each its
 * idle bust on its own colour with its name under it, the picked one ringed in its colour. A look another of the
 * person's Whombats already has says where (“On Home”), so each Whombat can get its own. One radio group for TalkBack
 * and VoiceOver; each tile is at least 44dp. A pick saves at once (the part around it does that).
 */
import { agentLookAccent } from '@whombat/client';
import { AGENT_LOOKS, type AgentLook, agentLookCharacter } from '@whombat/core';
import { Image as PictureView } from 'expo-image';
import { View } from 'react-native';
import { voiceFileFor } from '../../avatars/voiceFiles';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Touchable } from '../../ui/Touchable';

const PICTURE = 48;

export function LookPicker({
  label,
  value,
  onChange,
  usedOn,
  disabled = false,
}: {
  /** The group's name: “Look”. */
  label: string;
  value: AgentLook;
  onChange: (look: AgentLook) => void;
  /** Under a look another Whombat has: “On Home”; null when none has it. */
  usedOn: (look: AgentLook) => string | null;
  disabled?: boolean;
}) {
  const theme = useTheme();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel={label} style={{ flexDirection: 'row', gap: 6 }}>
      {AGENT_LOOKS.map((look) => {
        const character = agentLookCharacter(look);
        const accent = agentLookAccent(look);
        const selected = look === value;
        const where = usedOn(look);
        return (
          <Touchable
            key={look}
            onPress={() => onChange(look)}
            disabled={disabled}
            feedback="wash"
            ringRadius={12}
            accessibilityRole="radio"
            accessibilityState={{ checked: selected, selected, disabled }}
            accessibilityLabel={where ? `${character.name}. ${where}` : character.name}
            testID={`agent-look-${look}`}
            style={{
              flex: 1,
              minHeight: 44,
              alignItems: 'center',
              gap: 5,
              paddingTop: 9,
              paddingBottom: 8,
              paddingHorizontal: 2,
              borderRadius: 12,
              borderWidth: selected ? 2 : 1.5,
              borderColor: selected ? accent : theme.colors.line2,
              backgroundColor: selected ? theme.colors.sf2 : theme.colors.sf,
            }}
          >
            <View
              style={{
                width: PICTURE,
                height: PICTURE,
                borderRadius: PICTURE / 2,
                overflow: 'hidden',
                backgroundColor: tint(accent, 0.14),
              }}
            >
              <PictureView
                source={voiceFileFor('dusty', look)}
                style={{ width: PICTURE, height: PICTURE }}
                contentFit="cover"
                cachePolicy="memory"
                accessible={false}
              />
            </View>
            <Text size={12} weight={600} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
              {character.name}
            </Text>
            {where ? (
              <Text
                size={10.5}
                color={theme.colors.mut}
                numberOfLines={1}
                adjustsFontSizeToFit
                minimumFontScale={0.85}
              >
                {where}
              </Text>
            ) : null}
          </Touchable>
        );
      })}
    </View>
  );
}
