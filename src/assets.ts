import { Asset } from 'expo-asset';
import { useEffect, useState } from 'react';

import type { AssetModule, PdfSource } from './PdfReaderView';

/** True when the source is a bundled asset that must be resolved before it opens. */
export const isAssetSource = (s: PdfSource): s is { asset: AssetModule } =>
  typeof s === 'object' && s !== null && 'asset' in s;

/**
 * Resolve a `{ asset }` source to a `{ uri }` the native side can open, with
 * `expo-asset` (downloading a bundled asset to a file on first use). Any other
 * source is returned unchanged.
 */
export async function resolveSource(source: PdfSource): Promise<PdfSource> {
  if (!isAssetSource(source)) return source;
  const asset = Asset.fromModule(source.asset);
  if (!asset.localUri) await asset.downloadAsync();
  const uri = asset.localUri ?? asset.uri;
  return source.password != null ? { uri, password: source.password } : { uri };
}

const keyOf = (source: PdfSource): string | null => (isAssetSource(source) ? `asset:${JSON.stringify(source.asset)}` : null);

/**
 * Resolve a `{ asset }` source and return `{ uri }` once ready — `null` while it
 * resolves, so a view can wait. A non-asset source is returned unchanged and
 * synchronously, so only a bundled asset ever delays the first render.
 */
export function useResolvedSource(source: PdfSource): PdfSource | null {
  const key = keyOf(source);
  const [resolved, setResolved] = useState<PdfSource | null>(null);
  useEffect(() => {
    if (key == null) return;
    let live = true;
    resolveSource(source)
      .then((s) => live && setResolved(s))
      .catch(() => live && setResolved(null));
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
  return key == null ? source : resolved;
}
