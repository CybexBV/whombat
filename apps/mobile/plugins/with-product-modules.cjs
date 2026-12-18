// Expo scans the same package.json for both apps. The generated Podfile and settings.gradle tell
// each native build which modules to leave out, even when it runs later without the build environment.
const { withPodfile, withRunOnce, withSettingsGradle } = require('expo/config-plugins');

const homeOnly = ['expo-location', 'expo-task-manager', 'whombat-lan', 'whombat-battery'];
const workOnly = ['expo-image-picker', 'expo-share-intent', 'whombat-voice'];

function replaceCall(source, pattern, replacement, file) {
  if (!pattern.test(source)) throw new Error(`Cannot configure product modules in ${file}`);
  return source.replace(pattern, replacement);
}

module.exports = function withProductModules(config, { product }) {
  const exclude = product === 'home' ? workOnly : homeOnly;
  // Prebuild automatically runs legacy plugins from installed packages before Gradle or CocoaPods
  // sees the exclusions. Reserve their run-once slots so they cannot add permissions or background modes.
  for (const name of exclude) {
    config = withRunOnce(config, { name, plugin: (c) => c });
  }
  const modules = JSON.stringify(exclude);
  config = withPodfile(config, (c) => {
    c.modResults.contents = replaceCall(
      c.modResults.contents,
      /^([ \t]*)use_expo_modules!(?:\(exclude: \[.*\]\))?$/m,
      `$1use_expo_modules!(exclude: ${modules})`,
      'Podfile',
    );
    return c;
  });
  return withSettingsGradle(config, (c) => {
    c.modResults.contents = replaceCall(
      c.modResults.contents,
      /^(?:expoAutolinking\.exclude = \[.*\]\n)?expoAutolinking\.useExpoModules\(\)$/m,
      `expoAutolinking.exclude = ${modules}\nexpoAutolinking.useExpoModules()`,
      'settings.gradle',
    );
    return c;
  });
};
