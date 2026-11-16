// apk-version.mjs — read the version an Android APK really carries
// (versionName, versionCode, package) from its binary AndroidManifest.xml.
//
// Why read the APK itself: the published builds/<app>/latest.apk is the only
// thing a phone can install; the gradle file of a checkout may already be ahead
// of it (version bumped, APK not rebuilt yet). The update check of the app
// (0.183.0) compares against what is actually downloadable, nothing else.
//
// Only the zip central directory and the manifest entry are read (a few KB),
// never the whole 60+ MB file. No dependency: zlib for deflate, a minimal
// binary-XML (AXML) walker for the manifest.

import fs from 'node:fs';
import zlib from 'node:zlib';

const EOCD_SIG = 0x06054b50;
const CEN_SIG = 0x02014b50;
const LOC_SIG = 0x04034b50;
const MANIFEST = 'AndroidManifest.xml';

const RES_STRING_POOL = 0x0001;
const RES_XML = 0x0003;
const RES_XML_START_ELEMENT = 0x0102;
const RES_XML_RESOURCE_MAP = 0x0180;
const UTF8_FLAG = 0x100;
const NO_INDEX = 0xffffffff;

// android:versionCode / android:versionName resource ids (framework, stable).
const ATTR_VERSION_CODE = 0x0101021b;
const ATTR_VERSION_NAME = 0x0101021c;

const TYPE_STRING = 0x03;
const TYPE_INT_DEC = 0x10;
const TYPE_INT_HEX = 0x11;

function readAt(fd, position, length) {
  const buf = Buffer.alloc(length);
  const n = fs.readSync(fd, buf, 0, length, position);
  return buf.subarray(0, n);
}

/** Bytes of one zip entry, or null when absent. Reads only what it needs. */
export function readZipEntry(file, entryName) {
  const fd = fs.openSync(file, 'r');
  try {
    const size = fs.fstatSync(fd).size;
    const tailLen = Math.min(size, 65557);
    const tail = readAt(fd, size - tailLen, tailLen);
    let eocd = -1;
    for (let i = tail.length - 22; i >= 0; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('not a zip file (no end of central directory)');
    const count = tail.readUInt16LE(eocd + 10);
    const cenSize = tail.readUInt32LE(eocd + 12);
    const cenOffset = tail.readUInt32LE(eocd + 16);
    const cen = readAt(fd, cenOffset, cenSize);
    let p = 0;
    for (let k = 0; k < count && p + 46 <= cen.length; k++) {
      if (cen.readUInt32LE(p) !== CEN_SIG) throw new Error('corrupt central directory');
      const method = cen.readUInt16LE(p + 10);
      const compSize = cen.readUInt32LE(p + 20);
      const nameLen = cen.readUInt16LE(p + 28);
      const extraLen = cen.readUInt16LE(p + 30);
      const commentLen = cen.readUInt16LE(p + 32);
      const localOffset = cen.readUInt32LE(p + 42);
      const name = cen.toString('utf8', p + 46, p + 46 + nameLen);
      if (name === entryName) {
        const loc = readAt(fd, localOffset, 30);
        if (loc.readUInt32LE(0) !== LOC_SIG) throw new Error('corrupt local header');
        const dataStart = localOffset + 30 + loc.readUInt16LE(26) + loc.readUInt16LE(28);
        const data = readAt(fd, dataStart, compSize);
        if (method === 0) return data;
        if (method === 8) return zlib.inflateRawSync(data);
        throw new Error(`unsupported compression method ${method}`);
      }
      p += 46 + nameLen + extraLen + commentLen;
    }
    return null;
  } finally {
    fs.closeSync(fd);
  }
}

function decodeLength8(buf, at) {
  const a = buf[at];
  return (a & 0x80) ? { len: ((a & 0x7f) << 8) | buf[at + 1], size: 2 } : { len: a, size: 1 };
}

function readPool(buf, start, headerSize) {
  const count = buf.readUInt32LE(start + 8);
  const flags = buf.readUInt32LE(start + 16);
  const stringsStart = buf.readUInt32LE(start + 20);
  const utf8 = (flags & UTF8_FLAG) !== 0;
  const strings = [];
  for (let i = 0; i < count; i++) {
    const at = start + stringsStart + buf.readUInt32LE(start + headerSize + i * 4);
    if (utf8) {
      const chars = decodeLength8(buf, at);
      const bytes = decodeLength8(buf, at + chars.size);
      const from = at + chars.size + bytes.size;
      strings.push(buf.toString('utf8', from, from + bytes.len));
    } else {
      let len = buf.readUInt16LE(at);
      let from = at + 2;
      if (len & 0x8000) { len = ((len & 0x7fff) << 16) | buf.readUInt16LE(at + 2); from += 2; }
      strings.push(buf.toString('utf16le', from, from + len * 2));
    }
  }
  return strings;
}

/**
 * {packageName, versionName, versionCode} of a binary AndroidManifest.xml.
 * Attributes are recognised by their framework resource id when the resource
 * map is present, otherwise by their name (both forms exist in real builds).
 */
export function parseBinaryManifest(buf) {
  if (buf.length < 8 || buf.readUInt16LE(0) !== RES_XML) throw new Error('not a binary XML document');
  let strings = [];
  let resIds = [];
  let p = buf.readUInt16LE(2);
  while (p + 8 <= buf.length) {
    const type = buf.readUInt16LE(p);
    const headerSize = buf.readUInt16LE(p + 2);
    const size = buf.readUInt32LE(p + 4);
    if (size < 8) throw new Error('corrupt chunk');
    if (type === RES_STRING_POOL) strings = readPool(buf, p, headerSize);
    else if (type === RES_XML_RESOURCE_MAP) {
      resIds = Array.from({ length: (size - headerSize) / 4 }, (_, i) => buf.readUInt32LE(p + headerSize + i * 4));
    } else if (type === RES_XML_START_ELEMENT) {
      const ext = p + headerSize;
      if (strings[buf.readUInt32LE(ext + 4)] === 'manifest') {
        const attrStart = buf.readUInt16LE(ext + 8);
        const attrSize = buf.readUInt16LE(ext + 10);
        const attrCount = buf.readUInt16LE(ext + 12);
        const out = { packageName: null, versionName: null, versionCode: null };
        for (let i = 0; i < attrCount; i++) {
          const a = ext + attrStart + i * attrSize;
          const nameIdx = buf.readUInt32LE(a + 4);
          const raw = buf.readUInt32LE(a + 8);
          const dataType = buf[a + 15];
          const data = buf.readUInt32LE(a + 16);
          const name = strings[nameIdx];
          const id = resIds[nameIdx];
          const text = raw !== NO_INDEX ? strings[raw] : (dataType === TYPE_STRING ? strings[data] : null);
          if (id === ATTR_VERSION_CODE || name === 'versionCode') {
            out.versionCode = (dataType === TYPE_INT_DEC || dataType === TYPE_INT_HEX) ? data : (text != null && /^\d+$/.test(text) ? Number(text) : null);
          } else if (id === ATTR_VERSION_NAME || name === 'versionName') {
            out.versionName = text ?? null;
          } else if (name === 'package') {
            out.packageName = text ?? null;
          }
        }
        return out;
      }
    }
    p += size;
  }
  throw new Error('no <manifest> element');
}

/** Version of an APK file. Throws on an unreadable or foreign file. */
export function readApkVersion(file) {
  const manifest = readZipEntry(file, MANIFEST);
  if (!manifest) throw new Error(`${MANIFEST} missing from the archive`);
  return parseBinaryManifest(manifest);
}

/**
 * Cached reader keyed by path + size + mtime: the APK is replaced by copy, so a
 * new publication always changes one of them. Returns {ok, ...} or {ok:false, error}.
 */
export function createApkVersionCache() {
  const cache = new Map();
  return function apkInfo(file) {
    let st;
    try { st = fs.statSync(file); } catch { return { ok: false, missing: true, error: 'APK not published' }; }
    const key = `${st.size}:${st.mtimeMs}`;
    const hit = cache.get(file);
    if (hit && hit.key === key) return hit.value;
    let value;
    try {
      value = { ok: true, ...readApkVersion(file), size: st.size, publishedAt: new Date(st.mtimeMs).toISOString() };
    } catch (e) {
      value = { ok: false, error: e.message, size: st.size, publishedAt: new Date(st.mtimeMs).toISOString() };
    }
    cache.set(file, { key, value });
    return value;
  };
}

/**
 * Body of GET /api/app-update: what an installed app compares itself with.
 * No secret: version, package, size, date and the download path only.
 */
export function appUpdateView(app, info) {
  const base = { app, download: `/downloads/${encodeURIComponent(app)}/apk` };
  if (!info || info.missing) return { ...base, published: false, versionName: null, versionCode: null, packageName: null };
  return {
    ...base,
    published: true,
    versionName: info.versionName ?? null,
    versionCode: Number.isInteger(info.versionCode) ? info.versionCode : null,
    packageName: info.packageName ?? null,
    size: info.size ?? null,
    publishedAt: info.publishedAt ?? null,
    ...(info.ok ? {} : { error: `version unreadable: ${info.error}` }),
  };
}

// CLI: node scripts/apk-version.mjs <file.apk>
if (process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop())) {
  const f = process.argv[2];
  if (!f) { console.error('Usage: node scripts/apk-version.mjs <file.apk>'); process.exit(64); }
  try { console.log(JSON.stringify(readApkVersion(f))); } catch (e) { console.error(e.message); process.exit(1); }
}
