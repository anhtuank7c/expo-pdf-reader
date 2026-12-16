// The example uses expo-pdf-reader from the parent folder and shares the
// parent's node_modules (npm workspaces).
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);
config.watchFolders = [root];
config.resolver.nodeModulesPaths = [path.resolve(root, 'node_modules')];
config.resolver.extraNodeModules = { 'expo-pdf-reader': root };
// Let `require('./assets/sample.pdf')` resolve a bundled PDF as an asset.
config.resolver.assetExts = [...config.resolver.assetExts, 'pdf'];
module.exports = config;
