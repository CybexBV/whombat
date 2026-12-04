import { splitPairs } from './pairs.js';

/**
 * Where a house automation runs, as its row on the Automations list and its page say it (`automations/house-views.ts`):
 * the place, the move or turn-off under way, the one reason placement gave, and the What Whombat watches card's words.
 */
export const HOUSE_AUTOMATION_VIEWS = splitPairs({
  'houseAutomation.where.title': ['WHERE IT RUNS', 'WAAR HET DRAAIT'],
  'houseAutomation.place.house': ['In the house', 'In het huis'],
  'houseAutomation.place.server': ['In Whombat', 'In Whombat'],
  'houseAutomation.state.turning_off': ['Turning off…', 'Wordt uitgezet…'],
  'houseAutomation.state.moving_to_house': ['Moving to the house…', 'Gaat naar het huis…'],
  'houseAutomation.state.moving_to_server': ['Moving to Whombat…', 'Gaat naar Whombat…'],
  'houseAutomation.state.waiting_for_house': ['Waiting for the house…', 'Wacht op het huis…'],

  // Why it runs there: the first reason placement gave
  'houseAutomation.reason.all_native': [
    'It keeps running while Whombat restarts.',
    'Het blijft werken als Whombat opnieuw opstart.',
  ],
  'houseAutomation.reason.uses_bridge': [
    'It uses Home Assistant devices, so Whombat runs it.',
    'Het gebruikt apparaten uit Home Assistant, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.uses_victron': [
    'It uses Victron devices, so Whombat runs it.',
    'Het gebruikt Victron-apparaten, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.uses_protect': [
    'It uses UniFi Protect, so Whombat runs it.',
    'Het gebruikt UniFi Protect, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.uses_server_device': [
    'It uses a device only Whombat reaches, so Whombat runs it.',
    'Het gebruikt een apparaat dat alleen Whombat bereikt, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.uses_server_feature': [
    'It uses something only Whombat can do, so Whombat runs it.',
    'Het gebruikt iets wat alleen Whombat kan, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.needs_dusty': [
    'It asks {agent}, so Whombat runs it.',
    'Het vraagt {agent} iets, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.needs_mail': [
    'It uses mail, so Whombat runs it.',
    'Het gebruikt mail, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.needs_approval': [
    'It asks you first, so Whombat runs it.',
    'Het vraagt jou eerst, dus voert Whombat het uit.',
  ],
  'houseAutomation.reason.house_service_unavailable': [
    'The house service isn’t running, so Whombat runs it for now.',
    'De huisdienst draait niet, dus voert Whombat het voorlopig uit.',
  ],
  'houseAutomation.theAssistant': ['the assistant', 'de assistent'],

  // What Whombat watches, for all house automations at once
  'houseAutomation.watch.title': ['WHAT WHOMBAT WATCHES', 'WAT WHOMBAT IN DE GATEN HOUDT'],
  'houseAutomation.watch.note': ['For all your house automations.', 'Voor al je huisautomatiseringen.'],
});
