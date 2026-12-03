/** Whombat House alarm alert sentences (English and Dutch, plain short words for pushes and Inbox). */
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
});
