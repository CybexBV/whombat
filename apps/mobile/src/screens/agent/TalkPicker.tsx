/**
 * Settings → Agent → Way of talking on the phone: the four ways side by side, each the agent in its own look (Dusty or
 * a friend) dressed for it with its short name, the picked one in ink with a tick; under them its line and how it
 * answers one example question, as two chat bubbles. One radio group for TalkBack and VoiceOver; each tile is at least
 * 44dp.
 */
import { agentLookAccent, agentTalkSample } from '@whombat/client';
import type { AgentLook, TalkFace } from '@whombat/core';
import { Image as PictureView } from 'expo-image';
import { View } from 'react-native';
import Svg, { Path } from 'react-native-svg';
import { voiceFileFor } from '../../avatars/voiceFiles';
import { talkChoices } from '../../data/agentName';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { tint } from '../../ui/glanceColors';
import { Touchable } from '../../ui/Touchable';

export function TalkPicker({
  label,
  agentName,
  look,
  locale,
  value,
  onChange,
  disabled = false,
}: {
  /** The group's name: “Way of talking”. */
  label: string;
  /** The agent's name, for its picture beside the example answer. */
  agentName: string;
  /** The agent's look: who the pictures show. */
  look: AgentLook;
  locale?: string;
  value: TalkFace;
  onChange: (value: TalkFace) => void;
  disabled?: boolean;
}) {
  const theme = useTheme();
  // The look's colour at 14% behind each picture, as on the web.
  const faceBackground = tint(agentLookAccent(look), 0.14);
  const choices = talkChoices(locale);
  const picked = choices.find((c) => c.value === value) ?? choices[0];
  const sample = agentTalkSample(value, locale);
  const end = picked?.title.indexOf('. ') ?? -1;
  const head = picked && end >= 0 ? picked.title.slice(0, end + 1) : (picked?.title ?? '');
  const rest = picked && end >= 0 ? picked.title.slice(end + 2) : '';
  return (
    <View style={{ gap: 12 }}>
      <View
        accessibilityRole="radiogroup"
        accessibilityLabel={label}
        style={{ flexDirection: 'row', gap: 6 }}
      >
        {choices.map((c) => {
          const selected = c.value === value;
          return (
            <Touchable
              key={c.value}
              onPress={() => onChange(c.value)}
              disabled={disabled}
              feedback="wash"
              ringRadius={12}
              accessibilityRole="radio"
              accessibilityState={{ checked: selected, selected, disabled }}
              accessibilityLabel={`${c.name}. ${c.title}`}
              style={{
                flex: 1,
                minWidth: 0,
                minHeight: 44,
                alignItems: 'center',
                gap: 6,
                paddingTop: 10,
                paddingBottom: 9,
                paddingHorizontal: 2,
                borderRadius: 12,
                borderWidth: 1.5,
                borderColor: selected ? theme.colors.ink : theme.colors.line2,
                backgroundColor: selected ? theme.colors.sf2 : theme.colors.sf,
              }}
            >
              <View
                style={{
                  width: 52,
                  height: 52,
                  borderRadius: 26,
                  overflow: 'hidden',
                  backgroundColor: faceBackground,
                }}
              >
                <PictureView
                  source={voiceFileFor(c.value, look)}
                  style={{ width: 52, height: 52 }}
                  contentFit="cover"
                  cachePolicy="memory"
                  accessible={false}
                />
              </View>
              <Text size={12} weight={600} numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.85}>
                {c.name}
              </Text>
              {selected ? (
                <View
                  style={{
                    position: 'absolute',
                    top: 5,
                    right: 5,
                    width: 16,
                    height: 16,
                    borderRadius: 8,
                    backgroundColor: theme.colors.btn,
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <Svg width={10} height={10} viewBox="0 0 12 12" fill="none">
                    <Path
                      d="M2.5 6.2 5 8.5l4.5-5"
                      stroke={theme.colors.btnfg}
                      strokeWidth={2}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    />
                  </Svg>
                </View>
              ) : null}
            </Touchable>
          );
        })}
      </View>
      <View
        style={{
          gap: 10,
          padding: 14,
          borderRadius: 12,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf,
        }}
      >
        <Text size={13.5} lh={1.45} color={theme.colors.ink2}>
          <Text size={13.5} lh={1.45} weight={600}>
            {head}
          </Text>
          {rest ? ` ${rest}` : null}
        </Text>
        <Text size={12} weight={500} color={theme.colors.mut}>
          {sample.label}
        </Text>
        <View
          style={{
            alignSelf: 'flex-end',
            maxWidth: '82%',
            paddingVertical: 8,
            paddingHorizontal: 13,
            borderRadius: 16,
            borderBottomRightRadius: 4,
            backgroundColor: theme.colors.btn,
          }}
        >
          <Text size={13.5} lh={1.4} color={theme.colors.btnfg}>
            {sample.question}
          </Text>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, maxWidth: '90%' }}>
          <View
            style={{
              width: 28,
              height: 28,
              borderRadius: 14,
              overflow: 'hidden',
              backgroundColor: faceBackground,
            }}
          >
            <PictureView
              source={voiceFileFor(value, look)}
              style={{ width: 28, height: 28 }}
              contentFit="cover"
              cachePolicy="memory"
              accessible
              accessibilityLabel={agentName}
            />
          </View>
          <View
            style={{
              flexShrink: 1,
              paddingVertical: 9,
              paddingHorizontal: 13,
              borderRadius: 16,
              borderBottomLeftRadius: 4,
              backgroundColor: theme.colors.bubble,
            }}
          >
            <Text size={13.5} lh={1.4}>
              {sample.answer}
            </Text>
          </View>
        </View>
      </View>
    </View>
  );
}
