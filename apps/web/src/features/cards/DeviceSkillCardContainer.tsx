import { useDecideDeviceSkill, useDeclineDeviceSkill } from '@whombat/client/react';
import type { DeviceActionChoice, DeviceSkillCard as DeviceSkillCardData } from '@whombat/core';
import { useState } from 'react';
import { useToast } from '../../components/Toast';
import { liveT } from '../../i18n/live';
import { DeviceSkillCard, initialChoices } from './DeviceSkillCard';

const somethingWentWrong = () => liveT('services.failed');

/**
 * The device skill card in a conversation (one-whombat-shell.md AP-1274): your choices kept here until **Switch on**
 * sends them (`deviceSkills.decide`, contracts CT-340); “Not now” declines (`deviceSkills.decline`).
 */
export function DeviceSkillCardContainer({
  burrow,
  card,
  member = false,
}: {
  burrow: string;
  card: DeviceSkillCardData;
  /** The viewer is a member: what the device may do is the owner's to choose, so the card only shows it. */
  member?: boolean;
}) {
  const toast = useToast();
  const decide = useDecideDeviceSkill(burrow);
  const decline = useDeclineDeviceSkill(burrow);
  const [choices, setChoices] = useState<Record<string, DeviceActionChoice>>(() => initialChoices(card));
  const busy = decide.isPending || decline.isPending;
  return (
    <DeviceSkillCard
      card={card}
      choices={choices}
      onChoice={(key, choice) => setChoices((c) => ({ ...c, [key]: choice }))}
      busy={busy}
      member={member}
      onSwitchOn={() =>
        decide.mutate(
          { proposalId: card.proposalId, actions: choices, switchOn: true },
          {
            onSuccess: (r) =>
              toast.show(
                r.status === 'ok' ? liveT('cards.skillOn', { name: card.name }) : somethingWentWrong(),
              ),
            onError: () => toast.show(somethingWentWrong()),
          },
        )
      }
      onDecline={() =>
        decline.mutate(card.proposalId, {
          onSuccess: (r) =>
            toast.show(r.status === 'ok' ? liveT('cards.notNowNothingMade') : somethingWentWrong()),
          onError: () => toast.show(somethingWentWrong()),
        })
      }
    />
  );
}
