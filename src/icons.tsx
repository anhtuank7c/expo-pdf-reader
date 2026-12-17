/**
 * The reader's icons, each replaceable: pass any of these for a name.
 *
 *   <Ionicons name="bookmark" size={22} color="#1a73e8" />   an element (icon font, SVG…)
 *   <BookmarkSvg width={22} height={22} />                   a react-native-svg component
 *   require('./bookmark.png')                                 an image in the bundle (tinted)
 *   { uri: 'https://…/bookmark.png' }                         an image from the network
 *   ({ size, color, active }) => <MyIcon … />                 a function: gets the theme's size and color
 *
 *   <ReaderIconsProvider icons={{ bookmark: require('./bm.png'), pen: ({ color }) => <PenSvg fill={color} /> }}>
 *     …
 *   </ReaderIconsProvider>
 *
 * Names not given keep their default (Material Community Icons, from
 * @expo/vector-icons). `fallback` replaces every default at once.
 */

import { MaterialCommunityIcons } from '@expo/vector-icons';
import React, { createContext, useContext, useMemo, type ReactNode } from 'react';
import { Image, type ImageSourcePropType, type ImageStyle, type StyleProp } from 'react-native';

export type ReaderIconName =
  | 'back'
  | 'contents'
  | 'search'
  | 'view'
  | 'more'
  | 'autoScroll'
  | 'stop'
  | 'slower'
  | 'faster'
  | 'ai'
  | 'bookmark'
  | 'bookmarked'
  | 'bookmarks'
  | 'fullscreen'
  | 'minimap'
  | 'highlight'
  | 'pen'
  | 'note'
  | 'undo'
  | 'redo'
  | 'signByHand'
  | 'certificate'
  | 'verify'
  | 'sent'
  | 'sync'
  | 'close'
  | 'delete'
  | 'send'
  | 'done'
  | 'error'
  | 'copy'
  | 'print'
  | 'previous'
  | 'next'
  | 'outline'
  | 'textView'
  | 'layoutScroll'
  | 'layoutVertical'
  | 'layoutHorizontal'
  | 'layoutFacing'
  | 'day'
  | 'sepia'
  | 'night'
  | 'auto';

export type ReaderIconRenderProps = { name: ReaderIconName; size: number; color: string; active: boolean };

export type ReaderIcon = React.ReactElement | ImageSourcePropType | ((props: ReaderIconRenderProps) => ReactNode);

export type ReaderIcons = Partial<Record<ReaderIconName, ReaderIcon>>;

type MciName = React.ComponentProps<typeof MaterialCommunityIcons>['name'];

/** The default glyphs: [normal, active]. */
const GLYPHS: Record<ReaderIconName, [MciName, MciName?]> = {
  back: ['chevron-left'],
  contents: ['table-of-contents'],
  search: ['magnify'],
  view: ['format-size'],
  more: ['dots-horizontal'],
  autoScroll: ['play-circle-outline'],
  stop: ['stop-circle-outline'],
  slower: ['minus'],
  faster: ['plus'],
  ai: ['creation'],
  bookmark: ['bookmark-outline', 'bookmark'],
  bookmarked: ['bookmark'],
  bookmarks: ['bookmark-multiple-outline'],
  fullscreen: ['fullscreen'],
  minimap: ['page-layout-sidebar-right'],
  highlight: ['marker'],
  pen: ['draw'],
  note: ['note-text-outline'],
  undo: ['undo'],
  redo: ['redo'],
  signByHand: ['signature-freehand'],
  certificate: ['certificate-outline'],
  verify: ['shield-check-outline'],
  sent: ['send-check-outline'],
  sync: ['cloud-sync-outline'],
  close: ['close'],
  delete: ['trash-can-outline'],
  send: ['send'],
  done: ['check-circle'],
  error: ['alert-circle'],
  copy: ['content-copy'],
  print: ['printer-outline'],
  previous: ['chevron-up'],
  next: ['chevron-down'],
  outline: ['format-list-bulleted'],
  textView: ['text-box-outline'],
  layoutScroll: ['view-sequential-outline'],
  layoutVertical: ['view-day-outline'],
  layoutHorizontal: ['book-open-page-variant-outline'],
  layoutFacing: ['book-open-variant'],
  day: ['white-balance-sunny'],
  sepia: ['coffee-outline'],
  night: ['weather-night'],
  auto: ['theme-light-dark'],
};

export const DEFAULT_READER_ICONS: Record<ReaderIconName, ReaderIcon> = Object.fromEntries(
  (Object.keys(GLYPHS) as ReaderIconName[]).map((name) => [
    name,
    ({ size, color, active }: ReaderIconRenderProps) => <MaterialCommunityIcons name={(active && GLYPHS[name][1]) || GLYPHS[name][0]} size={size} color={color} />,
  ]),
) as Record<ReaderIconName, ReaderIcon>;

function isImageSource(icon: unknown): icon is ImageSourcePropType {
  if (typeof icon === 'number') return true; // require('./x.png')
  if (Array.isArray(icon)) return icon.every((s) => s && typeof s === 'object' && 'uri' in s);
  return !!icon && typeof icon === 'object' && 'uri' in icon;
}

/** Draws a ReaderIcon. `tint`: color a one-color image with `color` (default true). */
export function renderReaderIcon(
  icon: ReaderIcon | null | undefined,
  props: ReaderIconRenderProps & { tint?: boolean; style?: StyleProp<ImageStyle> },
): ReactNode {
  if (icon == null) return null;
  const { size, color, tint = true, style } = props;
  if (typeof icon === 'function') return icon(props);
  if (React.isValidElement(icon)) return icon;
  if (isImageSource(icon)) {
    return <Image source={icon} resizeMode="contain" style={[{ width: size, height: size }, tint ? { tintColor: color } : null, style]} />;
  }
  return null;
}

type Ctx = { icons: ReaderIcons; fallback?: (props: ReaderIconRenderProps) => ReactNode };
const IconsContext = createContext<Ctx>({ icons: {} });

/** Replaces some of the reader's icons (or all of them, with `fallback`) below it. */
export function ReaderIconsProvider({ icons = {}, fallback, children }: { icons?: ReaderIcons; fallback?: (props: ReaderIconRenderProps) => ReactNode; children: ReactNode }) {
  const parent = useContext(IconsContext);
  const value = useMemo(() => ({ icons: { ...parent.icons, ...icons }, fallback: fallback ?? parent.fallback }), [parent, icons, fallback]);
  return <IconsContext.Provider value={value}>{children}</IconsContext.Provider>;
}

/** The icons in effect: `icon(name, size, color, active)` draws one. */
export function useReaderIcons() {
  const { icons, fallback } = useContext(IconsContext);
  return useMemo(
    () => ({
      icon: (name: ReaderIconName, size: number, color: string, active = false) => {
        const props = { name, size, color, active };
        const custom = icons[name];
        if (custom != null) return renderReaderIcon(custom, props);
        if (fallback) return fallback(props);
        return renderReaderIcon(DEFAULT_READER_ICONS[name], props);
      },
    }),
    [icons, fallback],
  );
}

/** One of the reader's icons, as the provider above says. */
export function ReaderIconView({ name, size = 22, color = '#202124', active = false }: { name: ReaderIconName; size?: number; color?: string; active?: boolean }) {
  return <>{useReaderIcons().icon(name, size, color, active)}</>;
}
