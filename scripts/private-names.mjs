// ============================================================================
// scripts/private-names.mjs — private project names found in a public text
// ============================================================================

// `\b` only knows ASCII letters, so « réveille » read as « r » + a word. Any Unicode
// letter, combining mark (decomposed accents), digit or `_` continues a word.
const WORD_CHAR = '[\\p{L}\\p{M}\\p{N}_]';

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Names that appear in `text` as whole words, case-insensitive, in the order of `names`. */
export const leakedNames = (text, names) =>
  names.filter((name) => new RegExp(`(?<!${WORD_CHAR})${escapeRegExp(name)}(?!${WORD_CHAR})`, 'iu').test(text));
