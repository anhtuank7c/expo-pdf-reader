/**
 * The app's own links (pdfreader://file…, read…, secure…, bench…) open books,
 * not routes: the library handles them (library.tsx), the router stays on it.
 */
export function redirectSystemPath({ path }: { path: string; initial: boolean }) {
  return /(^|\/\/|\/)(file|read|secure|bench)\?/.test(path) || /expo-development-client/.test(path) ? '/' : path;
}
