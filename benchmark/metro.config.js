// Uses expo-pdf-reader from the parent folder and the parent's node_modules
// (npm workspaces), like the example app.
const path = require('path');
const { getDefaultConfig } = require('expo/metro-config');

const root = path.resolve(__dirname, '..');
const config = getDefaultConfig(__dirname);
config.watchFolders = [root];
config.resolver.nodeModulesPaths = [path.resolve(root, 'node_modules')];
config.resolver.extraNodeModules = { 'expo-pdf-reader': root };
module.exports = config;
