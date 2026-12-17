// The module's floor is iOS 15.1 (see ios/ExpoPdfReader.podspec); the prebuilt
// PDFium is set to match by scripts/fetch-pdfium.mjs.
const { withPodfileProperties, withXcodeProject } = require('expo/config-plugins');

const TARGET = '15.1';

module.exports = function withIosTarget(config) {
  config = withPodfileProperties(config, (c) => {
    c.modResults['ios.deploymentTarget'] = TARGET;
    return c;
  });
  return withXcodeProject(config, (c) => {
    for (const s of Object.values(c.modResults.pbxXCBuildConfigurationSection())) {
      if (s.buildSettings?.IPHONEOS_DEPLOYMENT_TARGET) s.buildSettings.IPHONEOS_DEPLOYMENT_TARGET = TARGET;
    }
    return c;
  });
};
