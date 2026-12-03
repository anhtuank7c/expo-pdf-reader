/**
 * expo-pdf-reader/ui: a whole reading screen built on PdfReaderView, for
 * apps that want one ready (`<Reader />`), with its parts to change.
 * Needs react-native-reanimated, react-native-gesture-handler,
 * expo-screen-orientation and expo-status-bar besides the module.
 */
export { Reader, type Look, type ReaderAction, type ReaderContext, type ReaderFeatures, type ReaderPalette, type ReaderProps, type ReaderSection, type ReaderSettings } from './Reader';
export { READER_STRINGS, type ReaderStrings } from './strings';
export { useStatusBarOptions } from './statusBar';
