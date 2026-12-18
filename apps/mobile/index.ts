// Polyfills first: `@whombat/core` ids (and the fixture world) need `crypto.getRandomValues`.
import './src/polyfills';
// Then the error notes, before any of the app's own code is read: an error that ends the app is written down first,
// for its Whombat's log (src/errors/errorNotes.ts).
import './src/errors/start';
import { registerRootComponent } from 'expo';
import { App } from './src/App';

// Each app starts only its own phone services (docs/decisions/product-apps.md). The product is fixed when the app is
// built (`src/product.ts`): Expo writes it into this condition, so a release bundle holds only its own app's start.
if (process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home')
  (require('./src/boot/home') as typeof import('./src/boot/home')).bootHome();
else (require('./src/boot/whombat') as typeof import('./src/boot/whombat')).bootWhombat();
registerRootComponent(App);
