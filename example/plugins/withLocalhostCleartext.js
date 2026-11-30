// The sample server runs on the computer over plain HTTP, reached through
// `adb reverse`. Release builds block cleartext traffic, so allow it for
// localhost only; every other host still needs HTTPS.
const { withAndroidManifest, withDangerousMod } = require('expo/config-plugins');
const fs = require('fs');
const path = require('path');

// Debug builds also allow 10.0.2.2, which is the computer as the emulator sees
// it: React Native loads the JavaScript from there.
const xml = (hosts) => `<?xml version="1.0" encoding="utf-8"?>
<network-security-config>
  <domain-config cleartextTrafficPermitted="true">
${hosts.map((h) => `    <domain includeSubdomains="false">${h}</domain>`).join('\n')}
  </domain-config>
</network-security-config>
`;
const HOSTS = { main: ['localhost', '127.0.0.1'], debug: ['localhost', '127.0.0.1', '10.0.2.2'] };

module.exports = function withLocalhostCleartext(config) {
  config = withDangerousMod(config, [
    'android',
    async (c) => {
      for (const [variant, hosts] of Object.entries(HOSTS)) {
        const dir = path.join(c.modRequest.platformProjectRoot, 'app', 'src', variant, 'res', 'xml');
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(path.join(dir, 'network_security_config.xml'), xml(hosts));
      }
      return c;
    },
  ]);
  return withAndroidManifest(config, (c) => {
    c.modResults.manifest.application[0].$['android:networkSecurityConfig'] = '@xml/network_security_config';
    return c;
  });
};
