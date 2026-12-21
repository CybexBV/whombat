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
    /** A member's role (minor 26), as the owner picks it. */
    roles: {
      member: { label: 'Member', hint: 'Sees the channels you give them.' },
      admin: { label: 'Admin', hint: 'Sees every channel, makes channels and invites people.' },
    },
    /** Who sees a channel (minor 26). */
    visibility: {
      everyone: { label: 'Everyone', hint: 'Everyone you invite, also later.' },
      picked: { label: 'People you pick', hint: 'Only those switched on below.' },
    },
    /** A channel's head: who sees it. */
    pickedCount: { one: '{count} person you picked', other: '{count} people you picked' },
    /** A person's place in a channel's people list: they see it whatever the switches say. */
    always: 'Always',
    /** A channel open to everyone, in a checklist of channels. */
    openToEveryone: 'Open to everyone',
    /** The sign of a `picked` channel, said. */
    onlyPicked: 'Only the people you picked',
    /** The assistant has a turn going in a room, said. */
    working: '{assistant} is working',
    /** Someone named the viewer in a room, said. */
    mentioned: { one: 'mentioned you once', other: 'mentioned you {count} times' },
    invited: 'Invited · until {date}',
    full: 'You can invite up to {max} people.',
    /** A member's row of a thread with a card only the owner answers. */
    waitingFor: 'Waiting for {owner}',
    /** A member's Settings pages, as they say what each holds for them. */
    memberLines: {
      profile: 'Your name, photo, theme and language',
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
      /** Only an archived channel is deleted for good. */
      channel_not_archived: 'Archive this channel first, then delete it.',
      /** A task, an approval or an answer still lives in the channel. */
      channel_busy:
        'Something in this channel is still going on or waits for someone. Delete it once that’s done.',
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
    roles: {
      member: { label: 'Lid', hint: 'Ziet de kanalen die je diegene geeft.' },
      admin: { label: 'Beheerder', hint: 'Ziet elk kanaal, maakt kanalen en nodigt mensen uit.' },
    },
    visibility: {
      everyone: { label: 'Iedereen', hint: 'Iedereen die je uitnodigt, ook later.' },
      picked: { label: 'Mensen die je kiest', hint: 'Alleen wie hieronder aanstaat.' },
    },
    pickedCount: { one: '{count} persoon die je koos', other: '{count} mensen die je koos' },
    always: 'Altijd',
    openToEveryone: 'Open voor iedereen',
    onlyPicked: 'Alleen de mensen die je koos',
    working: '{assistant} is bezig',
    mentioned: { one: 'noemde je één keer', other: 'noemde je {count} keer' },
    invited: 'Uitgenodigd · tot {date}',
    full: 'Je kunt tot {max} mensen uitnodigen.',
    waitingFor: 'Wacht op {owner}',
    memberLines: {
      profile: 'Je naam, foto, thema en taal',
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
      channel_not_archived: 'Archiveer dit kanaal eerst en verwijder het dan.',
      channel_busy:
        'Er loopt nog iets in dit kanaal of er wacht iets op iemand. Verwijder het als dat klaar is.',
      failed: 'Dat lukte niet. Probeer het opnieuw.',
    },
  },
);
