// Expo inlines this property at bundle time. Only an explicit Home build gets its own app identity.
export const PRODUCT = process.env.EXPO_PUBLIC_WHOMBAT_PRODUCT === 'home' ? 'home' : 'whombat';
export const IS_HOME = PRODUCT === 'home';
export const APP_ID = IS_HOME ? 'com.whombat.home' : 'com.whombat.mobile';
