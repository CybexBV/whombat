import { treeCatalogs } from '../tree';

/**
 * Players and screens in a Home box's scenes (Home API 2.40, `docs/contracts/home-media.md` “Media in scenes”): the
 * scene editor's player steps, what keeps one from being saved, the notes after saving (its grant, the automations that
 * apply it), a press that asks first, and how each step of a press went. Every step is sent once: nothing here ever says
 * it will try again. The player actions themselves are said with `homeMedia`'s words.
 */
export const HOME_MEDIA_SCENE_WORDS = treeCatalogs(
  'homeMediaScenes',
  {
    editor: {
      title: 'Players and screens',
      sub: 'Up to {max} steps, in this order, after the scene sets its values.',
      none: 'No player or screen steps.',
      add: 'Add a player or screen',
      step: 'Player step {n}',
      moveUp: 'Move step {n} up',
      moveDown: 'Move step {n} down',
      remove: 'Remove step {n}',
      inRoom: 'Only players and screens in the {room}: a room’s scene acts in its own room.',
      wholeHome: 'Each step acts only while its player is in the room it shows.',
      pinned: 'In the {room}',
      savedRoom: 'saved room',
      noPlayers: 'No players or screens you may control.',
      noPlayersRoom: 'No players or screens in the {room} that you may control.',
      full: 'A scene holds at most {max} player and screen steps.',
      older: 'This Home box needs an update before a scene can use players and screens.',
      member: 'Owners and admins change a scene’s player and screen steps.',
      grantNote:
        'After you save, an owner or admin approves the player and screen steps. Until then the rest of the scene works.',
    },
    why: {
      pick_player: 'Choose a player or screen.',
      media_act: 'Choose what it does.',
      media_not_offered: 'This player doesn’t offer that to you now. Choose something it lists.',
      out_of_range: 'That’s outside what this player takes, or above its volume ceiling.',
      newer_home: 'This Home box needs an update before a scene can use players and screens.',
      too_many: 'A scene holds at most {max} player and screen steps.',
      wrong_room: 'A room’s scene uses only the players and screens in its own room.',
      cross_room: 'A room’s scene can’t let players of other rooms join.',
      fan_out: 'Together these steps reach more than {max} players.',
      moved:
        'This player is in another room now, so Home won’t keep this step. Choose it again or remove the step.',
    },
    saved: {
      waits:
        'Its player and screen steps wait for an owner’s or admin’s approval. Until then the rest of the scene works.',
      review: 'Review player steps',
      granted: 'Its player and screen steps are approved.',
      usedBy: {
        one: '1 automation applies this scene, so it runs these steps too.',
        other: '{count} automations apply this scene, so they run these steps too.',
      },
    },
    review: {
      sub: 'What this scene does with players and screens, as the Home box checks it now.',
      none: 'This scene has no player or screen steps.',
      gone: 'This scene isn’t on the Home box any more.',
    },
    button: {
      media: 'Also uses players and screens',
      asks: 'Asks you first',
      waits: 'Player steps wait for approval',
    },
    ask: {
      title: '{scene} asks you first',
      lead: {
        one: 'This step asks before it acts:',
        other: 'These steps ask before they act:',
      },
      all: 'The whole scene',
      yes: 'Yes, all of it',
      without: 'Without these steps',
      cancel: 'Cancel',
      changed: 'The steps changed since you opened this. Check them again.',
      gone: 'This scene isn’t on the Home box any more.',
      away: 'You’re offline, so nothing can be sent now.',
      once: 'Your yes counts for this press only.',
    },
    outcome: {
      done: 'Done',
      on_its_way: 'On its way',
      not_done: 'Not done: {why}',
      failed: 'Didn’t work: {why}',
      may_have_acted: 'May have acted: {why}',
    },
    line: {
      partly: '{scene} is partly set: {players} didn’t go.',
      partlyNoNames: '{scene} is partly set: some player steps didn’t go.',
      notSet: '{scene} isn’t set: none of its steps went.',
      unsure: '{scene} is partly set: {players} may have acted. Check before you press again.',
      unsureNoNames: '{scene} is partly set: some player steps may have acted. Check before you press again.',
      alsoNot: '{players} didn’t go.',
      alsoNotNoNames: 'Some player steps didn’t go.',
      alsoUnsure: '{players} may have acted. Check before you press again.',
      alsoUnsureNoNames: 'Some player steps may have acted. Check before you press again.',
      waits: 'Its player steps wait for an owner’s or admin’s approval.',
      asked: 'Those steps ask you first.',
      offline: 'Not connected.',
      off: 'Control of them is off for you.',
      more: '{count} more',
    },
  },
  {
    editor: {
      title: 'Spelers en schermen',
      sub: 'Hoogstens {max} stappen, in deze volgorde, nadat de scène zijn waarden heeft ingesteld.',
      none: 'Geen stappen voor spelers of schermen.',
      add: 'Speler of scherm toevoegen',
      step: 'Spelerstap {n}',
      moveUp: 'Stap {n} omhoog',
      moveDown: 'Stap {n} omlaag',
      remove: 'Stap {n} verwijderen',
      inRoom: 'Alleen spelers en schermen in de {room}: de scène van een ruimte werkt in die ruimte.',
      wholeHome: 'Elke stap werkt alleen zolang zijn speler in de getoonde ruimte staat.',
      pinned: 'In de {room}',
      savedRoom: 'opgeslagen ruimte',
      noPlayers: 'Geen spelers of schermen die je mag bedienen.',
      noPlayersRoom: 'Geen spelers of schermen in de {room} die je mag bedienen.',
      full: 'Een scène heeft hoogstens {max} stappen voor spelers en schermen.',
      older:
        'Deze Home-box heeft eerst een update nodig voordat een scène spelers en schermen kan gebruiken.',
      member: 'Eigenaren en beheerders wijzigen de stappen voor spelers en schermen van een scène.',
      grantNote:
        'Na het bewaren geeft een eigenaar of beheerder toestemming voor de stappen voor spelers en schermen. Tot dan werkt de rest van de scène.',
    },
    why: {
      pick_player: 'Kies een speler of scherm.',
      media_act: 'Kies wat het doet.',
      media_not_offered: 'Deze speler biedt je dat nu niet. Kies iets wat hij noemt.',
      out_of_range: 'Dat valt buiten wat deze speler aanneemt, of boven zijn hoogste volume.',
      newer_home:
        'Deze Home-box heeft eerst een update nodig voordat een scène spelers en schermen kan gebruiken.',
      too_many: 'Een scène heeft hoogstens {max} stappen voor spelers en schermen.',
      wrong_room: 'De scène van een ruimte gebruikt alleen de spelers en schermen in die ruimte.',
      cross_room: 'De scène van een ruimte kan geen spelers uit andere ruimtes laten meedoen.',
      fan_out: 'Samen bereiken deze stappen meer dan {max} spelers.',
      moved:
        'Deze speler staat nu in een andere ruimte, dus Home bewaart deze stap niet. Kies hem opnieuw of verwijder de stap.',
    },
    saved: {
      waits:
        'De stappen voor spelers en schermen wachten op toestemming van een eigenaar of beheerder. Tot dan werkt de rest van de scène.',
      review: 'Spelerstappen bekijken',
      granted: 'De stappen voor spelers en schermen hebben toestemming.',
      usedBy: {
        one: '1 automatisering gebruikt deze scène, dus die voert deze stappen ook uit.',
        other: '{count} automatiseringen gebruiken deze scène, dus die voeren deze stappen ook uit.',
      },
    },
    review: {
      sub: 'Wat deze scène met spelers en schermen doet, zoals de Home-box het nu controleert.',
      none: 'Deze scène heeft geen stappen voor spelers of schermen.',
      gone: 'Deze scène staat niet meer op de Home-box.',
    },
    button: {
      media: 'Gebruikt ook spelers en schermen',
      asks: 'Vraagt het je eerst',
      waits: 'Spelerstappen wachten op toestemming',
    },
    ask: {
      title: '{scene} vraagt het je eerst',
      lead: {
        one: 'Deze stap vraagt het voordat hij iets doet:',
        other: 'Deze stappen vragen het voordat ze iets doen:',
      },
      all: 'De hele scène',
      yes: 'Ja, alles',
      without: 'Zonder deze stappen',
      cancel: 'Annuleren',
      changed: 'De stappen zijn veranderd sinds je dit opende. Bekijk ze opnieuw.',
      gone: 'Deze scène staat niet meer op de Home-box.',
      away: 'Je bent offline, dus er kan nu niets worden verstuurd.',
      once: 'Je ja geldt alleen voor deze keer.',
    },
    outcome: {
      done: 'Klaar',
      on_its_way: 'Onderweg',
      not_done: 'Niet gedaan: {why}',
      failed: 'Werkte niet: {why}',
      may_have_acted: 'Misschien uitgevoerd: {why}',
    },
    line: {
      partly: '{scene} staat deels klaar. Niet gelukt op {players}.',
      partlyNoNames: '{scene} staat deels klaar. Niet alle spelerstappen zijn gelukt.',
      notSet: '{scene} staat niet klaar: geen van de stappen is gelukt.',
      unsure:
        '{scene} staat deels klaar. Mogelijk al uitgevoerd op {players}. Kijk eerst voor je opnieuw drukt.',
      unsureNoNames:
        '{scene} staat deels klaar. Sommige spelerstappen zijn mogelijk al uitgevoerd. Kijk eerst voor je opnieuw drukt.',
      alsoNot: 'Niet gelukt op {players}.',
      alsoNotNoNames: 'Niet alle spelerstappen zijn gelukt.',
      alsoUnsure: 'Mogelijk al uitgevoerd op {players}. Kijk eerst voor je opnieuw drukt.',
      alsoUnsureNoNames:
        'Sommige spelerstappen zijn mogelijk al uitgevoerd. Kijk eerst voor je opnieuw drukt.',
      waits: 'De spelerstappen wachten op toestemming van een eigenaar of beheerder.',
      asked: 'Die stappen vragen het je eerst.',
      offline: 'Niet verbonden.',
      off: 'Bediening ervan staat voor jou uit.',
      more: 'nog {count}',
    },
  },
);
