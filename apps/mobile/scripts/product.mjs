// The same selector is inlined by Expo. Pass it explicitly to child processes and the Mac,
// where the publisher's environment and the checkout's .env may be different.
export const product =
  process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home'
    ? {
        id: 'home',
        name: 'Whombat Home',
        bundle: 'com.whombat.home',
        slug: 'whombat-home',
        versionFile: 'apps/mobile/home-version.json',
        checkout: 'Code/WhombatHome-publish',
      }
    : {
        id: 'whombat',
        name: 'Whombat',
        bundle: 'com.whombat.mobile',
        slug: 'whombat',
        versionFile: 'apps/web/package.json',
        checkout: 'Code/Whombat-publish',
      };

// Both stores use the build number from app.config.cjs.
export function versionCodeOf(version) {
  const match = /^(\d{1,4})\.(\d{1,3})\.(\d{1,3})$/.exec(version);
  if (!match) throw new Error(`the app version ${version} (${product.versionFile}) isn't X.Y.Z`);
  return Number(match[1]) * 1_000_000 + Number(match[2]) * 1_000 + Number(match[3]);
}
