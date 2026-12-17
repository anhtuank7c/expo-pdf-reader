/** A highlight, a note written on the page, handwriting, or a bookmark. Stored on the phone (SQLite). */
export type Annotation = {
  /** Empty to create one. */
  id: string;
  /** The document: `docKey` from `onLoad`. */
  doc: string;
  page: number;
  kind: 'highlight' | 'note' | 'ink' | 'bookmark';
  /** #RRGGBB */
  color: string;
  /** Highlight boxes, normalized to the page: [left, top, right, bottom], 0..1 from the top left. */
  rects: [number, number, number, number][];
  /** The highlighted text. */
  text: string;
  /** What the reader wrote (a note, or the note of a highlight; a bookmark's title). */
  note: string;
  /** Handwriting: strokes of x, y pairs (normalized), width as a fraction of the page width. */
  ink: { width: number; strokes: number[][] } | null;
  /** Where a note sits on the page (its top left, normalized). */
  x: number;
  y: number;
  createdAt: number;
  updatedAt: number;
  deleted: boolean;
};

/**
 * One reason a link looks suspicious, for the app's own words. `params`:
 * scheme {scheme}, hiddenHost {host}, port {port}, download {ext},
 * shownMismatch {shown, host}, international {name}, riskyTld {tld},
 * lookalike {brand, site}; the others have none. `deviation`: ß or ς in the
 * name, which browsers read differently; `attach`: a mailto: that attaches a
 * file of the phone (left out when opened).
 */
export type LinkReason = {
  code:
    | 'scheme'
    | 'malformed'
    | 'hiddenHost'
    | 'noHost'
    | 'noAddress'
    | 'http'
    | 'port'
    | 'download'
    | 'shownMismatch'
    | 'ipAddress'
    | 'international'
    | 'mixedScripts'
    | 'shortener'
    | 'riskyTld'
    | 'long'
    | 'lookalike'
    | 'opensProgram'
    | 'deviation'
    | 'attach';
  params: Record<string, string>;
};

/** What the phone makes of a link, from its form alone (LinkSafety). */
export type LinkSafety = {
  /** `danger`: not opened unless the reader insists; `caution`: worth a look; `safe`: nothing suspicious in its form. */
  level: 'safe' | 'caution' | 'danger';
  /** Why, in plain words (English; empty when safe). */
  reasons: string[];
  /** The same reasons, in order, as codes to put in the app's own words. */
  details: LinkReason[];
  scheme: string;
  /** Where the link really goes. */
  host?: string;
  /** The domain the page shows over the link, when it shows one. */
  shownHost?: string;
};

/** The server's verdict on a link (block list, Google Safe Browsing). */
export type LinkCheck = { verdict: 'safe' | 'malicious' | 'unknown'; threats?: string[]; source: string; blocked?: string };

/** Something on a page that can be tapped: a link, an address, a number, a date, a code. */
export type PageTarget = {
  /** uri, page (another page of the document), email, phone, date (value: YYYY-MM-DD), launch / remote (never followed), code */
  kind: 'uri' | 'page' | 'email' | 'phone' | 'address' | 'date' | 'launch' | 'remote' | 'code' | 'other';
  value: string;
  /** What the page shows there. */
  text: string;
  /** link: the document's own link; text: found in its text; code: a QR code or barcode on the page. */
  source: 'link' | 'text' | 'code';
  /** For codes: QR_CODE, EAN_13, CODE_128… */
  format?: string;
  /** For codes: what it holds. */
  contentType?: 'url' | 'payment' | 'wifi' | 'contact' | 'email' | 'phone' | 'scheme' | 'text';
  rects: [number, number, number, number][];
  page: number;
  safety?: LinkSafety;
  /** For payment codes (VietQR / EMVCo): name, bank (BIN), account, amount, currency, purpose, city. */
  payment?: Record<string, string>;
};

/** A step that undo or redo would take back or do again. */
export type UndoStep =
  | { action: 'add' | 'edit' | 'delete' | 'stroke'; kind: Annotation['kind']; page: number; id: string }
  | { action: 'group'; kind: Annotation['kind'] | 'mixed'; count: number }
  /** Signing a copy (digitally, or handwriting written into it). */
  | { action: 'sign' | 'handwriting'; kind: 'file'; file: string; sent: boolean };

/**
 * A signature drawn once: strokes of x, y pairs from 0 to 1 over its own box.
 * `aspect`: the box's height over its width; `pen`: the pen's width over the box's.
 */
export type SavedSignature = { id?: string; color: string; aspect: number; pen: number; strokes: number[][]; createdAt?: number };

/** How a copy was made: what was put in it, on which pages, and from which file. */
export type FileOrigin = {
  path: string;
  action: 'sign' | 'handwriting';
  input: string;
  inputExists: boolean;
  /** Marked as sent: it can no longer be taken back. */
  sent: boolean;
  signer: string;
  at: number;
  pages: number[];
};

/** What a library shows of a document without opening it in a reader. */
export type DocumentCover = {
  /** Annotation key (`docKey`), for `Annotations.progress`. */
  key: string;
  pageCount: number;
  /** Height of the first page over its width. */
  aspect: number;
  /** #RRGGBB, taken from the cover. */
  color: string;
  /** `PdfCover` has something to show. */
  hasCover: boolean;
  /** The cover as an image file; empty for sealed books, whose cover only `PdfCover` can draw. */
  cover: string;
  signatures: number;
};

export type HistoryState = { doc: string; canUndo: boolean; canRedo: boolean; undo: UndoStep | null; redo: UndoStep | null };

/** What was undone. For signing: the copy was deleted, reopen `reopen`. */
export type UndoResult = UndoStep & { reopen?: string; removed?: string };

export type ReadingProgress ={ page: number; pageCount: number; readPages: number; updatedAt: number };

/** A digital signature of the document, checked on the phone. */
export type PdfSignature = {
  index: number;
  subFilter: string;
  reason: string;
  /** Signing time (ms): the signed attribute, else /M. */
  signingTime?: number | null;
  time?: number | null;
  /**
   * `valid`: the signed revision is exactly as signed and the signature
   * matches the signer's certificate. `invalid`: changed after signing, or a
   * wrong signature. `unsupported` / `unreadable`: could not be checked.
   */
  integrity: 'valid' | 'invalid' | 'unsupported' | 'unreadable';
  problem?: string | null;
  /** false: more was appended after this signature (often further signatures). */
  coversWholeDocument?: boolean;
  revisionLength?: number;
  signer?: {
    name: string | null;
    organization: string | null;
    unit: string | null;
    locality: string | null;
    /** Vietnamese certificates: "MST:<tax code>" or "CCCD:<id>". */
    id: string | null;
    email: string | null;
  };
  issuer?: string | null;
  serial?: string;
  validFrom?: number;
  validTo?: number;
  certificateValidAtSigning?: boolean | null;
  /** Names of the chain, signer first. */
  chain?: string[];
  /**
   * The chain leads to a root the system ships (not one a user installed on
   * Android), or to one of `trustedRoots`; the certificate is meant for
   * signing; and the digest is not SHA-1.
   */
  trusted?: boolean;
  /** Why not trusted: `issuer` (no trusted root), `usage` (e.g. a web server's certificate), `sha1`. */
  untrusted?: 'issuer' | 'usage' | 'sha1' | null;
  digest?: string;
  algorithm?: string;
  docMdp?: number | null;
};

export type PrintOptions = {
  /** Name of the print job, shown in the system print dialog and the printer queue. Defaults to the file name. */
  jobName?: string;
};

/**
 * What to print: a file path (or a `file://` URL), or a PDF held in memory —
 * `{ base64 }` (the bytes as base64, no `data:` prefix) or `{ data }` (the raw
 * bytes). An in-memory source suits a document the app builds at runtime, such
 * as an in-app bill or receipt, with nothing written to disk.
 */
export type PrintSource = string | { base64: string } | { data: Uint8Array };

/**
 * An image to print: a file path (or a `file://` URL) to a PNG or JPEG, or the
 * image held in memory as `{ base64 }` or `{ data }`. For a QR code, barcode or
 * label the app renders in memory. The image is scaled to fit the page, keeping
 * its aspect ratio.
 */
export type ImageSource = string | { base64: string } | { data: Uint8Array };

/** The outcome of a print request: `completed` is false when the user dismissed the dialog without printing. */
export type PrintResult = { completed: boolean };

/**
 * One source for {@link mergePdfs}: a file path (or a `file://` URL), or an
 * object with the path plus `password` (to open a protected PDF) and `pages`
 * (0-based page indices to take, in the order given; omit for the whole file).
 */
export type MergeInput = string | { path: string; password?: string; pages?: number[] };

export type SignOptions = {
  /** Page of the visible stamp (0-based). */
  page: number;
  /** Where the stamp goes, normalized: [left, top, right, bottom]. null: an invisible signature. */
  rect: [number, number, number, number] | null;
  reason?: string;
  location?: string;
  contact?: string;
  /** The document's `docKey`: signing becomes an undo step on it (until `markSent`). */
  doc?: string;
  /** For a password-protected PDF: the password it was opened with (to encrypt the appended signature as the rest of the file is). */
  documentPassword?: string;
  /**
   * The words on the visible stamp. Defaults (Vietnamese): `Ký bởi: {name}`,
   * `Ngày ký: {date}`, `Lý do: {reason}`, and `dd/MM/yyyy HH:mm` for the date.
   */
  stampLabels?: { signedBy?: string; date?: string; reason?: string; dateFormat?: string };
} & (
  /**
   * Trusted signing: a key the device holds in secure hardware, certified on
   * demand by the subscription server's CA (needs the `signing` feature, see
   * {@link secureSubscription}), and timestamped so the signature stays valid
   * after that short-lived certificate expires. The chains and their revocation
   * data are embedded in the PDF (a DSS), so it also verifies offline long after
   * the certificate expires (PAdES-LT). A document timestamp is then appended in
   * a second revision, anchoring the whole document in time so it can be
   * archived and re-timestamped as algorithms age (PAdES-LTA). Requires
   * {@link secureLogin}.
   */
  | { trusted: true }
  /** A certificate of the system (Android) or the app's Keychain (iOS), from `chooseCertificate()`. */
  | { alias: string }
  /** A .p12 / .pfx file and its password. */
  | { pkcs12: string; password: string }
);
