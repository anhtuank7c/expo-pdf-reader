import { useReaderIcons, type ReaderIconName } from '../index';
import { useRef, useState, type ReactNode } from 'react';
import { ActivityIndicator, Keyboard, Pressable, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';

import { SheetScroll, useSheet } from './BottomSheet';
import { useStrings } from './strings';

export type Colors = { bar: string; fg: string; dim: string; accent: string; onAccent: string; line: string; chip: string; sheet: string; danger: string };

/** Something the assistant did in the document, shown under its answer. */
export type Done = { key: string; kind: 'note' | 'bookmark' | 'goto'; page: number; text: string; id?: string; undone?: boolean };

export type ChatTurn = { role: 'user' | 'assistant'; text: string; pages: number[]; done?: Done[]; failed?: boolean };
export type Scope = 'page' | 'next5' | 'chapter';

type Props = {
  c: Colors;
  turns: ChatTurn[];
  busy: boolean;
  error?: string;
  cost: number;
  scope: Scope;
  scopes: { id: Scope; label: string }[];
  /** Pages the next question is about. */
  pages: number[];
  selection: string;
  canCopy: boolean;
  /** The person agreed to send pages to the assistant; until then nothing can be asked. */
  consented: boolean;
  onConsent: () => void;
  onScope: (s: Scope) => void;
  onAsk: (question: string) => void;
  onSummary: () => void;
  onExplain: () => void;
  onRetry: () => void;
  onGoTo: (page: number) => void;
  onSaveNote: (turn: ChatTurn) => void;
  onBookmark: (page: number) => void;
  onCopy: (text: string) => void;
  onUndo: (d: Done) => void;
  onClear: () => void;
  onClose: () => void;
};

/**
 * The assistant, in a tall bottom sheet: it opens over the lower half of the
 * page (the page stays readable above it, and follows the page references
 * tapped) and drags up to the whole screen.
 */
export function Assistant(props: Props) {
  const { c, turns, busy, error, pages, selection } = props;
  const { icon } = useReaderIcons();
  const T = useStrings();
  const sheet = useSheet();
  const [text, setText] = useState('');
  const lastY = useRef(0);
  const s = makeStyles(c);

  const send = () => {
    const q = text.trim();
    if (!q || busy) return;
    setText('');
    props.onAsk(q);
  };
  const goTo = (page: number) => {
    Keyboard.dismiss();
    sheet.lower();
    props.onGoTo(page);
  };

  return (
    <View style={s.root}>
      <View style={s.header}>
        <Text style={s.title}>{T.assistant}</Text>
        {props.cost > 0 && <Text style={s.cost}>~${props.cost.toFixed(3)}</Text>}
        <View style={s.grow} />
        {turns.length > 0 && <HeaderButton name="delete" label={T.clearConversation} c={c} onPress={props.onClear} />}
        <HeaderButton name="close" label={T.closeAssistant} c={c} onPress={props.onClose} />
      </View>

      <SheetScroll
        style={s.grow}
        contentContainerStyle={s.messages}
        keyboardShouldPersistTaps="handled"
        // A new answer is read from its start, not its end.
        onContentSizeChange={() => sheet.scrollTo(Math.max(0, lastY.current - 8))}
      >
        {!props.consented && (
          <View style={s.empty}>
            <Text style={s.emptyTitle}>{T.aiConsentTitle}</Text>
            <Text style={s.dim}>{T.aiConsentDetail}</Text>
            <Pressable onPress={props.onConsent} style={[s.send, s.agree]} accessibilityRole="button">
              <Text style={{ color: c.onAccent, fontSize: 15, fontWeight: '600' }}>{T.aiConsentAgree}</Text>
            </Pressable>
          </View>
        )}
        {props.consented && turns.length === 0 && (
          <View style={s.empty}>
            <Text style={s.emptyTitle}>{T.askAbout}</Text>
            <Text style={s.dim}>{T.askAboutDetail}</Text>
            <Suggestion c={c} label={T.summarizePages(pages)} onPress={props.onSummary} />
            {!!selection && <Suggestion c={c} label={T.explain(`${selection.slice(0, 40)}${selection.length > 40 ? '…' : ''}`)} onPress={props.onExplain} />}
            <Suggestion c={c} label={T.noteSummary} onPress={() => props.onAsk(T.noteSummaryPrompt(pages[0] + 1))} />
            <Suggestion c={c} label={T.bookmarkBest} onPress={() => props.onAsk(T.bookmarkBestPrompt)} />
          </View>
        )}
        {turns.map((t, i) => (
          <View
            key={i}
            onLayout={(e) => {
              if (i === turns.length - 1) lastY.current = e.nativeEvent.layout.y;
            }}
          >
            {t.role === 'user' ? (
              <View style={s.mine}>
                <Text style={s.mineText}>{t.text}</Text>
                <Text style={s.mineMeta}>{T.pageRange(t.pages)}</Text>
              </View>
            ) : (
              <View style={s.answer}>
                <Markdown text={t.text} c={c} onPage={goTo} canCopy={props.canCopy} />
                {t.done?.map((d) => (
                  <View key={d.key} style={[s.done, d.undone && { opacity: 0.5 }]}>
                    {icon(d.kind === 'note' ? 'note' : d.kind === 'bookmark' ? 'bookmarked' : 'next', 20, c.accent)}
                    <Pressable style={s.grow} onPress={() => goTo(d.page)}>
                      <Text style={s.doneTitle}>
                        {T.kindOnPage(d.kind === 'note' ? T.kinds.note : d.kind === 'bookmark' ? T.kinds.bookmark : T.opened, d.page + 1)}
                        {d.undone ? T.undoneSuffix : ''}
                      </Text>
                      {!!d.text && (
                        <Text style={s.dim} numberOfLines={2}>
                          {d.text}
                        </Text>
                      )}
                    </Pressable>
                    {!!d.id && !d.undone && (
                      <Pressable onPress={() => props.onUndo(d)} hitSlop={10}>
                        <Text style={s.link}>{T.undo}</Text>
                      </Pressable>
                    )}
                  </View>
                ))}
                {!t.failed && (
                  <View style={s.actions}>
                    <Action c={c} name="note" label={T.saveAsNote} onPress={() => props.onSaveNote(t)} />
                    <Action c={c} name="bookmark" label={T.kinds.bookmark} onPress={() => props.onBookmark(t.pages[0])} />
                    {props.canCopy && <Action c={c} name="copy" label={T.copy} onPress={() => props.onCopy(t.text)} />}
                  </View>
                )}
              </View>
            )}
          </View>
        ))}
        {busy && (
          <View style={s.busy}>
            <ActivityIndicator color={c.accent} />
            <Text style={s.dim}>{T.readingPages(pages)}</Text>
          </View>
        )}
        {!!error && (
          <View style={s.error}>
            <Text style={[s.grow, { color: c.danger }]}>{error}</Text>
            <Pressable onPress={props.onRetry} hitSlop={8}>
              <Text style={s.link}>{T.tryAgain}</Text>
            </Pressable>
          </View>
        )}
      </SheetScroll>

      {props.consented && (
        <View style={s.composer}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={s.scopes}>
            {props.scopes.map((x) => (
              <Pressable key={x.id} onPress={() => props.onScope(x.id)} style={[s.scope, props.scope === x.id && s.scopeOn]}>
                <Text style={[s.scopeText, props.scope === x.id && { color: c.onAccent }]}>{x.label}</Text>
              </Pressable>
            ))}
            {turns.length > 0 && (
              <Pressable onPress={props.onSummary} disabled={busy} style={s.scope}>
                <Text style={s.scopeText}>{T.summarize}</Text>
              </Pressable>
            )}
            {turns.length > 0 && !!selection && (
              <Pressable onPress={props.onExplain} disabled={busy} style={s.scope}>
                <Text style={s.scopeText}>{T.explainSelection}</Text>
              </Pressable>
            )}
          </ScrollView>
          <View style={s.inputRow}>
            <TextInput style={s.input} value={text} onChangeText={setText} multiline placeholder={T.askAboutPages(pages)} placeholderTextColor={c.dim} />
            <Pressable onPress={send} disabled={busy || !text.trim()} style={[s.send, (busy || !text.trim()) && { opacity: 0.35 }]} accessibilityLabel={T.send}>
              {icon('send', 22, c.onAccent)}
            </Pressable>
          </View>
        </View>
      )}
    </View>
  );
}

function HeaderButton({ name, label, c, onPress }: { name: ReaderIconName; label: string; c: Colors; onPress: () => void }) {
  const { icon } = useReaderIcons();
  return (
    <Pressable onPress={onPress} style={fixed.headerButton} accessibilityLabel={label}>
      {icon(name, 22, c.dim)}
    </Pressable>
  );
}

function Suggestion({ c, label, onPress }: { c: Colors; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} style={[fixed.suggestion, { borderColor: c.line }]}>
      <Text style={{ color: c.fg, fontSize: 15 }}>{label}</Text>
    </Pressable>
  );
}

function Action({ c, name, label, onPress }: { c: Colors; name: ReaderIconName; label: string; onPress: () => void }) {
  const { icon } = useReaderIcons();
  return (
    <Pressable onPress={onPress} hitSlop={4} style={fixed.action}>
      {icon(name, 18, c.dim)}
      <Text style={{ color: c.dim, fontSize: 13 }}>{label}</Text>
    </Pressable>
  );
}

/* --- the answer's Markdown: headings, lists, bold, code; pages cited can be tapped --------- */

const CITE = /\((?:tr|trang|p|pp|page|pages)\.?\s*(\d+(?:\s*[-–,]\s*\d+)*)\)/gi;

function inline(text: string, c: Colors, onPage: (p: number) => void): ReactNode[] {
  const out: ReactNode[] = [];
  const styled = (t: string, key: string) =>
    t.split(/(\*\*[^*]+\*\*|`[^`]+`)/g).map((part, i) =>
      part.startsWith('**') && part.endsWith('**') && part.length > 4 ? (
        <Text key={`${key}-${i}`} style={{ fontWeight: '700' }}>
          {part.slice(2, -2)}
        </Text>
      ) : part.startsWith('`') && part.endsWith('`') && part.length > 2 ? (
        <Text key={`${key}-${i}`} style={{ fontFamily: 'monospace' }}>
          {part.slice(1, -1)}
        </Text>
      ) : (
        part
      ),
    );
  let at = 0;
  for (const m of text.matchAll(CITE)) {
    out.push(...styled(text.slice(at, m.index), `t${at}`));
    const page = parseInt(m[1], 10) - 1;
    out.push(
      <Text key={`c${m.index}`} style={{ color: c.accent, fontWeight: '600' }} onPress={() => onPage(page)}>
        {m[0]}
      </Text>,
    );
    at = m.index + m[0].length;
  }
  out.push(...styled(text.slice(at), `t${at}`));
  return out;
}

function Markdown({ text, c, onPage, canCopy }: { text: string; c: Colors; onPage: (p: number) => void; canCopy: boolean }) {
  const base = { color: c.fg, fontSize: 16, lineHeight: 24 };
  return (
    <View style={{ gap: 8 }}>
      {text.split('\n').map((raw, i) => {
        const line = raw.trim();
        if (!line) return null;
        const head = line.match(/^#{1,6}\s+(.*)$/);
        if (head)
          return (
            <Text key={i} selectable={canCopy} style={[base, { fontWeight: '700', marginTop: 4 }]}>
              {inline(head[1].replace(/\*\*/g, ''), c, onPage)}
            </Text>
          );
        const item = line.match(/^([-*•]|\d+[.)])\s+(.*)$/);
        if (item)
          return (
            <View key={i} style={{ flexDirection: 'row', gap: 8, paddingStart: Math.min(3, Math.floor((raw.length - raw.trimStart().length) / 2)) * 14 }}>
              <Text style={[base, { color: c.dim }]}>{/\d/.test(item[1]) ? item[1] : '•'}</Text>
              <Text selectable={canCopy} style={[base, { flex: 1 }]}>
                {inline(item[2], c, onPage)}
              </Text>
            </View>
          );
        return (
          <Text key={i} selectable={canCopy} style={base}>
            {inline(line, c, onPage)}
          </Text>
        );
      })}
    </View>
  );
}

/** An answer as the plain text of a note. */
export const plainText = (md: string) =>
  md
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/^\s*[-*]\s+/gm, '• ')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .trim();

const fixed = StyleSheet.create({
  headerButton: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  suggestion: { borderWidth: 1, borderRadius: 12, paddingHorizontal: 14, paddingVertical: 12 },
  action: { flexDirection: 'row', alignItems: 'center', gap: 5, minHeight: 36 },
});

const makeStyles = (c: Colors) =>
  StyleSheet.create({
    // The sheet's body has a 20 pt margin each side: the lines and chips go edge to edge.
    root: { flex: 1, marginHorizontal: -20 },
    header: { flexDirection: 'row', alignItems: 'center', paddingStart: 20, paddingEnd: 8, gap: 8, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: c.line },
    title: { color: c.fg, fontSize: 17, fontWeight: '700' },
    cost: { color: c.dim, fontSize: 12 },
    grow: { flex: 1 },
    messages: { paddingHorizontal: 20, paddingVertical: 16, gap: 18 },
    empty: { gap: 10 },
    agree: { alignSelf: 'flex-start', width: undefined, paddingHorizontal: 20 },
    emptyTitle: { color: c.fg, fontSize: 18, fontWeight: '700' },
    dim: { color: c.dim },
    mine: { alignSelf: 'flex-end', maxWidth: '86%', backgroundColor: c.accent, borderRadius: 16, borderBottomEndRadius: 4, paddingHorizontal: 14, paddingVertical: 9 },
    mineText: { color: c.onAccent, fontSize: 16, lineHeight: 22 },
    mineMeta: { color: c.onAccent, opacity: 0.75, fontSize: 11, marginTop: 2 },
    answer: { gap: 10 },
    actions: { flexDirection: 'row', flexWrap: 'wrap', gap: 18 },
    done: { flexDirection: 'row', alignItems: 'center', gap: 10, backgroundColor: c.chip, borderRadius: 12, padding: 10 },
    doneTitle: { color: c.fg, fontWeight: '600' },
    link: { color: c.accent, fontWeight: '700' },
    busy: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    error: { flexDirection: 'row', alignItems: 'center', gap: 12, backgroundColor: c.chip, borderRadius: 12, padding: 12 },
    composer: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: c.line, paddingTop: 8, gap: 8 },
    scopes: { gap: 8, paddingHorizontal: 20 },
    scope: { backgroundColor: c.chip, borderRadius: 16, paddingHorizontal: 12, paddingVertical: 7 },
    scopeOn: { backgroundColor: c.accent },
    scopeText: { color: c.fg, fontSize: 13, fontWeight: '600' },
    inputRow: { flexDirection: 'row', alignItems: 'flex-end', gap: 8, paddingHorizontal: 16 },
    input: { flex: 1, minHeight: 44, maxHeight: 120, backgroundColor: c.chip, borderRadius: 22, paddingHorizontal: 16, paddingVertical: 10, color: c.fg, fontSize: 16 },
    send: { width: 44, height: 44, borderRadius: 22, backgroundColor: c.accent, alignItems: 'center', justifyContent: 'center' },
  });
