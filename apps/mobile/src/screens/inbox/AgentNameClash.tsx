/**
 * Two of the person's Whombats' agents share a name (Whombat agent-looks.md): one calm notice at the top of this
 * Whombat's Inbox, for its owner only, that asks once. “Pick a name” opens Settings → the agent; “Keep both” remembers
 * the name on this phone, so the notice stays away until the agent is called something else. Only the phone knows the
 * person's other Whombats, so it decides from what it remembers of them (`agentNameClashHere`).
 */
import { useState } from 'react';
import { View } from 'react-native';
import { agentNameClashHere } from '../../data/knownAgents';
import { useIsOwner } from '../../data/role';
import { useTheAgentHere } from '../../data/useAgent';
import { useKnownAgents } from '../../data/useKnownAgents';
import { useI18n } from '../../i18n';
import { useAppNavigation } from '../../navigation/hooks';
import { Text } from '../../theme/Text';
import { useTheme } from '../../theme/theme';
import { Button } from '../../ui/primitives';

export function AgentNameClash() {
  const owner = useIsOwner();
  const agent = useTheAgentHere();
  const known = useKnownAgents();
  const navigation = useAppNavigation();
  // Kept on this screen at once, while the phone writes it down.
  const [kept, setKept] = useState<string | null>(null);
  const name = agent?.name ?? null;
  const other =
    owner && name && kept !== name
      ? agentNameClashHere({ device: known.device, agentName: name, boxes: known.boxes })
      : null;
  if (!other || !name) return null;
  const keep = known.keep;
  return (
    <AgentNameClashNotice
      name={name}
      other={other}
      onPick={() => navigation.navigate('SettingsAgent')}
      onKeep={
        keep
          ? () => {
              keep(name);
              setKept(name);
            }
          : null
      }
    />
  );
}

/** The notice itself: its title, why it asks, and its two answers. */
export function AgentNameClashNotice({
  name,
  other,
  onPick,
  onKeep,
}: {
  /** The agent's name here, which `other`'s agent has too. */
  name: string;
  /** The other Whombat's name. */
  other: string;
  onPick: () => void;
  /** Null where the phone can't remember the answer: then only Pick a name. */
  onKeep: (() => void) | null;
}) {
  const theme = useTheme();
  const { tClient } = useI18n();
  return (
    <View
      testID="agent-name-clash"
      accessibilityLiveRegion="polite"
      style={{
        gap: 10,
        borderRadius: 18,
        borderWidth: 1,
        borderColor: theme.colors.line2,
        backgroundColor: theme.colors.sf,
        padding: 16,
      }}
    >
      <Text size={17} weight={600} lh={1.3} accessibilityRole="header">
        {tClient('agent.clash.title', { name })}
      </Text>
      <Text size={15} lh={1.5} color={theme.colors.ink2}>
        {tClient('agent.clash.body', { other, name })}
      </Text>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 8 }}>
        <Button label={tClient('agent.clash.pick')} variant="secondary" onPress={onPick} />
        {onKeep ? <Button label={tClient('agent.clash.keep')} variant="quiet" onPress={onKeep} /> : null}
      </View>
    </View>
  );
}
