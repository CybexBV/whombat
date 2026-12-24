// The lowest version Gradle may take of a library that others bring along, when an older one has a known security problem.
// A constraint adds nothing to the app by itself, and a newer version that something else asks for still wins. Take a
// line out once every library that brings it asks for that version or a newer one.
const { withAppBuildGradle } = require('expo/config-plugins');

const AT_LEAST = {
  // Through Media3 and Glide. CVE-2026-102554.
  'com.google.guava:guava': '33.7.2-android',
};

const MARK = '// whombat: the lowest versions of libraries that others bring along';
const BLOCK = `
${MARK}
dependencies {
    constraints {
${Object.entries(AT_LEAST)
  .map(([library, version]) => `        implementation("${library}:${version}")`)
  .join('\n')}
    }
}
`;

/** @param {import('expo/config').ExpoConfig} config */
module.exports = function withSecureLibraries(config) {
  return withAppBuildGradle(config, (c) => {
    if (!c.modResults.contents.includes(MARK)) c.modResults.contents += BLOCK;
    return c;
  });
};
