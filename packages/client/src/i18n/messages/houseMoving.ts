import { treeCatalogs } from '../tree';

/**
 * Moving a device off Home Assistant (`../../house-moving`): what the move sheet says when a move op refuses for the
 * device's or the household's safety (`houseMoveRefusal` gives the code), when Move back works, and, for an integration
 * whose parts move one by one (KNX), how many move and why the others stay (`houseMoveStayingGroups`).
 */
export const HOUSE_MOVING_WORDS = treeCatalogs(
  'houseMoving',
  {
    errors: {
      ambiguous_capability_match:
        'Whombat can’t tell yet which of this device’s switches is which, so it can’t move it safely.',
      integration_device_unmatched:
        'Whombat can’t find every device of this integration yet, so it can’t take the whole network over.',
      move_plan_stale: 'The device changed since you prepared this move. Prepare it again.',
      move_would_loosen_access: 'Members would get more of this device on Whombat than they have now.',
      move_check_failed: 'Not every part of the device answered through Whombat. Check again.',
      move_in_progress: 'This device is being moved. Finish the move or move it back first.',
      move_unmatched_control:
        'Whombat can’t control this part of the device itself yet, so moving it would take that away.',
      unmatched_capability_in_use:
        'Something in Whombat uses a part of this device Whombat can’t read itself yet.',
      native_source_not_answering: 'The device isn’t answering Whombat right now. Try again in a moment.',
      ha_not_answering_for_device:
        'Home Assistant doesn’t answer for this device yet. Turn its integration back on in Home Assistant first.',
    },
    moveBack: {
      until_confirmed: 'You can move it back until you say it works.',
      needs_home_assistant: 'To move it back later, Home Assistant has to run this integration again first.',
    },
    entities: {
      moving: {
        one: '1 of {total} parts moves to Whombat.',
        other: '{count} of {total} parts move to Whombat.',
      },
      staying: {
        one: '1 stays in Home Assistant. Keep this integration on there if you still need it:',
        other: '{count} stay in Home Assistant. Keep this integration on there if you still need them:',
      },
      why: {
        made_in_ha_ui: 'Made in Home Assistant’s screens, so Whombat can’t see which addresses they use.',
        own_unique_id: 'Given an id of your own in Home Assistant, so Whombat can’t match them.',
        not_in_project: 'Not in the project file you gave Whombat.',
        read_differently: 'Whombat reads their address as another kind of part.',
        ha_connection: 'Home Assistant’s own readings about its connection.',
      },
    },
  },
  {
    errors: {
      ambiguous_capability_match:
        'Whombat kan nog niet zien welke schakelaar van dit apparaat welke is, dus het kan hem niet veilig verhuizen.',
      integration_device_unmatched:
        'Whombat vindt nog niet elk apparaat van deze integratie, dus het kan het hele netwerk niet overnemen.',
      move_plan_stale:
        'Het apparaat is veranderd sinds je deze verhuizing voorbereidde. Bereid hem opnieuw voor.',
      move_would_loosen_access: 'Leden zouden op Whombat meer met dit apparaat kunnen dan nu.',
      move_check_failed:
        'Niet elk onderdeel van het apparaat antwoordde via Whombat. Controleer het opnieuw.',
      move_in_progress: 'Dit apparaat wordt verhuisd. Rond de verhuizing af of zet hem eerst terug.',
      move_unmatched_control:
        'Whombat kan dit onderdeel van het apparaat nog niet zelf bedienen, dus met de verhuizing raak je het kwijt.',
      unmatched_capability_in_use:
        'Iets in Whombat gebruikt een onderdeel van dit apparaat dat Whombat nog niet zelf kan lezen.',
      native_source_not_answering: 'Het apparaat antwoordt Whombat nu niet. Probeer het zo opnieuw.',
      ha_not_answering_for_device:
        'Home Assistant antwoordt nog niet voor dit apparaat. Zet de integratie eerst weer aan in Home Assistant.',
    },
    moveBack: {
      until_confirmed: 'Je kunt hem terugzetten tot je zegt dat het werkt.',
      needs_home_assistant:
        'Om hem later terug te zetten, moet Home Assistant deze integratie eerst weer draaien.',
    },
    entities: {
      moving: {
        one: '1 van {total} onderdelen gaat naar Whombat.',
        other: '{count} van {total} onderdelen gaan naar Whombat.',
      },
      staying: {
        one: '1 blijft in Home Assistant. Laat deze integratie daar aan als je het nog nodig hebt:',
        other: '{count} blijven in Home Assistant. Laat deze integratie daar aan als je ze nog nodig hebt:',
      },
      why: {
        made_in_ha_ui:
          'Gemaakt in de schermen van Home Assistant, dus Whombat ziet niet welke adressen ze gebruiken.',
        own_unique_id: 'Je gaf ze in Home Assistant een eigen id, dus Whombat kan ze niet koppelen.',
        not_in_project: 'Staan niet in het projectbestand dat je Whombat gaf.',
        read_differently: 'Whombat leest hun adres als een ander soort onderdeel.',
        ha_connection: 'De eigen metingen van Home Assistant over zijn verbinding.',
      },
    },
  },
);
