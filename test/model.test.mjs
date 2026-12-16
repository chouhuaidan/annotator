import test from 'node:test';
import assert from 'node:assert/strict';
import { boxFor, History, hits, inMarquee, layoutText, makeInk, remap, resizeFrom } from '../web/model.mjs';

test('history retains the newest 400 edits and clears redo after a new edit', () => {
  const history = new History();
  for (let version = 0; version < 410; version++) history.record(version);
  assert.equal(history.past.length, 400);
  assert.equal(history.past[0], 10);
  assert.equal(history.undo(410), 409);
  assert.equal(history.redo(409), 410);
  history.undo(410);
  history.record(409);
  assert.equal(history.redo(411), null);
});

test('a marquee crossing an ink line selects it between recorded points', () => {
  const ink = makeInk([{ x: 10, y: 10 }, { x: 90, y: 90 }], 4, '#112233', .6);
  assert.equal(inMarquee(ink, { x: 48, y: 48, w: 4, h: 4 }), true);
  assert.equal(inMarquee(ink, { x: 60, y: 12, w: 10, h: 3 }), false);
  assert.equal(hits(ink, { x: 50, y: 50 }), true);
});

test('selection bounds include whole objects and resize from the opposite handle', () => {
  const image = { kind: 'image', x: 10, y: 20, w: 100, h: 200 };
  assert.equal(inMarquee(image, { x: 8, y: 18, w: 3, h: 3 }), true);
  assert.deepEqual(boxFor([image]), { x: 10, y: 20, w: 100, h: 200 });
  const larger = resizeFrom(image, 'nw', -10, -20);
  assert.deepEqual(larger, { x: 0, y: 0, w: 110, h: 220 });
  assert.deepEqual(remap(image, image, larger), { kind: 'image', ...larger });
  assert.deepEqual(resizeFrom(image, 'e', 25, 70), { x: 10, y: 20, w: 125, h: 200 });
});

test('text either grows horizontally or wraps to the width drawn by the user', () => {
  const measure = text => text.length * 5;
  const text = { text: 'One two three', fontSize: 16 };
  const automatic = layoutText(text, measure);
  const fixed = layoutText({ ...text, fixedWidth: 35 }, measure);
  assert.deepEqual(automatic.lines, ['One two three']);
  assert.deepEqual(fixed.lines, ['One two', 'three']);
  assert.equal(fixed.width, 35);
});

test('proportional resize keeps the ratio for corner and midpoint handles', () => {
  const box = { x: 10, y: 20, w: 100, h: 200 };
  assert.deepEqual(resizeFrom(box, 'nw', -50, -100, true), { x: -40, y: -80, w: 150, h: 300 });
  assert.deepEqual(resizeFrom(box, 'e', 50, 100, true), { x: 10, y: -30, w: 150, h: 300 });
  assert.deepEqual(resizeFrom(box, 's', 50, 100, true), { x: -15, y: 20, w: 150, h: 300 });
  assert.deepEqual(resizeFrom(box, 'se', -200, -400, true), { x: 10, y: 20, w: 2, h: 4 });
});
