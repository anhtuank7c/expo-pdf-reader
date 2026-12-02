import { isSignature, SignaturePad, useReaderIcons, type Annotation, type FileOrigin, type SavedSignature, type SignaturePadRef } from 'expo-pdf-reader';
import { useRef, useState } from 'react';
import { SheetScroll } from './BottomSheet';
import { Modal, Pressable, StyleSheet, Switch, Text, View } from 'react-native';

type Colors = { fg: string; dim: string; accent: string; onAccent: string; line: string; chip: string; sheet: string; danger: string };

const PENS = [2, 3.2, 5];
const PEN_COLORS = ['#0D47A1', '#212121', '#C62828'];

/** A page to draw a signature on: nothing else moves, so the pen follows the finger. */
export function SignaturePadModal({ c, insets, onCancel, onDone }: { c: Colors; insets: { top: number; bottom: number }; onCancel: () => void; onDone: (s: SavedSignature, keep: boolean) => void }) {
  const { icon } = useReaderIcons();
  const pad = useRef<SignaturePadRef>(null);
  const [color, setColor] = useState(PEN_COLORS[0]);
  const [pen, setPen] = useState(PENS[1]);
  const [keep, setKeep] = useState(true);
  const [count, setCount] = useState(0);
  return (
    // Over the reader: a full screen modal takes it off the window on iOS, where it lets its
    // document go, and there would be no page to put the signature on.
    <Modal visible animationType="slide" presentationStyle="overFullScreen" onRequestClose={onCancel} statusBarTranslucent>
      <View style={[styles.screen, { backgroundColor: c.sheet, paddingTop: insets.top, paddingBottom: insets.bottom + 12 }]}>
        <View style={styles.head}>
          <Pressable onPress={onCancel} hitSlop={10} style={styles.headSide}>
            <Text style={{ color: c.accent, fontSize: 16 }}>Cancel</Text>
          </Pressable>
          <Text style={[styles.title, { color: c.fg }]}>New signature</Text>
          <Pressable
            hitSlop={10}
            disabled={!count}
            style={[styles.headSide, styles.headEnd]}
            onPress={async () => {
              const s = await pad.current?.result();
              if (s) onDone(s, keep);
            }}
          >
            <Text style={{ color: count ? c.accent : c.dim, fontSize: 16, fontWeight: '700', opacity: count ? 1 : 0.5 }}>Use it</Text>
          </Pressable>
        </View>

        <View style={[styles.paper, { borderColor: c.line }]}>
          <View style={styles.baseline} pointerEvents="none" />
          {count === 0 && (
            <Text style={styles.hint} pointerEvents="none">
              Sign here
            </Text>
          )}
          <SignaturePad ref={pad} style={StyleSheet.absoluteFill} color={color} pen={pen} onStrokes={(e) => setCount(e.count)} />
        </View>

        <View style={styles.tools}>
          {PEN_COLORS.map((col) => (
            <Pressable key={col} accessibilityLabel={`Pen color ${col}`} onPress={() => setColor(col)} hitSlop={4} style={[styles.swatch, { backgroundColor: col, borderColor: color === col ? c.fg : c.line }]} />
          ))}
          <View style={[styles.divider, { backgroundColor: c.line }]} />
          {PENS.map((w, i) => (
            <Pressable key={w} accessibilityLabel={`Pen ${i + 1}`} onPress={() => setPen(w)} hitSlop={4} style={[styles.pen, pen === w && { backgroundColor: c.accent }]}>
              <View style={{ width: 18, height: 2 + i * 2, borderRadius: 3, backgroundColor: pen === w ? c.onAccent : c.fg }} />
            </Pressable>
          ))}
          <View style={{ flex: 1 }} />
          <Pressable accessibilityLabel="Undo stroke" disabled={!count} onPress={() => void pad.current?.undo()} hitSlop={8} style={[styles.tool, !count && styles.off]}>
            {icon('undo', 24, c.fg)}
          </Pressable>
          <Pressable accessibilityLabel="Clear" disabled={!count} onPress={() => void pad.current?.clear()} hitSlop={8} style={[styles.tool, !count && styles.off]}>
            {icon('delete', 24, c.danger)}
          </Pressable>
        </View>

        <Pressable style={styles.keep} onPress={() => setKeep(!keep)}>
          <View style={{ flex: 1 }}>
            <Text style={{ color: c.fg, fontSize: 16 }}>Save to use again</Text>
            <Text style={{ color: c.dim, fontSize: 13 }}>On this phone only, encrypted. Never synced.</Text>
          </View>
          <Switch value={keep} onValueChange={setKeep} trackColor={{ true: c.accent, false: c.line }} thumbColor="#ffffff" />
        </Pressable>
      </View>
    </Modal>
  );
}

/** The kept signatures: one tap puts one on the page. */
export function MySignatures({ c, list, onPick, onNew, onRemove, onWrite }: { c: Colors; list: SavedSignature[]; onPick: (s: SavedSignature) => void; onNew: () => void; onRemove: (s: SavedSignature) => void; onWrite: () => void }) {
  const { icon } = useReaderIcons();
  return (
    <>
      <Text style={[styles.title, { color: c.fg }]}>Sign</Text>
      <Text style={{ color: c.dim }}>{list.length ? 'Tap a signature to put it on this page. You can then drag it and resize it.' : 'Draw your signature once, then put it on any page with a tap.'}</Text>
      <SheetScroll style={{ maxHeight: 330 }}>
        {list.map((s, i) => (
          <View key={s.id} style={styles.cardRow}>
            <Pressable accessibilityLabel={`Signature ${i + 1}`} onPress={() => onPick(s)} style={({ pressed }) => [styles.card, { borderColor: c.line }, pressed && { opacity: 0.6 }]}>
              <SignaturePad shown={s} color={s.color} style={styles.preview} pointerEvents="none" />
            </Pressable>
            <Pressable accessibilityLabel={`Delete signature ${i + 1}`} onPress={() => onRemove(s)} hitSlop={8} style={styles.tool}>
              {icon('delete', 22, c.dim)}
            </Pressable>
          </View>
        ))}
      </SheetScroll>
      <Pressable onPress={onNew} style={[styles.primary, { backgroundColor: c.accent }]}>
        {icon('signByHand', 22, c.onAccent)}
        <Text style={{ color: c.onAccent, fontSize: 16, fontWeight: '700' }}>{list.length ? 'Draw a new signature' : 'Draw your signature'}</Text>
      </Pressable>
      <Pressable onPress={onWrite} hitSlop={6} style={styles.secondary}>
        {icon('pen', 20, c.accent)}
        <Text style={{ color: c.accent, fontSize: 15, fontWeight: '600' }}>Write directly on the page</Text>
      </Pressable>
    </>
  );
}

/** Everything signed in the document, page by page: go there, delete one, or all. */
export function SignedList({
  c,
  list,
  origin,
  page,
  signatures,
  onGo,
  onDelete,
  onClear,
  onWrite,
  onRevert,
  onCheck,
  onPage,
}: {
  c: Colors;
  list: Annotation[];
  origin: FileOrigin[];
  page: number;
  /** Digital signatures in the file. */
  signatures: number;
  onGo: (a: Annotation) => void;
  onDelete: (a: Annotation) => void;
  onClear: (which: Annotation[]) => void;
  onWrite: (which: Annotation[]) => void;
  onRevert: (o: FileOrigin) => void;
  onCheck: () => void;
  onPage: (page: number) => void;
}) {
  const { icon } = useReaderIcons();
  const [confirm, setConfirm] = useState(false);
  const inks = list.filter((a) => a.kind === 'ink').sort((a, b) => a.page - b.page || a.createdAt - b.createdAt);
  const signs = inks.filter(isSignature);
  const others = inks.filter((a) => !isSignature(a));
  const row = (a: Annotation) => (
    <View key={a.id} style={[styles.row, { borderColor: c.line }, a.page === page && { backgroundColor: c.chip }]}>
      <Pressable accessibilityLabel={`Go to the signature on page ${a.page + 1}`} style={styles.rowMain} onPress={() => onGo(a)}>
        <View style={[styles.thumb, { borderColor: c.line }]}>
          <SignaturePad shown={preview(a)} color={a.color} style={styles.preview} pointerEvents="none" />
        </View>
        <Text style={{ color: c.fg, fontSize: 16, fontWeight: '600' }}>Page {a.page + 1}</Text>
      </Pressable>
      <Pressable accessibilityLabel={`Delete the signature on page ${a.page + 1}`} onPress={() => onDelete(a)} hitSlop={8} style={styles.tool}>
        {icon('delete', 22, c.danger)}
      </Pressable>
    </View>
  );
  const last = origin[0];
  return (
    <>
      <Text style={[styles.title, { color: c.fg }]}>Signatures in this document</Text>
      <SheetScroll style={{ maxHeight: 460 }}>
        {!inks.length && !origin.length && !signatures && <Text style={{ color: c.dim, paddingVertical: 12 }}>Nothing signed yet.</Text>}
        {signs.length > 0 && <Text style={[styles.label, { color: c.dim }]}>On the pages, not in the PDF yet ({signs.length})</Text>}
        {signs.map(row)}
        {others.length > 0 && <Text style={[styles.label, { color: c.dim }]}>Other handwriting ({others.length})</Text>}
        {others.map(row)}
        {origin.length > 0 && <Text style={[styles.label, { color: c.dim }]}>Written into this copy</Text>}
        {origin.map((o, i) => {
          const pages = [...new Set(o.pages)].sort((a, b) => a - b);
          return (
            <View key={o.path} style={[styles.written, { borderColor: c.line }]}>
              <View style={styles.rowMain}>
                {icon(o.action === 'sign' ? 'certificate' : 'signByHand', 22, c.fg)}
                <View style={{ flex: 1 }}>
                  <Text style={{ color: c.fg, fontWeight: '600' }}>{o.action === 'sign' ? `Certificate: ${o.signer}` : `${o.pages.length} handwritten`}</Text>
                  <Text style={{ color: c.dim, fontSize: 13 }}>
                    {new Date(o.at).toLocaleString()}
                    {o.sent ? ' · sent' : ''}
                  </Text>
                </View>
              </View>
              <View style={styles.chips}>
                {pages.map((p) => (
                  <Pressable key={p} accessibilityLabel={`Go to page ${p + 1}`} onPress={() => onPage(p)} style={[styles.chip, { backgroundColor: c.chip }]}>
                    <Text style={{ color: c.accent, fontWeight: '700' }}>Page {p + 1}</Text>
                  </Pressable>
                ))}
              </View>
              {i === 0 &&
                (o.sent ? (
                  <Text style={{ color: c.dim, fontSize: 13 }}>Sent: it can no longer be taken back.</Text>
                ) : !o.inputExists ? (
                  <Text style={{ color: c.dim, fontSize: 13 }}>The file it was made from is gone, so it cannot be taken back.</Text>
                ) : (
                  <Pressable onPress={() => (confirm ? onRevert(last) : setConfirm(true))} hitSlop={6}>
                    <Text style={{ color: c.danger, fontWeight: '700' }}>
                      {confirm ? 'Yes: delete this copy and go back' : o.action === 'sign' ? 'Remove this signature…' : 'Move or remove these signatures…'}
                    </Text>
                    {confirm && (
                      <Text style={{ color: c.dim, fontSize: 13 }}>
                        This signed copy is deleted and the file before it opens{o.action === 'sign' ? '' : ', with the signatures free to move or delete'}.
                      </Text>
                    )}
                  </Pressable>
                ))}
            </View>
          );
        })}
      </SheetScroll>
      <View style={styles.actions}>
        {signs.length > 0 && (
          <Pressable onPress={() => onWrite(signs)} style={[styles.primary, styles.grow, { backgroundColor: c.accent }]}>
            <Text style={{ color: c.onAccent, fontSize: 16, fontWeight: '700' }}>Write into PDF</Text>
          </Pressable>
        )}
        {(signs.length > 0 || others.length > 0) && (
          <Pressable onPress={() => onClear(signs.length ? signs : others)} style={[styles.primary, styles.grow, { backgroundColor: c.chip }]}>
            <Text style={{ color: c.danger, fontSize: 16, fontWeight: '700' }}>{signs.length ? 'Clear all signatures' : 'Clear all handwriting'}</Text>
          </Pressable>
        )}
      </View>
      {signatures > 0 && (
        <Pressable onPress={onCheck} hitSlop={6} style={styles.secondary}>
          {icon('verify', 20, c.accent)}
          <Text style={{ color: c.accent, fontSize: 15, fontWeight: '600' }}>Check the digital signatures ({signatures})</Text>
        </Pressable>
      )}
    </>
  );
}

/** Handwriting of a page as a signature of its own, for a thumbnail (pages taken as A4). */
function preview(a: Annotation): SavedSignature {
  const ratio = 1.414;
  const strokes = a.ink?.strokes ?? [];
  let [l, t, r, b] = [1, 1, 0, 0];
  for (const s of strokes)
    for (let i = 0; i + 1 < s.length; i += 2) {
      l = Math.min(l, s[i]);
      r = Math.max(r, s[i]);
      t = Math.min(t, s[i + 1]);
      b = Math.max(b, s[i + 1]);
    }
  const pad = (a.ink?.width ?? 0.004) / 2;
  l -= pad;
  r += pad;
  t -= pad / ratio;
  b += pad / ratio;
  const w = Math.max(r - l, 0.001);
  const h = Math.max(b - t, 0.001);
  return { color: a.color, aspect: (h * ratio) / w, pen: (a.ink?.width ?? 0.004) / w, strokes: strokes.map((s) => s.map((v, i) => (i % 2 ? (v - t) / h : (v - l) / w))) };
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  head: { height: 56, flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16 },
  headSide: { minWidth: 72, paddingVertical: 8 },
  headEnd: { alignItems: 'flex-end' },
  title: { textAlign: 'center', fontSize: 18, fontWeight: '700', flexGrow: 1 },
  // Paper stays white in every theme: ink is seen as it will be.
  paper: { flex: 1, maxHeight: 440, marginHorizontal: 16, marginTop: 8, borderRadius: 16, borderWidth: 1, backgroundColor: '#ffffff', overflow: 'hidden' },
  baseline: { position: 'absolute', left: 28, right: 28, top: '68%', height: 1, backgroundColor: '#c9cdd2' },
  hint: { position: 'absolute', alignSelf: 'center', top: '45%', color: '#9aa0a6', fontSize: 18 },
  tools: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingVertical: 14 },
  swatch: { width: 30, height: 30, borderRadius: 15, borderWidth: 3 },
  divider: { width: 1, height: 24 },
  pen: { width: 34, height: 30, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
  tool: { width: 42, height: 42, alignItems: 'center', justifyContent: 'center' },
  off: { opacity: 0.3 },
  keep: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 10 },
  cardRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 8 },
  card: { flex: 1, height: 92, borderRadius: 14, borderWidth: 1, backgroundColor: '#ffffff', padding: 10 },
  preview: { flex: 1 },
  primary: { flexDirection: 'row', gap: 10, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  secondary: { flexDirection: 'row', gap: 8, alignItems: 'center', justifyContent: 'center', paddingVertical: 10 },
  label: { fontSize: 13, fontWeight: '600', paddingTop: 10, paddingBottom: 4 },
  row: { flexDirection: 'row', alignItems: 'center', borderBottomWidth: StyleSheet.hairlineWidth, borderRadius: 8 },
  rowMain: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 14, paddingVertical: 8 },
  thumb: { width: 96, height: 46, borderWidth: 1, borderRadius: 8, backgroundColor: '#ffffff', padding: 4 },
  written: { borderBottomWidth: StyleSheet.hairlineWidth, paddingBottom: 10, gap: 8 },
  chips: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
  chip: { paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16 },
  actions: { flexDirection: 'row', gap: 10 },
  grow: { flex: 1 },
});
