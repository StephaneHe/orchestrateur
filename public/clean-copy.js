// Clean copy of the dashboard's text (0.189.0).
//
// User request (2026-11-19): a copy-paste kept the theme's text and background
// colours (dark theme pasted into a mail) but lost the list numbers and bullets.
// So every copy made in the page (outside fields and the terminal) rewrites the
// clipboard:
//   - text/html: the structure only (paragraphs, bold/italic, headings, lists
//     with their numbering, tables, links, code) — no style, class, colour,
//     font or theme attribute, no buttons, nothing that was hidden;
//   - text/plain: readable text, « 1. 2. 3. » for numbered lists, « - » for
//     bullets, nested lists indented, code blocks verbatim.
// `cleanHtml` and `toText` are pure string functions, tested under Node
// (`scripts/_test_clean_copy.mjs`); `fragmentHtml` and `install` need a DOM.
// No import/export; sets globalThis.CleanCopy, like html-render.js.
(function (global) {
  "use strict";

  const KEEP = new Set([
    "p", "br", "hr", "h1", "h2", "h3", "h4", "h5", "h6", "div",
    "strong", "b", "em", "i", "u", "s", "del", "ins", "sub", "sup",
    "code", "pre", "kbd", "samp", "blockquote", "q",
    "ul", "ol", "li", "dl", "dt", "dd",
    "table", "thead", "tbody", "tfoot", "tr", "th", "td", "caption",
    "a",
  ]);
  const VOID = new Set(["br", "hr", "img", "input", "meta", "link", "col", "wbr", "source", "area", "base"]);
  // Dropped with everything they contain: interface chrome, never message text.
  const DROP = new Set([
    "script", "style", "button", "svg", "math", "select", "textarea", "input", "template",
    "noscript", "iframe", "object", "embed", "canvas", "video", "audio", "img", "head", "title", "option",
  ]);
  const BLOCK = new Set([
    "p", "div", "h1", "h2", "h3", "h4", "h5", "h6", "pre", "blockquote", "ul", "ol", "li",
    "table", "thead", "tbody", "tfoot", "tr", "dl", "dt", "dd", "hr", "caption",
    "section", "article", "header", "footer", "aside", "nav", "main", "figure", "figcaption", "details", "summary",
  ]);
  // Marks set by `fragmentHtml` on hidden nodes, or by the page on chrome (`data-nocopy`).
  const SKIP_ATTR = /\sdata-(?:nocopy|cc-hidden)(?:\s|=|$)/i;

  const TOKEN = /<!--[\s\S]*?(?:-->|$)|<[!?][^>]*>?|<(\/?)([a-zA-Z][a-zA-Z0-9-]*)((?:\s+[^\s"'>\/=]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*(\/?)>/g;
  const ATTR = /([^\s"'>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  const ENTITY = /&(#\d{1,7}|#[xX][0-9a-fA-F]{1,6}|[a-zA-Z][a-zA-Z0-9]{1,31});/g;
  const NAMED = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

  function decode(s) {
    return String(s).replace(ENTITY, (m, e) => {
      if (e[0] === "#") {
        const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return n > 0 && n <= 0x10ffff ? String.fromCodePoint(n) : "";
      }
      const v = NAMED[e.toLowerCase()];
      return v === undefined ? m : v;
    });
  }
  const escText = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const escAttr = (s) => escText(s).replace(/"/g, "&quot;");

  function attrsOf(str) {
    const out = {};
    ATTR.lastIndex = 0;
    let m;
    while ((m = ATTR.exec(str || ""))) {
      const k = m[1].toLowerCase();
      if (!(k in out)) out[k] = decode(m[2] ?? m[3] ?? m[4] ?? "");
    }
    return out;
  }

  /** Only absolute links survive outside the dashboard (an anchor or "/api/…" would be dead). */
  function absoluteHref(v) {
    const s = String(v || "").replace(/[\u0000- \u007f]/g, "");
    return /^(?:https?:\/\/|mailto:)/i.test(s) ? s : null;
  }

  /**
   * Token walk with the dropped subtrees removed: `onText(raw)`,
   * `onOpen(tag, attrs)`, `onClose(tag)`. Every opened element is closed.
   */
  function walk(src, onText, onOpen, onClose) {
    const s = String(src || "");
    const stack = [];
    let skip = 0; // depth inside a dropped subtree
    let i = 0;
    TOKEN.lastIndex = 0;
    let m;
    const close = (tag) => {
      const at = stack.lastIndexOf(tag);
      if (at < 0) return;
      while (stack.length > at) {
        const t = stack.pop();
        if (skip) { if (skip > stack.length) skip = 0; }
        else onClose(t);
      }
    };
    while ((m = TOKEN.exec(s))) {
      if (m.index > i && !skip) onText(s.slice(i, m.index));
      i = TOKEN.lastIndex;
      if (!m[2]) continue;
      const tag = m[2].toLowerCase();
      if (m[1]) { close(tag); continue; }
      const isVoid = VOID.has(tag) || !!m[4];
      if (skip) { if (!isVoid) stack.push(tag); continue; }
      if (DROP.has(tag) || SKIP_ATTR.test(m[3] || "")) {
        if (!isVoid) { stack.push(tag); skip = stack.length; }
        continue;
      }
      onOpen(tag, attrsOf(m[3]));
      if (!isVoid) stack.push(tag);
      else if (!VOID.has(tag)) onClose(tag);
    }
    if (i < s.length && !skip) onText(s.slice(i));
    while (stack.length) { const t = stack.pop(); if (!skip) onClose(t); else if (skip > stack.length) skip = 0; }
  }

  /**
   * Structure-only HTML: allowed tags without any attribute, except a link's
   * absolute href, a numbered list's start and a cell's spans. No style, no
   * class, no colour, no font: the target (mail, Word) uses its own.
   */
  function cleanHtml(html) {
    const out = [];
    const open = []; // emitted tags (unknown ones are unwrapped)
    walk(html,
      (text) => out.push(escText(decode(text))),
      (tag, a) => {
        if (VOID.has(tag)) { if (KEEP.has(tag)) out.push(`<${tag}>`); return; }
        if (!KEEP.has(tag)) { if (BLOCK.has(tag)) out.push(" "); open.push(null); return; }
        let attrs = "";
        if (tag === "a") {
          const href = absoluteHref(a.href);
          if (!href) { open.push(null); return; }
          attrs = ` href="${escAttr(href)}"`;
        } else if (tag === "ol" && /^-?\d{1,6}$/.test((a.start || "").trim()) && +a.start !== 1) {
          attrs = ` start="${+a.start}"`;
        } else if ((tag === "td" || tag === "th")) {
          for (const k of ["colspan", "rowspan"]) if (/^\d{1,3}$/.test((a[k] || "").trim()) && +a[k] > 1) attrs += ` ${k}="${+a[k]}"`;
        }
        out.push(`<${tag}${attrs}>`);
        open.push(tag);
      },
      (tag) => {
        if (VOID.has(tag)) return;
        const t = open.pop();
        if (t) out.push(`</${t}>`);
      });
    return out.join("").replace(/^\s+|\s+$/g, "");
  }

  /**
   * Readable plain text: « 1. » numbering (honouring `start`), « - » bullets,
   * three spaces per nesting level, code blocks verbatim, table cells joined
   * by « | », a link's URL in brackets when it differs from its text.
   */
  function toText(html) {
    const lines = [];   // finished lines
    let cur = "";       // line being built
    let indent = "";    // prefix of continuation lines
    let pre = 0;
    let blank = false;  // a blank line is due before the next text
    const lists = [];   // {type, n}
    let row = null;
    const links = [];
    const endLine = () => {
      if (cur.trim()) { lines.push(cur.replace(/[ \t]+$/, "")); }
      cur = "";
    };
    const block = (gap) => {
      // A list marker waiting for its text (« <li><p>… ») stays on its line.
      if (/^\s*(?:\d+\.|-)\s*$/.test(cur)) return;
      endLine();
      if (gap && lines.length && lines[lines.length - 1] !== "") blank = true;
    };
    const write = (t) => {
      if (row) { row[row.length - 1] = (row[row.length - 1] || "") + t; return; }
      if (!cur) {
        if (pre) { cur = indent; }
        else {
          t = t.replace(/^\s+/, "");
          if (!t) return;
          cur = indent;
        }
        if (blank) { lines.push(""); blank = false; }
      }
      cur += t;
    };
    walk(html,
      (raw) => {
        const t = decode(raw).replace(/ /g, " ");
        if (pre) {
          const parts = t.replace(/\r\n?/g, "\n").split("\n");
          parts.forEach((p, k) => {
            if (k) { lines.push(cur.replace(/[ \t]+$/, "")); cur = indent; }
            if (p) { if (!cur) { if (blank) { lines.push(""); blank = false; } cur = indent; } cur += p; }
          });
          return;
        }
        write(t.replace(/\s+/g, " "));
      },
      (tag, a) => {
        if (tag === "br") { if (row) write(" "); else { const c = cur; endLine(); if (!c.trim()) lines.push(""); } return; }
        if (tag === "hr") { block(true); lines.push("──────────"); blank = true; return; }
        if (tag === "ul" || tag === "ol") {
          if (!lists.length) block(true); else endLine();
          const start = parseInt(a.start, 10);
          lists.push({ type: tag, n: Number.isFinite(start) ? start : 1 });
          return;
        }
        if (tag === "li") {
          endLine();
          const l = lists[lists.length - 1] || { type: "ul", n: 1 };
          const depth = Math.max(0, lists.length - 1);
          const marker = l.type === "ol" ? `${l.n}. ` : "- ";
          const base = "   ".repeat(depth);
          if (blank) { lines.push(""); blank = false; }
          cur = base + marker;
          indent = base + " ".repeat(marker.length);
          if (lists.length) lists[lists.length - 1] = { ...l, n: l.n + 1, itemIndent: indent };
          return;
        }
        if (tag === "pre") { block(true); pre++; return; }
        if (tag === "table") { block(true); return; }
        if (tag === "tr") { endLine(); row = []; return; }
        if (tag === "td" || tag === "th") { if (row) row.push(""); return; }
        if (tag === "a") { links.push(absoluteHref(a.href)); return; }
        if (/^h[1-6]$/.test(tag) || tag === "p" || tag === "blockquote" || tag === "dl") { block(true); return; }
        if (BLOCK.has(tag)) endLine();
      },
      (tag) => {
        if (tag === "ul" || tag === "ol") {
          endLine();
          lists.pop();
          const l = lists.length;
          indent = l ? (lists[l - 1].itemIndent || "") : "";
          if (!l) blank = true;
          return;
        }
        if (tag === "li") { endLine(); return; }
        if (tag === "pre") { pre = Math.max(0, pre - 1); endLine(); blank = true; return; }
        if (tag === "tr" && row) {
          const cells = row.map((c) => c.replace(/\s+/g, " ").trim());
          if (blank) { lines.push(""); blank = false; }
          lines.push(indent + cells.join(" | ").replace(/\s+$/, ""));
          row = null;
          return;
        }
        if (tag === "table") { blank = true; return; }
        if (tag === "a") {
          const href = links.pop();
          if (href) {
            const shown = (row ? row[row.length - 1] : cur) || "";
            const bare = href.replace(/^mailto:/i, "");
            if (!shown.includes(bare)) write(` (${bare})`);
          }
          return;
        }
        if (/^h[1-6]$/.test(tag) || tag === "p" || tag === "blockquote" || tag === "dl") { block(true); blank = true; return; }
        if (BLOCK.has(tag)) endLine();
      });
    endLine();
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    while (lines.length && !lines[0].trim()) lines.shift();
    return lines.join("\n").replace(/\n{3,}/g, "\n\n");
  }

  // ---------- Browser part ----------

  const NEEDS_PARENT = { LI: ["OL", "UL"], TR: ["TBODY", "THEAD", "TFOOT", "TABLE"], TD: ["TR"], TH: ["TR"], THEAD: ["TABLE"], TBODY: ["TABLE"], TFOOT: ["TABLE"] };
  const INLINE_WRAP = new Set(["STRONG", "B", "EM", "I", "U", "S", "DEL", "CODE", "A", "PRE", "H1", "H2", "H3", "H4", "H5", "H6", "BLOCKQUOTE"]);

  /** Hidden nodes of the range (collapsed details, display:none…) get a temporary mark. */
  function markHidden(root) {
    const marked = [];
    const doc = root.ownerDocument;
    const tw = doc.createTreeWalker(root, 1 /* SHOW_ELEMENT */, {
      acceptNode(el) {
        if (el.tagName === "BR" || el.tagName === "WBR") return 3; // FILTER_SKIP
        if (el.getClientRects().length === 0 && !(el.closest && el.closest("svg"))) {
          el.setAttribute("data-cc-hidden", "");
          marked.push(el);
          return 2; // FILTER_REJECT: its subtree goes with it
        }
        return 1;
      },
    });
    while (tw.nextNode()) { /* marking happens in the filter */ }
    return marked;
  }

  /**
   * HTML of a selection range, its context completed: list items keep their
   * list (and the number of the first selected item), cells keep their row and
   * table, text inside bold / code / a link / a heading keeps that element.
   */
  function fragmentHtml(range) {
    const doc = range.startContainer.ownerDocument;
    let common = range.commonAncestorContainer;
    if (common.nodeType !== 1) common = common.parentNode;
    const marked = markHidden(common);
    let frag;
    try { frag = range.cloneContents(); }
    finally { for (const el of marked) el.removeAttribute("data-cc-hidden"); }
    let box = doc.createElement("div");
    box.appendChild(frag);
    const topTags = () => new Set(Array.from(box.children).map((c) => c.tagName));
    const hasText = () => Array.from(box.childNodes).some((n) => n.nodeType === 3 && n.nodeValue.trim());
    for (let a = common; a && a.nodeType === 1 && a !== doc.body; a = a.parentNode) {
      const tops = topTags();
      const needed = Array.from(tops).some((t) => (NEEDS_PARENT[t] || []).includes(a.tagName));
      const inline = INLINE_WRAP.has(a.tagName) && !Array.from(tops).some((t) => BLOCK.has(t.toLowerCase())) && (hasText() || tops.size);
      if (!needed && !inline) continue;
      const shell = a.cloneNode(false);
      if (a.tagName === "OL") {
        const items = Array.from(a.children).filter((c) => c.tagName === "LI");
        const firstIdx = items.findIndex((li) => li.contains(range.startContainer) || range.intersectsNode(li));
        const start = (a.start || 1) + Math.max(0, firstIdx);
        shell.setAttribute("start", String(start));
      }
      while (box.firstChild) shell.appendChild(box.firstChild);
      const next = doc.createElement("div");
      next.appendChild(shell);
      box = next;
    }
    return box.innerHTML;
  }

  function editable(node) {
    const el = node && (node.nodeType === 1 ? node : node.parentNode);
    if (!el || !el.closest) return false;
    return !!el.closest("input, textarea, [contenteditable=''], [contenteditable='true'], .xterm");
  }

  /** Clipboard pair of the current selection, or null (nothing selected, a field, the terminal). */
  function selectionPayload(sel) {
    if (!sel || sel.isCollapsed || !sel.rangeCount) return null;
    if (editable(sel.anchorNode) || editable(sel.focusNode)) return null;
    const parts = [];
    for (let k = 0; k < sel.rangeCount; k++) parts.push(fragmentHtml(sel.getRangeAt(k)));
    const html = cleanHtml(parts.join("<br>"));
    const text = toText(html);
    if (!text.trim()) return null;
    return { html, text };
  }

  function onCopy(e) {
    try {
      const doc = e.target && (e.target.ownerDocument || e.target);
      const sel = (doc && doc.getSelection) ? doc.getSelection() : global.getSelection && global.getSelection();
      const p = selectionPayload(sel);
      if (!p || !e.clipboardData) return; // the browser's own copy
      e.clipboardData.setData("text/html", `<meta charset="utf-8">${p.html}`);
      e.clipboardData.setData("text/plain", p.text);
      e.preventDefault();
    } catch (err) {
      // Never block a copy: on any error the browser copies as before.
      if (global.console) console.warn("[clean-copy]", err);
    }
  }

  /** Writes HTML (cleaned) + text to the clipboard, for a « copy » button. */
  async function writeHtml(html) {
    const clean = cleanHtml(html);
    const text = toText(clean);
    const nav = global.navigator;
    if (nav && nav.clipboard && nav.clipboard.write && global.ClipboardItem) {
      await nav.clipboard.write([new global.ClipboardItem({
        "text/html": new Blob([clean], { type: "text/html" }),
        "text/plain": new Blob([text], { type: "text/plain" }),
      })]);
      return { html: clean, text };
    }
    if (nav && nav.clipboard && nav.clipboard.writeText) { await nav.clipboard.writeText(text); return { html: clean, text }; }
    throw new Error("clipboard unavailable");
  }

  function install(doc) {
    const d = doc || global.document;
    if (!d || d.__cleanCopy) return;
    d.__cleanCopy = true;
    d.addEventListener("copy", onCopy, true);
  }

  global.CleanCopy = { cleanHtml, toText, fragmentHtml, selectionPayload, writeHtml, install };
  if (global.document && global.document.addEventListener) install(global.document);
})(typeof globalThis !== "undefined" ? globalThis : this);
