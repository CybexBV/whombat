import { treeCatalogs } from '../tree';

/**
 * Where a Finance document stands, in one plain sentence (`finance/standing.ts`): the top of an invoice's page on the web
 * and the phone's card for the same question say exactly these words.
 */
export const FINANCE_STANDING_WORDS = treeCatalogs(
  'financeStanding',
  {
    lead: {
      notBooked: 'Not booked yet.',
      booked: 'Booked in {business}.',
      ready: 'Ready to book in {business}.',
      paidOn: 'Booked in {business} and paid on {day}.',
      paidOwnMoney: 'Booked in {business} and paid with your own money.',
      paidCash: 'Booked in {business} and paid from its cash.',
      paid: 'Booked in {business} and paid.',
    },
    rest: {
      reading: 'Whombat is still reading it.',
      unreadable: 'One thing is needed: Whombat couldn’t read the file, so fill in what it says.',
      whichBusiness: 'One thing to answer: which business it’s for.',
      copy: 'One thing to answer: whether it’s a copy of another document.',
      typeReceipt: 'One thing is needed: type what the receipt says.',
      checkFields: 'One thing is needed: check what Whombat read from it.',
      amounts: 'One thing isn’t clear: its amounts don’t add up.',
      vat: 'One thing isn’t clear: its VAT.',
      paidByOther: 'One thing isn’t clear: another of your businesses paid it.',
      creditLink: 'One thing isn’t clear: which invoice this credit note is for.',
      arrival: 'One thing to answer: the day it arrived.',
      ready: 'Check it, then press Approve and book.',
      held: 'Its booking needs a look first: the note below says why.',
      noDraft: 'Whombat has no booking for it yet: How Whombat books this says why.',
      howPaid: 'One thing isn’t clear: how it was paid.',
      notFound:
        'Whombat didn’t find a payment of {amount} to {party} in {business}’s bank statements (they go up to {day}).',
      notFoundNoParty:
        'Whombat didn’t find a payment of {amount} in {business}’s bank statements (they go up to {day}).',
      said: {
        card: 'You said the business card paid it, but no card payment came in.',
        own_money: 'You said you paid it with your own money.',
        cash: 'You said you paid it in cash.',
      },
      looksLike: 'A payment of {amount} on {day} looks like it.',
      looksLikeCard: 'A card payment of {amount} on {day} looks like it.',
      paymentDrafted: 'Its payment waits in To do to be booked.',
      notPaidYet: 'Not paid yet: Whombat looks for its payment in the bank statements.',
      nothingLeft: 'Nothing left to do.',
    },
    yes: 'Yes, that’s it',
  },
  {
    lead: {
      notBooked: 'Nog niet geboekt.',
      booked: 'Geboekt in {business}.',
      ready: 'Klaar om te boeken in {business}.',
      paidOn: 'Geboekt in {business} en betaald op {day}.',
      paidOwnMoney: 'Geboekt in {business} en betaald met je eigen geld.',
      paidCash: 'Geboekt in {business} en betaald uit de kas.',
      paid: 'Geboekt in {business} en betaald.',
    },
    rest: {
      reading: 'Whombat leest het nog.',
      unreadable: 'Eén ding is nodig: Whombat kon het bestand niet lezen, dus vul in wat erin staat.',
      whichBusiness: 'Eén ding om te beantwoorden: voor welk bedrijf het is.',
      copy: 'Eén ding om te beantwoorden: of het een kopie is van een ander document.',
      typeReceipt: 'Eén ding is nodig: typ over wat er op het bonnetje staat.',
      checkFields: 'Eén ding is nodig: controleer wat Whombat erin las.',
      amounts: 'Eén ding is niet duidelijk: de bedragen kloppen niet.',
      vat: 'Eén ding is niet duidelijk: de btw.',
      paidByOther: 'Eén ding is niet duidelijk: een ander bedrijf van je heeft het betaald.',
      creditLink: 'Eén ding is niet duidelijk: bij welke factuur deze creditnota hoort.',
      arrival: 'Eén ding om te beantwoorden: de dag dat het binnenkwam.',
      ready: 'Controleer het en druk dan op Goedkeuren en boeken.',
      held: 'De boeking moet eerst bekeken worden: de melding hieronder zegt waarom.',
      noDraft: 'Whombat heeft er nog geen boeking voor: Zo boekt Whombat dit zegt waarom.',
      howPaid: 'Eén ding is niet duidelijk: hoe het betaald is.',
      notFound:
        'Whombat vond geen betaling van {amount} aan {party} in de bankafschriften van {business} (die lopen tot {day}).',
      notFoundNoParty:
        'Whombat vond geen betaling van {amount} in de bankafschriften van {business} (die lopen tot {day}).',
      said: {
        card: 'Je zei dat de zakelijke pas het betaalde, maar er kwam geen betaling met de pas binnen.',
        own_money: 'Je zei dat je het met je eigen geld betaalde.',
        cash: 'Je zei dat je het contant betaalde.',
      },
      looksLike: 'Een betaling van {amount} op {day} lijkt het te zijn.',
      looksLikeCard: 'Een betaling met de pas van {amount} op {day} lijkt het te zijn.',
      paymentDrafted: 'De betaling ervan wacht in Te doen om geboekt te worden.',
      notPaidYet: 'Nog niet betaald: Whombat zoekt de betaling in de bankafschriften.',
      nothingLeft: 'Er hoeft niets meer te gebeuren.',
    },
    yes: 'Ja, dat is hem',
  },
);
