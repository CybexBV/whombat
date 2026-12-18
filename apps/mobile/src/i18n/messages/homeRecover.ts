import type { MessageValue } from '@whombat/core/i18n';

/**
 * The owner getting their Home box back in Add a Whombat Home (`homeBoxApp/OwnerRecoveryPart.tsx`): the six letters on
 * its screen and the recovery code add this phone to the same owner, on the home network.
 */
export const HOME_RECOVER_EN = {
  'homeRecover.start': 'I’m the owner and have the recovery code',
  'homeRecover.title': 'Get your home back',
  'homeRecover.lead':
    'For the owner, with the recovery code you wrote down. This phone becomes one of your ways in, as the same owner. Your other ways in stay.',
  'homeRecover.hasOwner': 'Has an owner',
  'homeRecover.noOwnerLine': 'No owner yet',
  'homeRecover.noOwner': 'This Home box has no owner yet, so there’s nothing to get back.',
  'homeRecover.code': 'Recovery code',
  'homeRecover.codeHint': 'Seven groups of four, as you wrote it down.',
  'homeRecover.submit': 'Get my home back',
  'homeRecover.busy': 'Checking…',
  'homeRecover.wrongCode':
    'That recovery code doesn’t fit this Home box. Type the new letters on its screen and the code again.',
  'homeRecover.alreadyIn': 'This phone already has a way into this Home box, so nothing was added.',
  'homeRecover.full':
    'You have as many ways in as a Home box keeps. Remove an old one in People, on a phone or browser that still opens your home, then try again.',
  'homeRecover.done': 'You’re the owner of {home} again.',
  'homeRecover.doneLine':
    'This phone is one of your ways in now. Your other ways in stay until you remove them.',
} as const satisfies Record<string, MessageValue>;

export const HOME_RECOVER_NL: Record<keyof typeof HOME_RECOVER_EN, MessageValue> = {
  'homeRecover.start': 'Ik ben de eigenaar en heb de herstelcode',
  'homeRecover.title': 'Je huis terugkrijgen',
  'homeRecover.lead':
    'Voor de eigenaar, met de herstelcode die je opschreef. Deze telefoon wordt een van je toegangen, als dezelfde eigenaar. Je andere toegangen blijven.',
  'homeRecover.hasOwner': 'Heeft een eigenaar',
  'homeRecover.noOwnerLine': 'Nog geen eigenaar',
  'homeRecover.noOwner': 'Deze Home-box heeft nog geen eigenaar, dus er is niets terug te krijgen.',
  'homeRecover.code': 'Herstelcode',
  'homeRecover.codeHint': 'Zeven groepjes van vier, zoals je hem opschreef.',
  'homeRecover.submit': 'Mijn huis terugkrijgen',
  'homeRecover.busy': 'Controleren…',
  'homeRecover.wrongCode':
    'Die herstelcode past niet bij deze Home-box. Typ de nieuwe letters op het scherm en de code opnieuw.',
  'homeRecover.alreadyIn':
    'Deze telefoon heeft al een toegang tot deze Home-box, dus er is niets toegevoegd.',
  'homeRecover.full':
    'Je hebt al zoveel toegangen als een Home-box bijhoudt. Verwijder een oude bij Mensen, op een telefoon of browser die je huis nog opent, en probeer het opnieuw.',
  'homeRecover.done': 'Je bent weer de eigenaar van {home}.',
  'homeRecover.doneLine':
    'Deze telefoon is nu een van je toegangen. Je andere toegangen blijven tot je ze verwijdert.',
};
