// Embed a TrueType font with an explicit Unicode map so PDF text stays selectable.
export function embedTextFont(document, bytes, lib) {
  const { PDFName, PDFHexString, PDFString } = lib;
  const context = document.context;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = offset => view.getUint16(offset);
  const i16 = offset => view.getInt16(offset);
  const u32 = offset => view.getUint32(offset);
  const tables = {};
  for (let i = 0; i < u16(4); i++) {
    const offset = 12 + i * 16;
    tables[String.fromCharCode(...bytes.subarray(offset, offset + 4))] = u32(offset + 8);
  }

  const offsets = [];
  for (let i = 0; i < u16(tables.cmap + 2); i++) {
    const offset = tables.cmap + u32(tables.cmap + 8 + i * 8);
    if (u16(offset) === 4 || u16(offset) === 12) offsets.push(offset);
  }
  offsets.sort((a, b) => u16(b) - u16(a));

  function findGlyph(point) {
    for (const offset of offsets) {
      if (u16(offset) === 12) {
        let low = 0;
        let high = u32(offset + 12) - 1;
        while (low <= high) {
          const mid = (low + high) >> 1;
          const group = offset + 16 + mid * 12;
          if (point < u32(group)) high = mid - 1;
          else if (point > u32(group + 4)) low = mid + 1;
          else return u32(group + 8) + point - u32(group);
        }
      } else if (point <= 0xffff) {
        const count = u16(offset + 6) / 2;
        const ends = offset + 14;
        const starts = ends + count * 2 + 2;
        const deltas = starts + count * 2;
        const ranges = deltas + count * 2;
        for (let i = 0; i < count; i++) {
          const start = u16(starts + 2 * i);
          if (point < start) break;
          if (point > u16(ends + 2 * i)) continue;
          const delta = i16(deltas + 2 * i);
          const range = ranges + 2 * i;
          const glyph = u16(range) ? u16(range + u16(range) + 2 * (point - start)) : point;
          if (glyph) return (glyph + delta) & 0xffff;
          break;
        }
      }
    }
    return 0;
  }

  const units = u16(tables.head + 18);
  const scale = value => Math.round(value * 1000 / units);
  const ref = context.nextRef();
  const cids = new Map();
  const hex = value => value.toString(16).padStart(4, '0');
  const unicodeHex = character => character.split('').map(part => hex(part.charCodeAt(0))).join('');
  const baseFont = PDFName.of('ArialMT');

  function encode(text) {
    let encoded = '';
    for (const character of text) {
      if (!cids.has(character)) {
        const glyph = findGlyph(character.codePointAt(0)) || findGlyph(0x25a1) || findGlyph(63);
        const metric = Math.min(glyph, u16(tables.hhea + 34) - 1);
        cids.set(character, { cid: cids.size + 1, glyph, width: scale(u16(tables.hmtx + metric * 4)) });
      }
      encoded += hex(cids.get(character).cid);
    }
    return PDFHexString.of(encoded);
  }

  function finalize() {
    const fontFile = context.register(context.flateStream(bytes, { Length1: bytes.length }));
    const box = [36, 38, 40, 42].map(offset => scale(i16(tables.head + offset)));
    const ascent = scale(i16(tables.hhea + 4));
    const descriptor = context.register(context.obj({
      Type: 'FontDescriptor', FontName: baseFont, Flags: 32, FontBBox: box,
      ItalicAngle: 0, Ascent: ascent, Descent: scale(i16(tables.hhea + 6)),
      CapHeight: ascent, StemV: 80, FontFile2: fontFile,
    }));
    const map = new Uint8Array((cids.size + 1) * 2);
    const glyphMap = new DataView(map.buffer);
    const widths = [];
    const mappings = [];
    for (const [character, { cid, glyph, width }] of cids) {
      glyphMap.setUint16(cid * 2, glyph);
      widths.push(width);
      mappings.push(`<${hex(cid)}> <${unicodeHex(character)}>`);
    }
    const blocks = [];
    for (let i = 0; i < mappings.length; i += 100) {
      const group = mappings.slice(i, i + 100);
      blocks.push(`${group.length} beginbfchar\n${group.join('\n')}\nendbfchar`);
    }
    const unicode = context.register(context.flateStream(
      '/CIDInit /ProcSet findresource begin\n12 dict begin\nbegincmap\n' +
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def\n' +
      '/CMapName /AnnotatorUnicode def\n/CMapType 2 def\n' +
      '1 begincodespacerange\n<0000> <FFFF>\nendcodespacerange\n' + blocks.join('\n') +
      '\nendcmap\nCMapName currentdict /CMap defineresource pop\nend\nend\n'));
    const cidFont = context.register(context.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: baseFont, FontDescriptor: descriptor,
      CIDSystemInfo: {
        Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0,
      },
      W: [1, widths], CIDToGIDMap: context.register(context.flateStream(map)),
    }));
    context.assign(ref, context.obj({
      Type: 'Font', Subtype: 'Type0', BaseFont: baseFont, Encoding: 'Identity-H',
      DescendantFonts: [cidFont], ToUnicode: unicode,
    }));
  }
  return { ref, encode, finalize };
}
