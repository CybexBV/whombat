/**
 * House's own words (English and Dutch, plain and short): the alarm's alert sentences for pushes and Inbox, what the
 * owner reads when Apple Home refuses their picks (`house/apple-home.ts`), and why nothing reaches a Home Assistant
 * paused in House (`house/ha-paused.ts`).
 */
import { splitPairs } from './pairs';

export const HOUSE = splitPairs({
  'house.alarm.fired.room': [
    '{sensor} in {room} triggered the alarm at {time}.',
    '{sensor} in {room} heeft het alarm laten afgaan om {time}.',
  ],
  'house.alarm.fired.noRoom': [
    '{sensor} triggered the alarm at {time}.',
    '{sensor} heeft het alarm laten afgaan om {time}.',
  ],
  'house.alarm.fired.smoke.room': [
    '{sensor} in {room} detected smoke at {time}.',
    '{sensor} in {room} heeft rook gedetecteerd om {time}.',
  ],
  'house.alarm.fired.smoke.noRoom': [
    '{sensor} detected smoke at {time}.',
    '{sensor} heeft rook gedetecteerd om {time}.',
  ],
  'house.alarm.fired.carbonMonoxide.room': [
    '{sensor} in {room} detected carbon monoxide at {time}.',
    '{sensor} in {room} heeft koolmonoxide gedetecteerd om {time}.',
  ],
  'house.alarm.fired.carbonMonoxide.noRoom': [
    '{sensor} detected carbon monoxide at {time}.',
    '{sensor} heeft koolmonoxide gedetecteerd om {time}.',
  ],
  'house.alarm.fired.waterLeak.room': [
    '{sensor} in {room} detected a water leak at {time}.',
    '{sensor} in {room} heeft een waterlek gedetecteerd om {time}.',
  ],
  'house.alarm.fired.waterLeak.noRoom': [
    '{sensor} detected a water leak at {time}.',
    '{sensor} heeft een waterlek gedetecteerd om {time}.',
  ],
  'house.ha.paused': [
    'Home Assistant is paused in House. Resume it there to use it again.',
    'Home Assistant is gepauzeerd in Huis. Hervat het daar om het weer te gebruiken.',
  ],
  'house.appleHome.tooMany': [
    'Apple Home can show at most {max} devices from Whombat. You picked {count}.',
    'Apple Home kan hooguit {max} apparaten van Whombat tonen. Je hebt er {count} gekozen.',
  ],
});
