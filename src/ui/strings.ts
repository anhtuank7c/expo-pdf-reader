import { createContext, useContext } from 'react';

import type { LinkReason, PdfReaderLabels, SignOptions, UndoStep } from '../index';

const pageRange = (p: number[]) => (p.length === 1 ? `page ${p[0] + 1}` : `pages ${p[0] + 1}–${p[p.length - 1] + 1}`);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const KIND: Record<string, string> = { highlight: 'highlight', note: 'note', ink: 'handwriting', bookmark: 'bookmark', mixed: 'changes', file: 'file' };

/**
 * Every word the reader shows, in English. Pass the ones to change (another
 * language, other words) to `<Reader strings={…} />`; the rest stay English.
 * Pages are counted from 1 here (page 0 is "1").
 */
export const READER_STRINGS = {
  /* --- the bars ------------------------------------------------------------------------- */
  back: 'Back',
  opening: 'Opening…',
  /** Under the title: where the reader is. */
  subtitle: (page: number, count: number, chapter: string | null, textView: boolean) => `Page ${page} of ${count}${chapter ? ` · ${chapter}` : ''}${textView ? ' · text view' : ''}`,
  /** Screen-reader label for each page (its text is read after it); `{page}` and `{pageCount}` are filled in. */
  pageA11yLabel: 'Page {page} of {pageCount}',
  search: 'Search',
  contentsButton: 'Contents, bookmarks and notes',
  viewButton: 'View settings',
  more: 'More',
  tabs: { read: 'Read', annotate: 'Annotate', sign: 'Fill & Sign' },

  /* --- the tools at the bottom ---------------------------------------------------------- */
  autoScroll: 'Auto scroll',
  stop: 'Stop',
  askAI: 'Ask AI',
  aiNotAllowed: 'The publisher does not allow the AI assistant on this book',
  bookmarks: 'Bookmarks',
  bookmarksCount: (n: number) => `Bookmarks ${n}`,
  highlight: 'Highlight',
  highlightHint: 'Long press a word, drag the handles, then pick a color',
  pen: 'Pen',
  note: 'Note',
  undo: 'Undo',
  redo: 'Redo',
  sign: 'Sign',
  certificate: 'Certificate',
  /** The certificate action when the subscription grants trusted signing (a server-issued, timestamped signature). */
  trustedCertificate: 'Trusted signature',
  noCertificate: 'No certificate chosen',
  signed: 'Signed',
  signedCount: (n: number) => `Signed ${n}`,

  /* --- toasts --------------------------------------------------------------------------- */
  failed: (what: string, error: string) => `${what} failed: ${error}`,
  undone: 'Undone',
  undoneStep: (step: string) => `Undone: ${step}`,
  redoneStep: (step: string) => `Redone: ${step}`,
  /** One step of the history, as said after Undone: / Redone:. */
  step: (s: UndoStep) => {
    switch (s.action) {
      case 'add':
        return `${KIND[s.kind]} added`;
      case 'delete':
        return `${KIND[s.kind]} deleted`;
      case 'edit':
        return `${KIND[s.kind]} changed`;
      case 'stroke':
        return 'stroke';
      case 'group':
        return `${s.count} ${KIND[s.kind]}`;
      default:
        return s.action === 'sign' ? 'signature' : 'handwriting in the PDF';
    }
  },
  signatureUndone: 'Signature undone: the signed draft was deleted',
  handwritingUndone: 'Handwriting taken out of the PDF: the copy was deleted',
  pagesGoFrom: (count: number) => `Pages go from 1 to ${count}`,
  bookmarked: (page: number) => `Page ${page} bookmarked`,
  alreadyBookmarked: (page: number) => `Page ${page} is already bookmarked`,
  bookmarkRemoved: (page: number) => `Bookmark of page ${page} removed`,
  noteAdded: (page: number) => `Note added on page ${page}`,
  noteDeleted: 'Note deleted',
  emptyNoteDeleted: 'Empty note deleted',
  noteRemovedFromHighlight: 'Note removed from the highlight',
  noteRemoved: 'Note removed',
  bookmarkRemovedShort: 'Bookmark removed',
  copy: 'Copy',
  copied: 'Copied',
  answerCopied: 'Answer copied',
  deleted: (n: number) => `${n} deleted`,
  theEnd: 'The end',
  noTextHere: 'No text here to select. To put a note anywhere: Annotate → Note',
  /** The names of the actions, in "… failed". */
  actions: { bookmark: 'Bookmark', clear: 'Clear', delete: 'Delete', remove: 'Remove', restore: 'Restore', color: 'Color', saveNote: 'Save as note', undo: 'Undo' },

  /* --- hints over the page -------------------------------------------------------------- */
  tapToSign: 'Tap where the signature goes',
  tapToNote: 'Tap the page to place a note',
  cancel: 'Cancel',
  done: 'Done',

  /* --- password-protected PDFs ---------------------------------------------------------- */
  passwordTitle: 'Protected PDF',
  passwordPrompt: 'This document is password-protected.',
  passwordWrong: 'Wrong password. Try again.',
  passwordPlaceholder: 'Password',
  passwordOpen: 'Open',
  passwordNeeded: 'A password is needed to open this PDF.',
  nextPageIn: (time: string) => `Next page in ${time}`,
  wordsPerMinute: (n: number) => `${n} words/min`,
  secondsPerPage: (n: number) => `${n} s per page`,
  slower: 'Slower',
  faster: 'Faster',

  /* --- search --------------------------------------------------------------------------- */
  closeSearch: 'Close the search',
  searchPlaceholder: 'Search the text',
  previous: 'Previous',
  next: 'Next',
  searchHint: 'Accents optional: “thue” finds “thuế”',
  searching: (page: number, count: number | null, found: number) => `Searching… page ${page} of ${count ?? '?'}${found ? ` · ${found} found` : ''}`,
  hit: (n: number, total: number, more: boolean, page: number) => `${n} of ${total}${more ? '+' : ''} · page ${page}`,
  notFound: 'Not found',
  list: 'List',
  /** A page in a list: "p. 4". */
  pageShort: (page: number) => `p. ${page}`,

  /* --- the pen -------------------------------------------------------------------------- */
  inks: ['Blue', 'Black', 'Gray', 'Red', 'Pink', 'Purple', 'Sky', 'Teal', 'Green', 'Yellow', 'Orange', 'Brown'],
  ink: (name: string) => `${name} ink`,
  penSizes: ['Extra fine', 'Fine', 'Medium', 'Bold', 'Extra bold'],
  undoStroke: 'Undo stroke',

  /* --- signing -------------------------------------------------------------------------- */
  moveSignature: 'Drag to move. Pull the corner, or pinch, to resize.',
  notWrittenYet: (n: number) => `${plural(n, 'signature')} not in the PDF yet`,
  writeIntoPdf: 'Write into PDF',
  writing: 'Writing into the PDF…',
  written: 'Written into the PDF',
  nothingSigned: 'Nothing signed yet',
  signatureRemoved: 'Signature removed',
  signaturesFree: 'The signatures can be moved or deleted again',
  signing: 'Signing…',
  signedBy: (name: string) => `Signed by ${name}`,
  signatureDeleted: 'Signature deleted',
  savedSignatureDeleted: 'Saved signature deleted',
  oneFingerWrites: 'One finger writes, two fingers scroll and zoom',
  draftNote: 'Signed copy: a draft until you send it. Undo deletes it.',
  markedSent: 'Marked as sent: the signature can no longer be undone',
  iSentIt: 'I sent it',
  checkingCopy: 'Checking the copy…',
  /** The title of a copy the reader made. */
  copyTitle: (title: string, kind: 'signed' | 'signedByHand') => `${title} (${kind === 'signed' ? 'signed' : 'signed by hand'})`,
  /** Written in the certificate signature. */
  signReason: 'Content confirmed',
  signLocation: '',
  /** The words of the stamp drawn with a certificate signature (signPdf's stampLabels; by default the module's own). */
  stamp: undefined as SignOptions['stampLabels'],
  newSignature: 'New signature',
  useIt: 'Use it',
  signHere: 'Sign here',
  penColor: (color: string) => `Pen color ${color}`,
  penSize: (n: number) => `Pen ${n}`,
  clear: 'Clear',
  saveToUseAgain: 'Save to use again',
  saveToUseAgainDetail: 'On this phone only, encrypted. Never synced.',
  signTitle: 'Sign',
  pickSignature: 'Tap a signature to put it on this page. You can then drag it and resize it.',
  drawOnce: 'Draw your signature once, then put it on any page with a tap.',
  signatureN: (n: number) => `Signature ${n}`,
  deleteSignatureN: (n: number) => `Delete signature ${n}`,
  drawNew: 'Draw a new signature',
  drawYours: 'Draw your signature',
  writeOnPage: 'Write directly on the page',
  goToSignature: (page: number) => `Go to the signature on page ${page}`,
  deleteSignatureOn: (page: number) => `Delete the signature on page ${page}`,
  signaturesInDocument: 'Signatures in this document',
  nothingSignedYet: 'Nothing signed yet.',
  onPagesNotInPdf: (n: number) => `On the pages, not in the PDF yet (${n})`,
  otherHandwriting: (n: number) => `Other handwriting (${n})`,
  writtenIntoCopy: 'Written into this copy',
  certificateBy: (signer: string) => `Certificate: ${signer}`,
  handwrittenPages: (n: number) => `${n} handwritten`,
  sentSuffix: ' · sent',
  goToPage: (page: number) => `Go to page ${page}`,
  sentNoUndo: 'Sent: it can no longer be taken back.',
  sourceGone: 'The file it was made from is gone, so it cannot be taken back.',
  confirmRevert: 'Yes: delete this copy and go back',
  removeSignature: 'Remove this signature…',
  freeSignatures: 'Move or remove these signatures…',
  revertDetail: (sign: boolean) => `This signed copy is deleted and the file before it opens${sign ? '' : ', with the signatures free to move or delete'}.`,
  clearSignatures: 'Clear all signatures',
  clearHandwriting: 'Clear all handwriting',
  checkDigital: (n: number) => `Check the digital signatures (${n})`,

  /* --- the View sheet ------------------------------------------------------------------- */
  view: 'View',
  pageColor: 'Page color',
  looks: { day: 'Day', sepia: 'Sepia', night: 'Night', auto: 'Auto' },
  autoLook: 'Follows the phone’s dark theme (or night from 7 pm to 6 am).',
  layout: 'Layout',
  continuous: 'Continuous',
  verticalPages: 'Vertical pages',
  horizontalPages: 'Horizontal pages',
  facingPages: 'Facing pages',
  textView: 'Text view',
  textViewDetail: 'The text laid out again for the screen, at your size',
  points: (n: number) => `${n} pt`,
  serif: 'Serif',
  sans: 'Sans',
  keepAwake: 'Keep the screen on',
  minimap: 'Mini map',
  minimapDetail: 'The whole book on a rail at the side: chapters, notes, what you read; drag it to go anywhere',
  pageDirection: 'Page direction (this document)',
  leftToRight: 'Left to right',
  rightToLeft: 'Right to left',
  notesOnPage: 'Notes on the page',
  icons: 'Icons',
  text: 'Text',
  rotation: 'Rotation',
  rotations: { auto: 'Auto', portrait: 'Portrait', landscape: 'Landscape' },
  landscapeFull: 'Full screen when sideways',
  landscapeFullDetail: 'Turning the phone hides the bars; a tap brings them back',
  detect: 'Links, numbers and codes',
  detectDetail: 'Underline them and read QR codes on the pages',
  fullScreen: 'Full screen',
  fullScreenDetail: 'Hide the bars and read on the whole screen',
  gestures: 'Gestures',
  doubleTap: 'Double tap',
  doubleTapDetail: 'Zoom in; double tap again to zoom back out',
  tap: 'Tap',
  tapDetail: 'Full screen; tap again to bring the bars back',

  /* --- the Contents sheet --------------------------------------------------------------- */
  contents: 'Contents',
  goToPlaceholder: (count: number) => `Go to page (1–${count})`,
  goToThePage: 'Go to the page',
  go: 'Go',
  bookmarksTab: (n: number) => `Bookmarks (${n})`,
  notesTab: (n: number) => `Notes (${n})`,
  noOutline: 'This document has no table of contents. Bookmarks and notes are in the other tabs.',
  untitled: '(untitled)',
  pageBookmarked: (page: number) => `Page ${page} is bookmarked`,
  bookmarkPage: (page: number) => `Bookmark page ${page}`,
  bookmarkHint: 'Or triple-tap a page, or tap the ribbon in its top corner.',
  page: (page: number) => `Page ${page}`,
  removeBookmarkOf: (page: number) => `Remove the bookmark of page ${page}`,
  noBookmarks: 'No bookmarks yet.',
  hideDeleted: 'Hide deleted',
  recentlyDeleted: (n: number) => `Recently deleted (${n})`,
  deletedAt: (page: number, when: string) => `p. ${page} · deleted ${when}`,
  noLongerThere: 'it is no longer there',
  restoredOn: (page: number) => `Restored on page ${page}`,
  restore: 'Restore',
  noNotes: 'No notes yet: long press text to highlight it, or use Annotate.',
  /** The kinds of marks. */
  kinds: { highlight: 'Highlight', note: 'Note', ink: 'Handwriting', bookmark: 'Bookmark' },
  kindOnPage: (kind: string, page: number) => `${kind} · page ${page}`,
  kindDeleted: (kind: string) => `${kind} deleted`,

  /* --- the More sheet ------------------------------------------------------------------- */
  backup: 'Back up notes and bookmarks',
  backupDetail: 'To your account on the server',
  backedUp: (sent: number, received: number, refused: number, tooLarge: boolean) =>
    `Backed up ${sent}, received ${received}${refused ? `, ${refused} not backed up${tooLarge ? ' (too large)' : ''}` : ''}`,
  searchText: 'Search the text',
  accentsOptional: 'Accents optional',
  digitalSignatures: 'Digital signatures',
  inThisDocument: (n: number) => `${n} in this document`,
  noneYet: 'None yet',
  print: 'Print',
  closeDocument: 'Close the document',
  license: (kind: string, until: Date | null) => `License: ${kind}${until ? ` until ${until.toLocaleDateString()}` : ''}`,
  pagesRead: (count: number, read: number) => `${count} pages, ${read} read`,
  signatureCount: (n: number) => plural(n, 'digital signature'),

  /* --- a mark on the page --------------------------------------------------------------- */
  colorChanged: 'Color changed',
  editNote: 'Edit note',
  addNote: 'Add note',
  delete: 'Delete',
  noteOnHighlight: 'Note on the highlight',
  newNote: 'New note',
  notePlaceholderHighlight: 'What about this passage?',
  notePlaceholder: 'Write a note on the page…',
  color: (c: string) => `Color ${c}`,
  removeNote: 'Remove the note',
  deleteNote: 'Delete the note',
  edited: (when: string) => `Edited ${when}`,

  /* --- digital signatures --------------------------------------------------------------- */
  checking: 'Checking…',
  notSigned: 'This document is not signed.',
  validSignature: '✔ Valid signature',
  invalidSignature: (integrity: string) => `✖ ${integrity}`,
  untrustedIssuer: ' · issuer not among the trusted roots',
  untrustedUsage: ' · certificate not meant for signing documents',
  untrustedSha1: ' · SHA-1, no longer safe',
  byIssuer: (issuer: string) => `by ${issuer}`,
  reason: (r: string) => `Reason: ${r}`,
  coversWhole: 'Covers the whole document',
  earlierRevision: 'Signed an earlier revision: more was added after it',
  certNotValid: ' · certificate not valid at signing time',
  draftSent: 'This signed copy was sent: its signature can no longer be undone here.',
  draftNotSent: 'This signed copy is a draft until it is sent: Undo deletes it and goes back to the file before signing.',

  /* --- links ---------------------------------------------------------------------------- */
  linkKinds: { uri: 'Link', email: 'Email', address: 'Address', phone: 'Phone number', date: 'Date', launch: 'Opens a file or program', remote: 'Link to another document', code: 'Code' } as Record<string, string>,
  qrCode: 'QR code',
  barcode: 'Barcode',
  payment: ' · payment',
  call: 'Call',
  writeEmail: 'Write an email',
  addToCalendar: 'Add to calendar',
  showOnMap: 'Show on the map',
  open: 'Open',
  checkRecipient: 'Check the recipient before you pay: QR codes are easy to swap.',
  dangerousLink: '⚠ Dangerous link',
  beCareful: 'Be careful',
  reportedAs: (threats: string, source: string) => `Reported as ${threats} (${source})`,
  /** Why a link is risky; `text` is the English. */
  linkReason: (r: LinkReason, text: string) => text,
  opensProgram: 'This link opens a file or runs a program',
  checkingAddress: 'Checking the address…',
  notListed: 'Not on any list of dangerous sites',
  couldNotCheck: 'Could not check it online',
  /** Before a link is first sent to the book server to be checked. */
  checkOnlineDetail: 'Check it online? The address goes to the book server, which looks it up in lists of dangerous sites.',
  checkOnline: 'Check',
  alwaysCheck: 'Always check',
  openAnyway: 'Open anyway…',
  trustOpen: 'Yes, I trust it: open',

  /* --- selected text -------------------------------------------------------------------- */
  ask: 'Ask',

  /* --- the assistant -------------------------------------------------------------------- */
  assistant: 'Assistant',
  clearConversation: 'Clear the conversation',
  closeAssistant: 'Close the assistant',
  askAbout: 'Ask about what you are reading',
  askAboutDetail: 'It can also bookmark a page or write a note for you: just ask.',
  /** Asked once, before anything is sent to the assistant. */
  aiConsentTitle: 'Before you ask',
  aiConsentDetail: 'The pages you ask about (their text, or a picture of a scanned page), your question and the conversation are sent to the book server, which has an AI model (Claude, by Anthropic) answer. Nothing is sent until you agree.',
  aiConsentAgree: 'Agree',
  /** The pages a question is about: "Page 4", "Pages 4–8". */
  pageRange: (pages: number[]) => cap(pageRange(pages)),
  summarizePages: (pages: number[]) => `Summarize ${pageRange(pages)}`,
  readingPages: (pages: number[]) => `Reading ${pageRange(pages)}…`,
  askAboutPages: (pages: number[]) => `Ask about ${pageRange(pages)}`,
  explain: (text: string) => `Explain “${text}”`,
  noteSummary: 'Put a short summary in a note on this page',
  noteSummaryPrompt: (page: number) => `Write a short summary of page ${page} in a note on that page.`,
  bookmarkBest: 'Bookmark the most important page',
  bookmarkBestPrompt: 'Which of these pages matters most? Bookmark it.',
  opened: 'Opened',
  undoneSuffix: ' · undone',
  saveAsNote: 'Save as note',
  savedAsNote: (page: number) => `Saved as a note on page ${page}`,
  tryAgain: 'Try again',
  summarize: 'Summarize',
  explainSelection: 'Explain selection',
  send: 'Send',
  next5: 'Next 5 pages',
  chapter: (n: number) => `Chapter (${n} pages)`,
  declined: 'The assistant declined to answer this.',

  /** The sheets: the shade behind one, and its handle. */
  closeSheet: 'Close',
  sheetHandle: 'Drag up for more, down to close',

  /** An error from the module, as shown (its message is English). */
  error: (message: string, code?: string) => message,
  /** Words drawn by the page view itself (the mini map's bubble and card, a page that failed). */
  pageLabels: undefined as PdfReaderLabels | undefined,
};

export type ReaderStrings = typeof READER_STRINGS;

const Strings = createContext<ReaderStrings>(READER_STRINGS);
export const StringsProvider = Strings.Provider;
export const useStrings = () => useContext(Strings);
