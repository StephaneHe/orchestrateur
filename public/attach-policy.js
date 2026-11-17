// Chat attachment policy (0.108.0), shared by the browser and the server:
// accepted types, size cap and the user-facing refusal text. Like turn-core.js,
// no import/export: it sets globalThis.AttachPolicy so server.js can import it
// and the dashboard can load it with a plain <script>.
// 0.184.0: documents too (PDF, DOCX, TXT, MD, XLSX, CSV). They travel like
// videos — by path, read by the musician with the Read tool — never as image
// content blocks.
(function () {
  const MB = 1024 * 1024;
  const MAX_BYTES = 500 * MB;

  // MIME → stored extension. Order is the order shown in messages.
  const MIME_EXT = [
    ['image/png',          '.png'],
    ['image/jpeg',         '.jpg'],
    ['image/webp',         '.webp'],
    ['image/gif',          '.gif'],
    ['video/mp4',          '.mp4'],
    ['video/webm',         '.webm'],
    ['video/quicktime',    '.mov'],
    ['video/x-matroska',   '.mkv'],
    ['application/pdf',    '.pdf'],
    ['application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.docx'],
    ['text/plain',         '.txt'],
    ['text/markdown',      '.md'],
    ['application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', '.xlsx'],
    ['text/csv',           '.csv'],
  ];
  const MIME_TO_EXT = new Map(MIME_EXT);

  // Other spellings browsers / OSes give for the same formats.
  const MIME_ALIASES = new Map([
    ['image/jpg',            'image/jpeg'],
    ['video/matroska',       'video/x-matroska'],
    ['video/mkv',            'video/x-matroska'],
    ['application/x-matroska', 'video/x-matroska'],
    ['text/x-markdown',      'text/markdown'],
    ['application/csv',      'text/csv'],
    ['text/comma-separated-values', 'text/csv'],
    ['application/x-pdf',    'application/pdf'],
  ]);

  // Browsers often give no type (or a generic / wrong one: .mkv on Windows,
  // .csv announced as application/vnd.ms-excel, .md as text/plain), so the
  // extension decides when the type does not.
  const EXT_TO_MIME = new Map([
    ['png', 'image/png'], ['jpg', 'image/jpeg'], ['jpeg', 'image/jpeg'],
    ['webp', 'image/webp'], ['gif', 'image/gif'],
    ['mp4', 'video/mp4'], ['webm', 'video/webm'], ['mov', 'video/quicktime'],
    ['mkv', 'video/x-matroska'],
    ['pdf', 'application/pdf'],
    ['docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['txt', 'text/plain'], ['md', 'text/markdown'], ['markdown', 'text/markdown'],
    ['xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'],
    ['csv', 'text/csv'],
  ]);
  // Types too vague to override a known extension.
  const GENERIC_TYPES = new Set(['', 'application/octet-stream', 'text/plain']);

  const FORMATS_TEXT = 'images (PNG/JPG/WEBP/GIF), vidéos (MP4/WEBM/MOV/MKV) et documents (PDF/DOCX/TXT/MD/XLSX/CSV)';
  const LIMIT_TEXT = `${MAX_BYTES / MB} Mo`;

  function normalizeMime(mime) {
    const m = String(mime || '').split(';')[0].trim().toLowerCase();
    return MIME_ALIASES.get(m) || m;
  }

  function extOf(name) {
    const m = /\.([A-Za-z0-9]+)$/.exec(String(name || ''));
    return m ? m[1].toLowerCase() : '';
  }

  // The canonical MIME for a file {name, type}, or '' when not accepted.
  function mediaTypeOf(file) {
    const t = normalizeMime(file && file.type);
    const byExt = EXT_TO_MIME.get(extOf(file && file.name)) || '';
    if (byExt && GENERIC_TYPES.has(t)) return byExt;
    if (MIME_TO_EXT.has(t)) return t;
    return byExt;
  }

  // 'image' | 'video' | 'document' for an accepted canonical MIME, '' otherwise.
  function kindOf(mime) {
    const t = normalizeMime(mime);
    if (!MIME_TO_EXT.has(t)) return '';
    if (t.startsWith('image/')) return 'image';
    if (t.startsWith('video/')) return 'video';
    return 'document';
  }

  function formatSize(bytes) {
    const n = Number(bytes) || 0;
    if (n >= MB) return `${(n / MB).toFixed(n >= 100 * MB ? 0 : 1).replace('.', ',')} Mo`;
    return `${Math.ceil(n / 1024)} Ko`;
  }

  function tooBigText(name, size) {
    const who = name ? `${name} ` : 'Fichier ';
    const shown = formatSize(size);
    const got = size != null ? `(${shown === LIMIT_TEXT ? `plus de ${shown}` : shown}) ` : '';
    return `${who}${got}trop volumineux : limite ${LIMIT_TEXT} par pièce jointe.`;
  }

  function unsupportedText(names) {
    const list = [].concat(names || []).filter(Boolean).join(', ');
    return `Type non supporté${list ? ` : ${list}` : ''} — accepté : ${FORMATS_TEXT}, ${LIMIT_TEXT} max.`;
  }

  // Client-side check of one File-like {name, type, size}.
  function check(file) {
    const mediaType = mediaTypeOf(file);
    if (!mediaType) return { ok: false, reason: 'type', message: unsupportedText([file && file.name]) };
    if (Number(file.size) > MAX_BYTES) {
      return { ok: false, reason: 'size', mediaType, message: tooBigText(file.name, file.size) };
    }
    const kind = kindOf(mediaType);
    return { ok: true, mediaType, kind, isVideo: kind === 'video', isDocument: kind === 'document' };
  }

  // `accept` attribute of the file picker: every accepted MIME and extension.
  const ACCEPT_ATTR = [...MIME_TO_EXT.keys(), ...[...EXT_TO_MIME.keys()].map(e => `.${e}`)].join(',');

  globalThis.AttachPolicy = {
    MAX_BYTES, LIMIT_TEXT, FORMATS_TEXT, ACCEPT_ATTR,
    MIME_TO_EXT, EXT_TO_MIME,
    normalizeMime, mediaTypeOf, kindOf, extOf, formatSize,
    tooBigText, unsupportedText, check,
  };
})();
