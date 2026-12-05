/** Agent (wombat), human and automation avatars for React Native. */

import {
  type AvatarCrop,
  type AvatarLook,
  DEFAULT_AVATAR_SIZE,
  type FaceState,
  HUMAN_INITIALS_COLOR,
  initialsFontSize,
  normalizeInitials,
  toneFor,
} from '@whombat/avatars';
import { useAgentLook } from '@whombat/avatars/look-context';
import { automationLabel, isAutomationPrincipal } from '@whombat/client';
import { agentLookOf, type Principal } from '@whombat/core';
import { Image as PictureView } from 'expo-image';
import { memo, useState } from 'react';
import { Image, type ImageSourcePropType, type ImageStyle, View, type ViewStyle } from 'react-native';
import { Text } from '../theme/Text';
import { useTheme } from '../theme/theme';
import { GitBranch, type LucideIcon, MessageSquare, Workflow } from '../ui/icons';
import { avatarSource } from './files';
import { usePhotoSource } from './photo';

export interface WhombatAvatarProps {
  /** What the agent is doing: each state is its own picture. Default `idle`. */
  state?: FaceState;
  /**
   * Which character it is: another Whombat's agent's look where one shows (All Whombats). Default: the look of the
   * Whombat on screen (`AgentLookProvider`), else Dusty.
   */
  look?: AvatarLook | null;
  /** Width and height in dp. Default 40. */
  size?: number;
  /** `auto` (default): bust from 40dp, head from 25dp, the small head at 24dp and below. */
  crop?: AvatarCrop;
  /** Loading / unknown: an empty box of the same size. */
  silhouette?: boolean;
  /** Accessible name: the agent's name (“Dusty”); omit when the name is shown next to it. */
  label?: string;
  style?: ViewStyle;
}

/**
 * The agent's picture: the still WebP of its look (Dusty or a friend) for the state and size, from the bundle (the
 * web's files), one image view (`expo-image`, the decoded picture kept in memory and shared by every avatar of that
 * file). No background, border or clip.
 */
export const WhombatAvatar = memo(function WhombatAvatar({
  state = 'idle',
  look,
  size = DEFAULT_AVATAR_SIZE,
  crop = 'auto',
  silhouette = false,
  label,
  style,
}: WhombatAvatarProps) {
  const around = useAgentLook();
  if (silhouette)
    return <View style={[{ width: size, height: size }, style]} importantForAccessibility="no" />;
  return (
    <PictureView
      source={avatarSource(state, size, crop, look ?? around)}
      // A row's margins, never `overflow: scroll`, which images don't take.
      style={[{ width: size, height: size }, style as ImageStyle | undefined]}
      contentFit="contain"
      cachePolicy="memory"
      accessible={!!label}
      accessibilityRole={label ? 'image' : undefined}
      accessibilityLabel={label}
      importantForAccessibility={label ? 'yes' : 'no-hide-descendants'}
    />
  );
});

export interface HumanAvatarProps {
  initials: string;
  tone?: string;
  size: number;
  label?: string;
  /**
   * Their photo (contracts CT-265 `Person.avatarUrl`, as an `<Image>` source: `usePhotoSource`). Drawn round over the
   * initials, `cover`; the initials show while it loads and stay when it fails.
   */
  src?: ImageSourcePropType | null;
  style?: ViewStyle;
}

/** The key a photo source is remembered by (a new photo has a new URL, CT-265). */
function sourceKey(src: ImageSourcePropType): string {
  const first = Array.isArray(src) ? src[0] : src;
  return typeof first === 'object' && first && 'uri' in first ? String(first.uri) : String(first);
}

export function HumanAvatar({ initials, tone, size, label, src = null, style }: HumanAvatarProps) {
  const text = normalizeInitials(initials);
  const key = src ? sourceKey(src) : null;
  const [shown, setShown] = useState<{ key: string; ok: boolean } | null>(null);
  const loaded = key !== null && shown?.key === key && shown.ok;
  const failed = key !== null && shown?.key === key && !shown.ok;
  return (
    <View
      accessible={!!label}
      accessibilityRole={label ? 'image' : undefined}
      accessibilityLabel={label}
      importantForAccessibility={label ? 'yes' : 'no-hide-descendants'}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          backgroundColor: tone ?? toneFor(text),
          alignItems: 'center',
          justifyContent: 'center',
          overflow: 'hidden',
        },
        style,
      ]}
    >
      {loaded ? null : (
        <Text size={initialsFontSize(size)} weight={600} color={HUMAN_INITIALS_COLOR}>
          {text}
        </Text>
      )}
      {src && key && !failed ? (
        <Image
          source={src}
          resizeMode="cover"
          onLoad={() => setShown({ key, ok: true })}
          onError={() => setShown({ key, ok: false })}
          style={{ position: 'absolute', top: 0, left: 0, width: size, height: size, borderRadius: size / 2 }}
        />
      ) : null}
    </View>
  );
}

/**
 * An automation where an avatar goes (automation-recipes.md AP-999, the web's AP-997): the Automations mark (`Workflow`,
 * the web sidebar's icon; Android's navigation has none) on a quiet disc — `sf2`, a `line` hairline, the mark in `ink2`
 * at half the size, a 1.75 stroke at any size — never an agent's wombat. `label` announces it (“Automation “Assess and
 * fix …””); without it it is decorative, the name being beside it.
 */
export function AutomationAvatar({
  size,
  label,
  style,
  icon: Icon = Workflow,
}: {
  size: number;
  label?: string | undefined;
  style?: ViewStyle | undefined;
  /** The mark on the disc: the Automations mark, or another system signer's (GitHub, Feedback). */
  icon?: LucideIcon;
}) {
  const theme = useTheme();
  return (
    <View
      accessible={!!label}
      accessibilityRole={label ? 'image' : undefined}
      accessibilityLabel={label}
      importantForAccessibility={label ? 'yes' : 'no-hide-descendants'}
      style={[
        {
          width: size,
          height: size,
          borderRadius: size / 2,
          borderWidth: 1,
          borderColor: theme.colors.line,
          backgroundColor: theme.colors.sf2,
          alignItems: 'center',
          justifyContent: 'center',
        },
        style,
      ]}
    >
      <Icon size={Math.round(size * 0.5)} color={theme.colors.ink2} strokeWidth={1.75} absoluteStrokeWidth />
    </View>
  );
}

/**
 * Whombat's own signers (Whombat one-agent.md OA-17): GitHub's mirror and Feedback's receiver get a mark on the same
 * quiet disc as an automation's, never the agent's wombat.
 */
const SYSTEM_MARKS: Record<'automation' | 'github' | 'feedback', LucideIcon> = {
  automation: Workflow,
  github: GitBranch,
  feedback: MessageSquare,
};

/**
 * Avatar for any principal: a person's photo or initials, the agent's picture, a mark for Whombat's own signers (an
 * automation's, GitHub's, Feedback's); unknown principals get the silhouette.
 */
export function PrincipalAvatar({
  principal,
  size,
  labelled = false,
  state = 'idle',
  style,
}: {
  principal: Principal | null | undefined;
  size: number;
  /** Give it an accessible name (when the name is not shown next to it). */
  labelled?: boolean;
  /** What an agent is doing now: its picture's state. */
  state?: FaceState;
  style?: ViewStyle;
}) {
  if (!principal) return <WhombatAvatar size={size} silhouette style={style} />;
  if (isAutomationPrincipal(principal))
    return (
      <AutomationAvatar
        size={size}
        label={labelled ? automationLabel(principal.name) : undefined}
        style={style}
      />
    );
  if (principal.kind === 'system')
    return (
      <AutomationAvatar
        size={size}
        icon={SYSTEM_MARKS[principal.system] ?? Workflow}
        label={labelled ? principal.name : undefined}
        style={style}
      />
    );
  if (principal.kind === 'agent') {
    // Its own look when the principal carries one; else the Whombat's on screen, whose agent it is.
    return (
      <WhombatAvatar
        size={size}
        state={state}
        look={principal.look ? agentLookOf(principal) : undefined}
        label={labelled ? principal.name : undefined}
        style={style}
      />
    );
  }
  return (
    <PersonAvatar
      person={principal}
      size={size}
      label={labelled ? principal.name : undefined}
      style={style}
    />
  );
}

/** A person: their photo when they have one (CT-265), else their initials on their tone. */
export function PersonAvatar({
  person,
  size,
  label,
  style,
}: {
  person: { initials: string; tone?: string; avatarUrl?: string | null };
  size: number;
  label?: string | undefined;
  style?: ViewStyle;
}) {
  const src = usePhotoSource(person.avatarUrl);
  return (
    <HumanAvatar
      initials={person.initials}
      tone={person.tone}
      size={size}
      label={label}
      src={src}
      style={style}
    />
  );
}
