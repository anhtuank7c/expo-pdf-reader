// PDFium is shipped for arm64-v8a and x86_64 only (64-bit phones and emulators).
const { withGradleProperties } = require('expo/config-plugins');

module.exports = function with64BitAbis(config) {
  return withGradleProperties(config, (c) => {
    c.modResults = c.modResults.filter((p) => !(p.type === 'property' && p.key === 'reactNativeArchitectures'));
    c.modResults.push({ type: 'property', key: 'reactNativeArchitectures', value: 'arm64-v8a,x86_64' });
    return c;
  });
};
