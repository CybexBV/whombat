import { treeCatalogs } from '../tree';

/** People on a shared Whombat and its channels (`members.ts`; Whombat members-channels.md). */
export const MEMBERS_WORDS = treeCatalogs(
  'members',
  {
    owner: 'Owner',
    member: 'Member',
    /** The owner's own Chat, at the top of the rooms, above the channels. */
    private: 'Private',
    channels: 'Channels',
    /** The name offered for the first channel. */
    firstChannel: 'general',
    channelName: '# {name}',
    access: {
      talk: {
        label: 'Talk only',
        hint: 'Chats with the people here. {assistant} doesn’t answer them.',
      },
      ask: {
        label: 'Ask',
        hint: '{assistant} answers and may look at everything. Every change waits for your yes.',
      },
      work: {
        label: 'Work',
        hint: '{assistant} works for them as it does for you.',
      },
    },
    devices: { one: '{count} device', other: '{count} devices' },
    invited: 'Invited · until {date}',
    full: 'You can invite up to {max} people.',
    errors: {
      invite_invalid: 'This invitation doesn’t work. Ask for a new one.',
      invite_used: 'This invitation was used already or withdrawn. Ask for a new one.',
      invite_expired: 'This invitation is more than a week old. Ask for a new one.',
      members_full: 'This Whombat has 20 people already. Remove someone first.',
      owner_only: 'Only the owner of this Whombat can do that.',
      failed: 'That didn’t work. Try again.',
    },
  },
  {
    owner: 'Eigenaar',
    member: 'Lid',
    private: 'Privé',
    channels: 'Kanalen',
    firstChannel: 'algemeen',
    channelName: '# {name}',
    access: {
      talk: {
        label: 'Alleen praten',
        hint: 'Chat met de mensen hier. {assistant} antwoordt niet.',
      },
      ask: {
        label: 'Vragen',
        hint: '{assistant} antwoordt en mag overal naar kijken. Elke wijziging wacht op jouw ja.',
      },
      work: {
        label: 'Werken',
        hint: '{assistant} werkt voor diegene zoals voor jou.',
      },
    },
    devices: { one: '{count} apparaat', other: '{count} apparaten' },
    invited: 'Uitgenodigd · tot {date}',
    full: 'Je kunt tot {max} mensen uitnodigen.',
    errors: {
      invite_invalid: 'Deze uitnodiging werkt niet. Vraag om een nieuwe.',
      invite_used: 'Deze uitnodiging is al gebruikt of ingetrokken. Vraag om een nieuwe.',
      invite_expired: 'Deze uitnodiging is ouder dan een week. Vraag om een nieuwe.',
      members_full: 'Deze Whombat heeft al 20 mensen. Haal eerst iemand weg.',
      owner_only: 'Alleen de eigenaar van deze Whombat kan dat.',
      failed: 'Dat lukte niet. Probeer het opnieuw.',
    },
  },
);
