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
    /** A member's row of a thread with a card only the owner answers. */
    waitingFor: 'Waiting for {owner}',
    /** A member's Settings pages, as they say what each holds for them. */
    memberLines: {
      profile: 'Your name and photo',
      notifications: 'Mentions and replies to you',
      look: 'Theme and language',
      security: 'Your phones and computers',
    },
    errors: {
      invite_invalid: 'This invitation doesn’t work. Ask for a new one.',
      invite_used: 'This invitation was used already or withdrawn. Ask for a new one.',
      invite_expired: 'This invitation is more than a week old. Ask for a new one.',
      members_full: 'This Whombat has 20 people already. Remove someone first.',
      owner_only: 'Only the owner of this Whombat can do that.',
      link_unavailable:
        'This Whombat has no address to put in a link right now. Check its network, then try again.',
      rate_limited: 'Too many tries. Wait a few minutes, then try again.',
      endpoint_enrolled: 'This device is already in.',
      /** Inviting, joining and new channels wait until the update that keeps them safe. */
      members_later: 'That comes with the next update of this Whombat.',
      /** A member's name may not be the owner's or the assistant's. */
      name_taken: 'Someone here has that name already. Pick another one.',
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
    waitingFor: 'Wacht op {owner}',
    memberLines: {
      profile: 'Je naam en foto',
      notifications: 'Vermeldingen en antwoorden aan jou',
      look: 'Thema en taal',
      security: 'Je telefoons en computers',
    },
    errors: {
      invite_invalid: 'Deze uitnodiging werkt niet. Vraag om een nieuwe.',
      invite_used: 'Deze uitnodiging is al gebruikt of ingetrokken. Vraag om een nieuwe.',
      invite_expired: 'Deze uitnodiging is ouder dan een week. Vraag om een nieuwe.',
      members_full: 'Deze Whombat heeft al 20 mensen. Haal eerst iemand weg.',
      owner_only: 'Alleen de eigenaar van deze Whombat kan dat.',
      link_unavailable:
        'Deze Whombat heeft nu geen adres om in een link te zetten. Controleer zijn netwerk en probeer het opnieuw.',
      rate_limited: 'Te veel pogingen. Wacht een paar minuten en probeer het dan opnieuw.',
      endpoint_enrolled: 'Dit apparaat is al binnen.',
      members_later: 'Dat komt met de volgende update van deze Whombat.',
      name_taken: 'Iemand hier heeft die naam al. Kies een andere.',
      failed: 'Dat lukte niet. Probeer het opnieuw.',
    },
  },
);
