import { documentTextFile } from './expoStores';
import { preloadedStorage } from './stores';

let registryStorage: ReturnType<typeof preloadedStorage> | null = null;
/** The registry's file, read once per app run. */
export function storage() {
  registryStorage ??= preloadedStorage(documentTextFile('whombat-appliances.json'));
  return registryStorage;
}
