export const PAGE = { width: 612, height: 792 };
export const HISTORY_LIMIT = 400;
export const shortcuts = {
  brush: ['y'], eraser: ['e'], text: ['t'], select: ['v'], hand: ['h'],
  smaller: ['['], larger: [']'], undo: ['Ctrl+z'], redo: ['Ctrl+y'],
  save: ['Ctrl+s'], copy: ['Ctrl+c'], cut: ['Ctrl+x'], paste: ['Ctrl+v'],
  delete: ['Delete', 'Backspace'], zoomWheel: ['Ctrl+Scroll'],
};
export const labels = {
  brush: 'Brush', eraser: 'Eraser', text: 'Text', select: 'Select', hand: 'Hand',
  smaller: 'Decrease tool size', larger: 'Increase tool size', undo: 'Undo', redo: 'Redo',
  save: 'Save PDF', copy: 'Copy', cut: 'Cut', paste: 'Paste', delete: 'Delete selection',
  zoomWheel: 'Zoom with scroll',
};
export const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
export const newPage = (dimensions = PAGE, source = null) => ({
  id: crypto.randomUUID(), width: dimensions.width, height: dimensions.height, source, marks: [],
});
export const corner = (a, b) => ({
  x: Math.min(a.x, b.x), y: Math.min(a.y, b.y),
  w: Math.abs(a.x - b.x), h: Math.abs(a.y - b.y),
});
export const boxFor = (marks) => {
  if (!marks.length) return null;
  const x = Math.min(...marks.map(mark => mark.x));
  const y = Math.min(...marks.map(mark => mark.y));
  return { x, y, w: Math.max(...marks.map(mark => mark.x + mark.w)) - x,
    h: Math.max(...marks.map(mark => mark.y + mark.h)) - y };
};
export const overlaps = (a, b) =>
  a.x <= b.x + b.w && a.x + a.w >= b.x && a.y <= b.y + b.h && a.y + a.h >= b.y;

export function makeInk(points, size, color, opacity) {
  const left = Math.min(...points.map(({ x }) => x)) - size / 2;
  const top = Math.min(...points.map(({ y }) => y)) - size / 2;
  const right = Math.max(...points.map(({ x }) => x)) + size / 2;
  const bottom = Math.max(...points.map(({ y }) => y)) + size / 2;
  return {
    id: crypto.randomUUID(), kind: 'ink', x: left, y: top, w: right - left, h: bottom - top,
    baseW: right - left, baseH: bottom - top, size, color, opacity,
    points: points.map(({ x, y }) => ({ x: x - left, y: y - top })),
  };
}

function segmentDistance(point, a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const at = dx || dy ? clamp(((point.x - a.x) * dx + (point.y - a.y) * dy) / (dx * dx + dy * dy), 0, 1) : 0;
  return Math.hypot(point.x - a.x - at * dx, point.y - a.y - at * dy);
}

export function hits(mark, point, radius = 0) {
  if (!overlaps(mark, { x: point.x - radius, y: point.y - radius, w: radius * 2, h: radius * 2 })) return false;
  if (mark.kind !== 'ink') return true;
  const sx = mark.w / mark.baseW;
  const sy = mark.h / mark.baseH;
  const local = { x: (point.x - mark.x) / sx, y: (point.y - mark.y) / sy };
  const limit = mark.size / 2 + radius / Math.min(sx, sy);
  return mark.points.some((p, i) => segmentDistance(local, mark.points[i - 1] || p, p) <= limit);
}

export function inMarquee(mark, rectangle) {
  if (!overlaps(mark, rectangle)) return false;
  if (mark.kind !== 'ink') return true;
  const sx = mark.w / mark.baseW;
  const sy = mark.h / mark.baseH;
  const r = mark.size / 2;
  const left = (rectangle.x - mark.x) / sx - r;
  const top = (rectangle.y - mark.y) / sy - r;
  const right = (rectangle.x + rectangle.w - mark.x) / sx + r;
  const bottom = (rectangle.y + rectangle.h - mark.y) / sy + r;
  return mark.points.some((b, i) => {
    const a = mark.points[i - 1] || b;
    let min = 0;
    let max = 1;
    for (const [start, delta, low, high] of [
      [a.x, b.x - a.x, left, right], [a.y, b.y - a.y, top, bottom],
    ]) {
      if (!delta) {
        if (start < low || start > high) return false;
        continue;
      }
      const inAt = (low - start) / delta;
      const outAt = (high - start) / delta;
      min = Math.max(min, Math.min(inAt, outAt));
      max = Math.min(max, Math.max(inAt, outAt));
    }
    return min <= max;
  });
}

export function resizeFrom(box, handle, dx, dy, keepRatio = false) {
  if (keepRatio) {
    const horizontal = handle.includes('w') ? -1 : Number(handle.includes('e'));
    const vertical = handle.includes('n') ? -1 : Number(handle.includes('s'));
    const x = horizontal * box.w;
    const y = vertical * box.h;
    const minimum = Math.min(1, Math.max(2 / box.w, 2 / box.h));
    const scale = Math.max(minimum, 1 + (dx * x + dy * y) / (x * x + y * y));
    const w = box.w * scale;
    const h = box.h * scale;
    return {
      x: box.x + (box.w - w) * (1 - horizontal) / 2,
      y: box.y + (box.h - h) * (1 - vertical) / 2,
      w, h,
    };
  }
  const left = handle.includes('w') ? Math.min(box.x + dx, box.x + box.w - 2) : box.x;
  const top = handle.includes('n') ? Math.min(box.y + dy, box.y + box.h - 2) : box.y;
  const right = handle.includes('e') ? Math.max(box.x + box.w + dx, box.x + 2) : box.x + box.w;
  const bottom = handle.includes('s') ? Math.max(box.y + box.h + dy, box.y + 2) : box.y + box.h;
  return { x: left, y: top, w: right - left, h: bottom - top };
}

export function remap(mark, before, after) {
  const sx = after.w / before.w;
  const sy = after.h / before.h;
  return { ...mark, x: after.x + (mark.x - before.x) * sx,
    y: after.y + (mark.y - before.y) * sy,
    w: (mark.w / before.w) * after.w, h: (mark.h / before.h) * after.h };
}

export class History {
  past = [];
  future = [];

  record(previous) {
    this.past.push(previous);
    if (this.past.length > HISTORY_LIMIT) this.past.shift();
    this.future = [];
  }

  undo(current) {
    if (!this.past.length) return null;
    this.future.push(current);
    return this.past.pop();
  }

  redo(current) {
    if (!this.future.length) return null;
    this.past.push(current);
    return this.future.pop();
  }
}

export function layoutText(mark, measure) {
  const lines = [];
  const width = mark.fixedWidth || Infinity;
  for (const paragraph of mark.text.replaceAll('\t', '    ').split('\n')) {
    let line = '';
    for (const word of paragraph.match(/\S+\s*|\s+/gu) || []) {
      if (line && measure(line + word.trimEnd()) > width) {
        lines.push(line.trimEnd());
        line = '';
      }
      for (const character of word) {
        if (line && /\S/u.test(character) && measure(line + character) > width) {
          lines.push(line.trimEnd());
          line = '';
        }
        line += character;
      }
    }
    lines.push(line.trimEnd());
  }
  return { lines, width: mark.fixedWidth || Math.max(8, ...lines.map(measure)) + 2,
    height: Math.max(1, lines.length) * mark.fontSize * 1.24 };
}
