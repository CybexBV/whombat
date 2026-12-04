/**
 * What the assistant tells the person in Chat on the server's behalf, and what a backup look says when it can't open:
 * a connection that needs a new sign-in, an SSH host key that changed.
 */
import { splitPairs } from './pairs';

export const CHAT = splitPairs({
  'chat.repair.token_invalid': [
    '{name} stopped accepting my sign-in, so I can’t use it for now. You can sign in again in Settings → Connections.',
    '{name} accepteert mijn inlog niet meer, dus ik kan het nu niet gebruiken. Je kunt opnieuw inloggen via Instellingen → Koppelingen.',
  ],
  'chat.repair.revoked': [
    '{name} took my access back, so I can’t use it for now. You can sign in again in Settings → Connections.',
    '{name} heeft mijn toegang ingetrokken, dus ik kan het nu niet gebruiken. Je kunt opnieuw inloggen via Instellingen → Koppelingen.',
  ],
  'chat.repair.app_removed': [
    '{name} lost the app it signed in with on this Whombat, so I can’t use it for now. You can sign in again in Settings → Connections.',
    '{name} is de app kwijt waarmee het op deze Whombat inlogde, dus ik kan het nu niet gebruiken. Je kunt opnieuw inloggen via Instellingen → Koppelingen.',
  ],
  'chat.repair.expired': [
    '{name} let my sign-in run out, so I can’t use it for now. You can sign in again in Settings → Connections.',
    'Mijn inlog bij {name} is verlopen, dus ik kan het nu niet gebruiken. Je kunt opnieuw inloggen via Instellingen → Koppelingen.',
  ],
  // A turn the assistant scheduled for itself, on its card when no reply carries it (`schedules/commands.ts`).
  'chat.scheduleCard': ['I’ll come back to this {when}.', 'Ik kom hierop terug: {when}.'],
  // What a member reads in place of the words an approval card was posted with (`members/approval-view.ts`): {title} is
  // the member's card's title, which never says what it would run.
  'chat.memberApproval': [
    'I need the owner’s yes for this: {title}.',
    'Hiervoor heb ik een ja van de eigenaar nodig: {title}.',
  ],
  // In place of an approval card's words when a backup is restored without the approval (`backups/restore/messages.ts`):
  // the words named what it would run, and with the card gone nothing kept them from members.
  'chat.restoredApproval': [
    'A request for the owner’s yes was here. It didn’t come back with the backup.',
    'Hier stond een verzoek om een ja van de eigenaar. Dat is niet teruggezet uit de back-up.',
  ],
  'chat.sshHostKeyChanged': [
    'Whombat refused to connect an agent to one of the servers of your SSH keys: its host key changed. In the Vault the server shows “This server’s host key changed.” Check it there before agents use it again.',
    'Whombat liet een agent niet verbinden met een van de servers van je SSH-sleutels: de hostsleutel is veranderd. In de Kluis staat bij die server “De hostsleutel van deze server is veranderd.” Controleer hem daar voordat agents hem weer gebruiken.',
  ],
  // A T3 Code launch that never had an answer and whose turn is over (`t3code/launches.ts`).
  'chat.t3LaunchUnanswered': [
    'I may not have started “{title}” in T3 Code: it didn’t answer when I handed it over. Ask me again if it isn’t there.',
    'Ik heb “{title}” mogelijk niet gestart in T3 Code: het reageerde niet toen ik het doorgaf. Vraag het me opnieuw als het er niet staat.',
  ],
  // A House scene approved on a card where some controls succeeded and others could not be reached (`house/commands-assistant.ts`).
  'chat.house.scenePartial': [
    '{title} — Part of the scene ran, but one or more devices couldn’t be reached.',
    '{title} — Een deel van de scène is uitgevoerd, maar een of meer apparaten waren niet bereikbaar.',
  ],

  // A backup look that can't open or stopped (`backups/look/peek.ts`).
  'look.busy': [
    'Another backup is open, or a backup is running right now. Try again in a few minutes.',
    'Er is al een andere back-up open, of er loopt nu een back-up. Probeer het over een paar minuten opnieuw.',
  ],
  'look.notSupported': [
    'This Whombat can’t open a backup to look inside it yet. It can once its next update is in.',
    'Deze Whombat kan nog geen back-up openen om erin te kijken. Dat kan na de volgende update.',
  ],
  'look.notFound': ['That backup isn’t there any more.', 'Die back-up is er niet meer.'],
  'look.failed': [
    'The backup couldn’t be opened. Try again in a few minutes.',
    'De back-up kon niet worden geopend. Probeer het over een paar minuten opnieuw.',
  ],
  'look.closed': [
    'The backup closed after two hours. Open it again to bring more back.',
    'De back-up is na twee uur gesloten. Open hem opnieuw om meer terug te halen.',
  ],
  'look.noRoomSized': [
    'There isn’t room on this Whombat to open this backup: it needs about {need} and {free} is free.',
    'Er is op deze Whombat geen ruimte om deze back-up te openen: hij heeft ongeveer {need} nodig en er is {free} vrij.',
  ],
  'look.noRoom': [
    'There isn’t room on this Whombat to open this backup.',
    'Er is op deze Whombat geen ruimte om deze back-up te openen.',
  ],
});
