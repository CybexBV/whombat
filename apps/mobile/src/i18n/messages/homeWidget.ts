import type { MessageValue } from '@whombat/core/i18n';

/**
 * The words of the phone's home-screen widget for a Whombat Home box (favourites and All lights off), which the app
 * writes into the widget's snapshot, and what the app says after a tap on it.
 */
export const HOME_WIDGET_EN = {
  'homeWidget.lightsOff': 'All lights off',
  'homeWidget.lightsOffHint': 'Switches off every light in the home',
  'homeWidget.empty': 'No favourites yet. Add them in Whombat Home.',
  'homeWidget.scene': 'Scene',
  'homeWidget.hint.on': 'Switches it on',
  'homeWidget.hint.off': 'Switches it off',
  'homeWidget.hint.open': 'Opens it',
  'homeWidget.hint.close': 'Closes it',
  'homeWidget.hint.scene': 'Sets this scene',
  'homeWidget.hint.show': 'Opens Whombat Home',
  'homeWidget.done.on': '{name} is on.',
  'homeWidget.done.off': '{name} is off.',
  'homeWidget.done.open': '{name} is open.',
  'homeWidget.done.closed': '{name} is closed.',
  'homeWidget.done.scene': '{name} is set.',
  'homeWidget.done.asks': 'Steps that ask you first don’t run from the widget.',
  'homeWidget.done.lightsOff': 'All lights are off.',
  'homeWidget.done.lightsFailed': {
    one: '1 light didn’t switch off.',
    other: '{count} lights didn’t switch off.',
  },
  'homeWidget.gone': 'That favourite isn’t on your Whombat Home any more.',
  'homeWidget.older': 'This Whombat Home needs an update before the widget works.',
};

export const HOME_WIDGET_NL: Record<keyof typeof HOME_WIDGET_EN, MessageValue> = {
  'homeWidget.lightsOff': 'Alle lampen uit',
  'homeWidget.lightsOffHint': 'Zet alle lampen in huis uit',
  'homeWidget.empty': 'Nog geen favorieten. Voeg ze toe in Whombat Home.',
  'homeWidget.scene': 'Scène',
  'homeWidget.hint.on': 'Zet hem aan',
  'homeWidget.hint.off': 'Zet hem uit',
  'homeWidget.hint.open': 'Zet hem open',
  'homeWidget.hint.close': 'Doet hem dicht',
  'homeWidget.hint.scene': 'Zet deze scène',
  'homeWidget.hint.show': 'Opent Whombat Home',
  'homeWidget.done.on': '{name} staat aan.',
  'homeWidget.done.off': '{name} staat uit.',
  'homeWidget.done.open': '{name} staat open.',
  'homeWidget.done.closed': '{name} is dicht.',
  'homeWidget.done.scene': '{name} staat klaar.',
  'homeWidget.done.asks': 'Stappen die het je eerst vragen, doen niet mee vanuit de widget.',
  'homeWidget.done.lightsOff': 'Alle lampen zijn uit.',
  'homeWidget.done.lightsFailed': {
    one: '1 lamp ging niet uit.',
    other: '{count} lampen gingen niet uit.',
  },
  'homeWidget.gone': 'Die favoriet staat niet meer in je Whombat Home.',
  'homeWidget.older': 'Deze Whombat Home heeft eerst een update nodig voordat de widget werkt.',
};
