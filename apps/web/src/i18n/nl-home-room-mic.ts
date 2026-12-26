import type { EN_HOME_ROOM_MIC } from './en-home-room-mic';

export const NL_HOME_ROOM_MIC = {
  'roomMic.title': 'Kamermicrofoon',
  'roomMic.consent':
    'Je Home-box verwerkt korte stukjes van gesprekken in de kamer om te horen of iemand “Hé computer” of “Hé Whombat” zegt. Hij bewaart geen opnames. Vraag eerst iedereen om toestemming.',
  'roomMic.hint':
    'Zeg “Hé computer” en je vraag in één keer. Controleer de tekst en tik om te versturen. Als je dit tabblad verlaat, stopt de microfoon.',
  'roomMic.start': '1 minuut luisteren',
  'roomMic.stop': 'Stoppen met luisteren',
  'roomMic.starting': 'Microfoon starten…',
  'roomMic.listening': 'Luistert naar “Hé computer”',
  'roomMic.checking': 'Je Home-box controleert de woorden…',
  'roomMic.pause': 'Microfoon even gepauzeerd',
  'roomMic.expired': 'De minuut is voorbij. De microfoon staat uit.',
  'roomMic.stopped': 'De microfoon staat uit.',
  'roomMic.denied': 'De microfoon werkt niet. Controleer de toestemming in je browser of typ je vraag.',
  'roomMic.failed': 'Je Home-box kon de woorden niet controleren. De microfoon staat uit.',
  'roomMic.long': 'De microfoon is gestopt. Probeer een kortere vraag.',
} satisfies Record<keyof typeof EN_HOME_ROOM_MIC, string>;
