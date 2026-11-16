// apk-fixture.mjs — builds real-format APKs (zip + binary AndroidManifest.xml)
// for the update-check tests (scripts/_test_apk_version.mjs, HTTP app-update).

import zlib from 'node:zlib';

const u16 = (n) => { const b = Buffer.alloc(2); b.writeUInt16LE(n); return b; };
const u32 = (n) => { const b = Buffer.alloc(4); b.writeUInt32LE(n >>> 0); return b; };

export function stringPool(strings, utf8) {
  const datas = strings.map((s) => {
    if (utf8) {
      const bytes = Buffer.from(s, 'utf8');
      return Buffer.concat([Buffer.from([s.length, bytes.length]), bytes, Buffer.from([0])]);
    }
    return Buffer.concat([u16(s.length), Buffer.from(s, 'utf16le'), u16(0)]);
  });
  const offsets = [];
  let off = 0;
  for (const d of datas) { offsets.push(off); off += d.length; }
  let body = Buffer.concat(datas);
  if (body.length % 4) body = Buffer.concat([body, Buffer.alloc(4 - (body.length % 4))]);
  const headerSize = 28;
  const stringsStart = headerSize + offsets.length * 4;
  const size = stringsStart + body.length;
  return Buffer.concat([
    u16(0x0001), u16(headerSize), u32(size), u32(strings.length), u32(0), u32(utf8 ? 0x100 : 0),
    u32(stringsStart), u32(0), ...offsets.map(u32), body,
  ]);
}

/** attrs: [{name, ns, raw, type, data}] — indexes into strings. */
export function manifestXml({ strings, utf8, resIds, attrs, manifestIdx }) {
  const chunks = [stringPool(strings, utf8)];
  if (resIds) chunks.push(Buffer.concat([u16(0x0180), u16(8), u32(8 + resIds.length * 4), ...resIds.map(u32)]));
  const attrBytes = attrs.map((a) => Buffer.concat([
    u32(a.ns ?? 0xffffffff), u32(a.name), u32(a.raw ?? 0xffffffff), u16(8), Buffer.from([0, a.type]), u32(a.data),
  ]));
  const ext = Buffer.concat([u32(0xffffffff), u32(manifestIdx), u16(20), u16(20), u16(attrs.length), u16(0), u16(0), u16(0)]);
  const body = Buffer.concat([ext, ...attrBytes]);
  chunks.push(Buffer.concat([u16(0x0102), u16(16), u32(16 + body.length), u32(1), u32(0xffffffff), body]));
  const all = Buffer.concat(chunks);
  return Buffer.concat([u16(0x0003), u16(8), u32(8 + all.length), all]);
}

export function zip(entries) {
  const locals = [];
  const cens = [];
  let offset = 0;
  for (const { name, data, deflate } of entries) {
    const stored = deflate ? zlib.deflateRawSync(data) : data;
    const n = Buffer.from(name, 'utf8');
    const loc = Buffer.concat([
      u32(0x04034b50), u16(20), u16(0), u16(deflate ? 8 : 0), u16(0), u16(0), u32(0),
      u32(stored.length), u32(data.length), u16(n.length), u16(0), n, stored,
    ]);
    cens.push(Buffer.concat([
      u32(0x02014b50), u16(20), u16(20), u16(0), u16(deflate ? 8 : 0), u16(0), u16(0), u32(0),
      u32(stored.length), u32(data.length), u16(n.length), u16(0), u16(0), u16(0), u16(0), u32(0), u32(offset), n,
    ]));
    locals.push(loc);
    offset += loc.length;
  }
  const cen = Buffer.concat(cens);
  const eocd = Buffer.concat([u32(0x06054b50), u16(0), u16(0), u16(entries.length), u16(entries.length), u32(cen.length), u32(offset), u16(0)]);
  return Buffer.concat([...locals, cen, eocd]);
}


/** A minimal APK whose manifest carries this version (aapt2 layout). */
export function buildApk({ versionName, versionCode, packageName = 'com.orchestrateur.debug' }) {
  const strings = ['versionCode', 'versionName', 'android', 'http://schemas.android.com/apk/res/android', '', 'package', 'manifest', versionName, packageName];
  const manifest = manifestXml({
    strings, utf8: true, resIds: [0x0101021b, 0x0101021c], manifestIdx: 6,
    attrs: [
      { ns: 3, name: 0, type: 0x10, data: versionCode },
      { ns: 3, name: 1, raw: 7, type: 0x03, data: 7 },
      { name: 5, raw: 8, type: 0x03, data: 8 },
    ],
  });
  return zip([{ name: 'classes.dex', data: Buffer.alloc(2000, 1), deflate: true }, { name: 'AndroidManifest.xml', data: manifest, deflate: true }]);
}
