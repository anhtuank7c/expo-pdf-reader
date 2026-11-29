// Release builds run R8: code shrinking and obfuscation (class and method
// names become meaningless), which makes the app harder to patch or hook.
// The module's own keep rules (android/proguard-rules.pro) keep what native
// code calls by name.
const { withGradleProperties } = require('expo/config-plugins');

module.exports = function withReleaseShrinking(config) {
  return withGradleProperties(config, (c) => {
    const set = (key, value) => {
      c.modResults = c.modResults.filter((p) => !(p.type === 'property' && p.key === key));
      c.modResults.push({ type: 'property', key, value });
    };
    set('android.enableProguardInReleaseBuilds', 'true');
    set('android.enableShrinkResourcesInReleaseBuilds', 'true');
    return c;
  });
};
