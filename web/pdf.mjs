import { embedTextFont } from './font.mjs';
import { overlaps } from './model.mjs';

export async function openPDF(source) {
  const { getDocument, GlobalWorkerOptions } = await import('/vendor/pdf.mjs');
  GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.mjs';
  // PDF.js transfers its buffer to the worker. Keep the original bytes available for saving.
  const data = new Uint8Array(source).slice();
  return getDocument({
    data, cMapUrl: '/vendor/cmaps/', cMapPacked: true,
    standardFontDataUrl: '/vendor/standard_fonts/', wasmUrl: '/vendor/wasm/',
  }).promise;
}

export async function describePDF(pdf) {
  return Promise.all(Array.from({ length: pdf.numPages }, async (_, index) => {
    const page = await pdf.getPage(index + 1);
    const viewport = page.getViewport({ scale: 1 });
    return { width: viewport.width, height: viewport.height, index,
      view: page.view, rotation: viewport.rotation, unit: page.userUnit };
  }));
}

export async function renderPDFPage(pdf, index, canvas, scale) {
  const page = await pdf.getPage(index + 1);
  const viewport = page.getViewport({ scale });
  canvas.width = Math.ceil(viewport.width);
  canvas.height = Math.ceil(viewport.height);
  await page.render({ canvas, canvasContext: canvas.getContext('2d'), viewport }).promise;
}

function sourceTransform(source) {
  if (!source) return [1, 0, 0, 1, 0, 0];
  const [x, y, right, top] = source.view;
  const u = 1 / (source.unit || 1);
  switch (source.rotation) {
    case 90: return [0, u, -u, 0, right, y];
    case 180: return [-u, 0, 0, -u, right, top];
    case 270: return [0, -u, u, 0, x, top];
    default: return [u, 0, 0, u, x, y];
  }
}

function color(hex, rgb) {
  return rgb(...[1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16) / 255));
}

export async function exportPDF(project, original, fontBytes, lib) {
  const pdf = original && project.pages.some(page => page.source)
    ? await lib.PDFDocument.load(original) : await lib.PDFDocument.create();

  if (original && project.pages.some(page => page.source)) {
    const kept = new Set(project.pages.filter(page => page.source).map(page => page.source.index));
    for (let index = pdf.getPageCount() - 1; index >= 0; index--) {
      if (!kept.has(index)) pdf.removePage(index);
    }
  }
  const fonts = fontBytes ? embedTextFont(pdf, fontBytes, lib) : null;
  const images = new Map();
  const { pushGraphicsState, popGraphicsState, concatTransformationMatrix: transform, rgb,
    rectangle, clip, endPath, setGraphicsState, setStrokingColor, setLineWidth,
    setLineCap, setLineJoin, moveTo, lineTo, stroke, setFillingColor,
    beginText, endText, setFontAndSize, setTextMatrix, showText } = lib;

  for (const [index, page] of project.pages.entries()) {
    const target = page.source ? pdf.getPage(index)
      : pdf.insertPage(index, [page.width, page.height]);
    target.pushOperators(pushGraphicsState(), transform(...sourceTransform(page.source)),
      rectangle(0, 0, page.width, page.height), clip(), endPath());
    const fontKey = fonts ? target.node.newFontDictionary('AnnotatorText', fonts.ref) : null;
    const opacityKeys = new Map();
    for (const mark of page.marks) {
      if (!overlaps(mark, { x: 0, y: 0, w: page.width, h: page.height })) continue;
      target.pushOperators(pushGraphicsState());
      if (mark.opacity < 1) {
        if (!opacityKeys.has(mark.opacity)) {
          opacityKeys.set(mark.opacity, target.node.newExtGState('AnnotatorOpacity',
            pdf.context.obj({ Type: 'ExtGState', CA: mark.opacity, ca: mark.opacity })));
        }
        target.pushOperators(setGraphicsState(opacityKeys.get(mark.opacity)));
      }
      const y = page.height - mark.y;
      if (mark.kind === 'ink') {
        const [first] = mark.points;
        const end = { x: first.x + .001, y: first.y };
        const points = mark.points.length === 1 ? [end] : mark.points.slice(1);
        target.pushOperators(transform(mark.w / mark.baseW, 0, 0, mark.h / mark.baseH, mark.x, y),
          setStrokingColor(color(mark.color, rgb)), setLineWidth(mark.size), setLineCap(1), setLineJoin(1),
          moveTo(first.x, -first.y), ...points.map(point => lineTo(point.x, -point.y)), stroke());
      } else if (mark.kind === 'text') {
        const sx = mark.w / mark.baseW;
        const sy = mark.h / mark.baseH;
        target.pushOperators(setFillingColor(color(mark.color, rgb)), beginText(),
          setFontAndSize(fontKey, mark.fontSize));
        mark.lines.forEach((line, lineIndex) => {
          target.pushOperators(setTextMatrix(sx, 0, 0, sy, mark.x,
            y - (1 + lineIndex * 1.24) * mark.fontSize * sy), showText(fonts.encode(line)));
        });
        target.pushOperators(endText());
      } else if (mark.kind === 'image') {
        if (!images.has(mark.src)) images.set(mark.src, await pdf.embedPng(mark.src));
        target.drawImage(images.get(mark.src), { x: mark.x, y: y - mark.h, width: mark.w, height: mark.h });
      }
      target.pushOperators(popGraphicsState());
    }
    target.pushOperators(popGraphicsState());
  }
  fonts?.finalize();
  pdf.setTitle(project.name);
  return pdf.save();
}
