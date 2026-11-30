// The prebuilt PDFium needs iOS 17 (its libraries are built for it).
const { withPodfileProperties, withXcodeProject } = require('expo/config-plugins');

const TARGET = '17.0';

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
