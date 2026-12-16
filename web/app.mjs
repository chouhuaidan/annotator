import {
  PAGE, clamp, newPage, shortcuts, labels, corner, boxFor, makeInk, hits, inMarquee,
  resizeFrom, remap, History, layoutText,
} from './model.mjs';
import { openPDF, describePDF, renderPDFPage } from './pdf.mjs';

const $ = id => document.getElementById(id);
const svgNS = 'http://www.w3.org/2000/svg';
const icons = {
  logo: 'M5 16V5a2 2 0 0 1 2-2h8l4 4v5M14 3v5h5M9 19l1-4 7-7 3 3-7 7-4 1Z',
  library: 'M4 5h5v14H4zM10 5h4v14h-4zM16 5l3-1 4 14-4 1z',
  page: 'M6 3h8l4 4v14H6zM14 3v5h4M9 12h6m-6 4h6',
  home: 'm3 11 9-7 9 7M6 10v10h12V10m-8 10v-6h4v6',
  upload: 'M12 16V4m-4 4 4-4 4 4M4 15v5h16v-5',
  download: 'M12 4v12m-4-4 4 4 4-4M4 16v4h16v-4',
  plus: 'M12 5v14M5 12h14', minus: 'M5 12h14',
  chevron: 'm7 10 5 5 5-5', up: 'm7 14 5-5 5 5', down: 'm7 10 5 5 5-5',
  exit: 'M11 4H5v16h6m3-4 4-4-4-4m-5 4h9',
  keyboard: 'M3 6h18v12H3zM7 10h1m3 0h1m3 0h1m2 0h.1M7 14h1m3 0h6',
  undo: 'm8 5-5 5 5 5m-5-5h11a5 5 0 0 1 0 10h-3',
  redo: 'm16 5 5 5-5 5m5-5H10a5 5 0 0 0 0 10h3',
  save: 'M4 4h13l3 3v13H4zM8 4v6h8V4M8 20v-6h8v6',
  brush: 'm14 14 7-8c2-2-1-5-3-3l-8 7zm-4-4c-4-1-6 3-5 6l-2 3c5 1 9-1 9-5',
  eraser: 'm4 14 9-10a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-8 9H8zm4-4 8 8m-5 2h10',
  text: 'M5 8V5h14v3m-7-3v14m-4 0h8',
  select: 'm4 3 14 10-7 1-3 6-4-17Z',
  hand: 'M7 12V6a1.5 1.5 0 0 1 3 0v5-7a1.5 1.5 0 0 1 3 0v7-5a1.5 1.5 0 0 1 3 0v6-3a1.5 1.5 0 0 1 3 0v6c0 4-2 7-6 7h-1c-2 0-4-2-5-4l-3-4a1.5 1.5 0 0 1 2-2l2 2',
  fit: 'M8 4H4v4m12-4h4v4M4 16v4h4m12-4v4h-4M4 12h16',
  close: 'm6 6 12 12M18 6 6 18',
};

function svg(tag, attributes = {}) {
  const element = document.createElementNS(svgNS, tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

function icon(name) {
  const image = svg('svg', { class: 'icon', viewBox: '0 0 24 24', fill: 'none',
    stroke: 'currentColor', 'stroke-width': 1.65, 'stroke-linecap': 'round',
    'stroke-linejoin': 'round', 'aria-hidden': 'true' });
  image.append(svg('path', { d: icons[name] }));
  return image;
}

document.querySelectorAll('[data-icon]').forEach(element => element.prepend(icon(element.dataset.icon)));
document.querySelectorAll('[data-prefix]').forEach(element => element.prepend(icon(element.dataset.prefix)));
document.querySelectorAll('[data-suffix]').forEach(element => element.append(icon(element.dataset.suffix)));

const viewport = $('viewport');
const toolCursor = document.createElement('div');
toolCursor.className = 'tool-cursor';
toolCursor.hidden = true;
toolCursor.setAttribute('aria-hidden', 'true');
viewport.append(toolCursor);
let cursorPoint;
const namespace = 'annotator.settings.v1';
const clipboardMime = 'application/x-annotator-objects+json';
const clipboardPrefix = 'ANNOTATOR_OBJECTS_V1\n';
const textSize = 16;
const workspaceTools = ['select', 'brush', 'eraser', 'text', 'hand'];
const sizes = { brush: 3, eraser: 16, text: textSize };
const tools = new Map();
const views = new Map();
const textMeasure = document.createElement('canvas').getContext('2d');
let settings;
try { settings = { ...shortcuts, ...JSON.parse(localStorage.getItem(namespace)) }; }
catch { settings = { ...shortcuts }; }
let project, original, pdf, history, savedPages, gesture, editing, selection, pendingClose;
let clipboard, lastPointer, noticeTimer, shortcutCapture;
let activeIndex = 0;
let zoom = 1;
let currentTool = 'brush';
let recentTool = 'brush';
let brushColor = '#242038';
let opacity = 1;
let savePending;
let busy = false;

for (const name of workspaceTools) {
  const button = document.createElement('button');
  button.className = 'tool';
  button.dataset.action = name;
  button.append(icon(name), labels[name]);
  $('tool-buttons').append(button);
  tools.set(name, button);
}

function notify(message, error = false) {
  const toast = $('toast');
  toast.textContent = message;
  toast.dataset.error = error;
  toast.hidden = false;
  clearTimeout(noticeTimer);
  noticeTimer = setTimeout(() => { toast.hidden = true; }, error ? 6500 : 2900);
}

function failure(error) {
  notify(error.message || String(error), true);
}

async function request(path, options) {
  const response = await fetch(path, options);
  if (!response.ok) {
    const message = await response.json().catch(() => ({}));
    throw new Error(message.error || 'The request could not be completed.');
  }
  return response;
}

const put = (path, body) => request(path, {
  method: 'PUT', headers: { 'X-Annotator': '1',
    'Content-Type': typeof body === 'string' ? 'application/json' : 'application/pdf' }, body,
});
const projectURL = item => `/api/project/${item.id}`;

function updateChrome() {
  if (!project) return;
  $('save-state').textContent = project.pages === savedPages ? 'Saved' : 'Unsaved changes';
  $('document-name').textContent = project.name;
  document.title = `${project.name} - Annotator`;
  $('page-count').textContent = `/ ${project.pages.length}`;
  $('page-number').max = project.pages.length;
  $('page-number').value = activeIndex + 1;
  for (const [action, disabled] of Object.entries({
    undo: !history.past.length, redo: !history.future.length,
    'remove-page': project.pages.length <= 1, 'prev-page': activeIndex === 0,
    'next-page': activeIndex >= project.pages.length - 1,
  })) document.querySelector(`[data-action="${action}"]`).disabled = disabled;
}

function closeMenu() {
  $('files-menu').hidden = true;
  $('files-button').setAttribute('aria-expanded', 'false');
}

async function showLibrary() {
  $('editor').hidden = true;
  $('home').hidden = false;
  document.title = 'Annotator';
  closeMenu();
  observer.disconnect();
  views.clear();
  $('pages').replaceChildren();
  const oldPDF = pdf;
  project = original = pdf = undefined;
  if (oldPDF) oldPDF.destroy().catch(() => {});
  const items = await request('/api/library').then(response => response.json());
  const grid = $('recent-grid');
  grid.replaceChildren();
  $('recent-count').textContent = `${items.length} ${items.length === 1 ? 'document' : 'documents'}`;
  $('empty').hidden = items.length !== 0;
  for (const item of items) {
    const card = document.createElement('button');
    const preview = document.createElement('span');
    const info = document.createElement('span');
    const title = document.createElement('strong');
    const detail = document.createElement('small');
    card.className = 'recent-card';
    preview.className = 'preview';
    info.className = 'recent-info';
    if (item.thumbnail) {
      const image = document.createElement('img');
      image.src = item.thumbnail;
      image.alt = '';
      preview.append(image);
    } else {
      const paper = document.createElement('span');
      paper.className = 'placeholder-paper';
      paper.append(icon('page'));
      preview.append(paper);
    }
    title.textContent = item.name;
    detail.textContent = `${item.pages} ${item.pages === 1 ? 'page' : 'pages'} · ${new Date(item.updated).toLocaleDateString()}`;
    info.append(title, detail);
    card.append(preview, info);
    card.addEventListener('click', () => run(async () => {
      const record = await request(projectURL(item)).then(response => response.json());
      const bytes = record.hasSource
        ? await request(`${projectURL(item)}/source`).then(response => response.arrayBuffer()) : null;
      openProject(record, bytes, bytes ? await openPDF(bytes) : null);
    }));
    grid.append(card);
  }
}

function openProject(record, bytes, pdfDocument) {
  project = record;
  original = bytes;
  pdf = pdfDocument;
  history = new History();
  savedPages = project.pages;
  activeIndex = 0;
  selection = null;
  lastPointer = null;
  $('home').hidden = true;
  $('editor').hidden = false;
  viewport.scrollTop = 0;
  viewport.scrollLeft = 0;
  zoom = Math.min(1, fitScale());
  buildPages();
  viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2);
  setTool('brush');
  updateChrome();
}

async function createProject(name, pages, bytes = null, pdfDocument = null) {
  const record = { id: crypto.randomUUID(), name, pages, hasSource: !!bytes, updated: Date.now() };
  if (bytes) {
    const thumbnail = document.createElement('canvas');
    await renderPDFPage(pdfDocument, 0, thumbnail, 150 / pages[0].width);
    record.thumbnail = thumbnail.toDataURL('image/webp', .75);
    await put(`${projectURL(record)}/source`, bytes);
  }
  await put(projectURL(record), JSON.stringify(record));
  openProject(record, bytes, pdfDocument);
}

async function save() {
  if (!project) return;
  commitText();
  const record = { ...project, updated: Date.now() };
  const previous = savePending;
  const promise = (previous || Promise.resolve()).catch(() => {}).then(() => put(projectURL(record), JSON.stringify(record)));
  savePending = promise;
  try {
    await promise;
    if (project?.id === record.id) {
      project.updated = record.updated;
      savedPages = record.pages;
      updateChrome();
      notify('Saved to your library');
    }
  } finally {
    if (savePending === promise) savePending = null;
  }
}

async function exportCurrent() {
  commitText();
  const filename = `${project.name.replace(/[\\/:*?"<>|]/g, '_')}.pdf`;
  let handle;
  if ('showSaveFilePicker' in window) {
    try {
      handle = await window.showSaveFilePicker({ suggestedName: filename, startIn: 'downloads',
        types: [{ description: 'PDF document', accept: { 'application/pdf': ['.pdf'] } }] });
    } catch (error) {
      if (error.name === 'AbortError') return;
      if (error.name !== 'SecurityError' && error.name !== 'NotAllowedError') throw error;
    }
  }
  const bytes = await request('/api/export', {
    method: 'POST', headers: { 'X-Annotator': '1' }, body: JSON.stringify(project),
  }).then(response => response.arrayBuffer());
  if (handle) {
    const stream = await handle.createWritable();
    await stream.write(bytes);
    await stream.close();
  } else {
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/pdf' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  notify('PDF exported');
}

function exitOrHome(action) {
  commitText();
  if (project && project.pages !== savedPages) {
    pendingClose = action;
    $('close-dialog').showModal();
    return;
  }
  return leave(action);
}

async function leave(action) {
  if (action === 'home') return showLibrary();
  await request('/api/exit', { method: 'POST', headers: { 'X-Annotator': '1' } });
  window.close();
  document.body.replaceChildren();
  const closed = document.createElement('main');
  closed.className = 'library-main';
  closed.textContent = 'Annotator is closed. You can close this window.';
  document.body.append(closed);
}

function changePages(pages, rebuild = false) {
  if (pages === project.pages) return;
  history.record(project.pages);
  applyPages(pages, rebuild);
}

function applyPages(pages, rebuild = false) {
  const old = project.pages;
  project.pages = pages;
  activeIndex = Math.min(activeIndex, pages.length - 1);
  if (rebuild || old.length !== pages.length) buildPages();
  else for (const [index, page] of pages.entries()) {
    if (old[index] !== page) drawPage(page.id);
  }
  updateChrome();
}

function updateMarks(id, marks) {
  const page = getPage(id);
  if (!page || page.marks === marks) return;
  changePages(project.pages.map(item => item.id === id ? { ...item, marks } : item));
}

function undoRedo(action) {
  commitText();
  const pages = history[action](project.pages);
  if (!pages) return;
  clearSelection();
  applyPages(pages);
}

function removePage() {
  if (project.pages.length <= 1) return;
  clearSelection();
  changePages(project.pages.slice(0, -1), true);
  goToPage(project.pages.length - 1);
}

function addPage() {
  clearSelection();
  const previous = project.pages.at(-1);
  changePages([...project.pages, newPage(previous || PAGE)], true);
  goToPage(project.pages.length - 1);
}

function goToPage(index) {
  activeIndex = clamp(index, 0, project.pages.length - 1);
  const view = views.get(project.pages[activeIndex].id);
  viewport.scrollTop = view.row.offsetTop - $('pages').offsetTop;
  updateChrome();
}

const getPage = id => project?.pages.find(page => page.id === id);

const observer = new IntersectionObserver(entries => {
  for (const entry of entries) if (entry.isIntersecting) {
    const view = views.get(entry.target.dataset.page);
    if (view) queueRaster(view);
  }
}, { root: viewport, rootMargin: '380px 0px' });

function queueRaster(view) {
  const page = getPage(view.id);
  if (!page?.source || !pdf) return;
  const scale = Math.min(3, Math.max(.8, zoom * devicePixelRatio * 1.15));
  if (view.rendering || Math.abs((view.rasterScale || 0) - scale) < .12) return;
  view.rendering = true;
  const buffer = document.createElement('canvas');
  renderPDFPage(pdf, page.source.index, buffer, scale).then(() => {
    if (views.get(view.id) !== view) return;
    buffer.className = 'pdf-canvas';
    buffer.setAttribute('aria-hidden', 'true');
    view.surface.querySelector('canvas')?.remove();
    view.surface.prepend(buffer);
    view.rasterScale = scale;
  }).catch(error => {
    if (views.get(view.id) === view) failure(error);
  }).finally(() => { view.rendering = false; });
}

function buildPages() {
  const container = $('pages');
  const keep = new Set(project.pages.map(page => page.id));
  for (const [id, view] of views) if (!keep.has(id)) {
    observer.unobserve(view.row);
    view.row.remove();
    views.delete(id);
  }
  project.pages.forEach((page, index) => {
    let view = views.get(page.id);
    if (!view) {
      const row = document.createElement('div');
      row.className = 'page-row';
      row.dataset.page = page.id;
      const surface = document.createElement('div');
      surface.className = 'page-surface';
      const layer = svg('svg', { class: 'marks', viewBox: `0 0 ${page.width} ${page.height}` });
      layer.setAttribute('aria-label', `Annotations on page ${index + 1}`);
      const label = document.createElement('span');
      label.className = 'page-label';
      surface.append(layer);
      row.append(surface, label);
      view = { id: page.id, row, surface, layer, label };
      views.set(page.id, view);
      container.append(row);
      observer.observe(row);
    }
    view.label.textContent = `Page ${index + 1}`;
    drawPage(page.id);
  });
  applyZoom();
}

function fitScale() {
  return clamp((viewport.clientWidth - 84) / Math.max(...project.pages.map(page => page.width)), .18, 4);
}

function applyZoom() {
  for (const [id, view] of views) {
    const page = getPage(id);
    view.surface.style.width = `${page.width * zoom}px`;
    view.surface.style.height = `${page.height * zoom}px`;
    view.row.style.setProperty('--gutter', `${Math.max(38, 120 * zoom)}px`);
    const rect = view.surface.getBoundingClientRect();
    const root = viewport.getBoundingClientRect();
    if (rect.bottom >= root.top - 400 && rect.top <= root.bottom + 400) queueRaster(view);
  }
  $('zoom-value').textContent = `${Math.round(zoom * 100)}%`;
  updateToolCursor();
}

function setZoom(level, anchor) {
  commitText();
  const view = views.get(project.pages[activeIndex].id);
  const bounds = viewport.getBoundingClientRect();
  const point = anchor || { clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 };
  const before = relative(point, view);
  zoom = clamp(level, .18, 4);
  applyZoom();
  const after = view.surface.getBoundingClientRect();
  viewport.scrollLeft += after.left + before.x * zoom - point.clientX;
  viewport.scrollTop += after.top + before.y * zoom - point.clientY;
  if (selection) drawPage(selection.pageId);
}

function drawMark(mark) {
  const sx = mark.w / mark.baseW;
  const sy = mark.h / mark.baseH;
  const group = svg('g', { transform: `translate(${mark.x}, ${mark.y}) scale(${sx}, ${sy})`, opacity: mark.opacity });
  if (mark.kind === 'ink') {
    const [start] = mark.points;
    let d = `M ${start.x} ${start.y}`;
    d += mark.points.length === 1 ? ' l .001 0' : mark.points.slice(1).map(({ x, y }) => ` L ${x} ${y}`).join('');
    group.append(svg('path', { d, fill: 'none', stroke: mark.color, 'stroke-width': mark.size,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
  } else if (mark.kind === 'image') {
    group.append(svg('image', { href: mark.src, width: mark.baseW, height: mark.baseH, preserveAspectRatio: 'none' }));
  } else {
    const node = svg('text', { fill: mark.color, 'font-family': 'Annotation, Arial, sans-serif', 'font-size': mark.fontSize });
    node.style.whiteSpace = 'pre';
    mark.lines.forEach((line, index) => {
      const span = svg('tspan', { x: 0, y: mark.fontSize * (1 + 1.24 * index) });
      span.textContent = line;
      node.append(span);
    });
    group.append(node);
  }
  return group;
}

function selectionBox(box) {
  const group = svg('g');
  const attributes = { x: box.x, y: box.y, width: box.w, height: box.h };
  group.append(svg('rect', { ...attributes, class: 'select-hit', 'data-selection': 'move' }));
  group.append(svg('rect', { ...attributes, class: 'selection', 'pointer-events': 'none' }));
  for (const [handle, x, y] of [
    ['nw', 0, 0], ['n', .5, 0], ['ne', 1, 0], ['e', 1, .5],
    ['se', 1, 1], ['s', .5, 1], ['sw', 0, 1], ['w', 0, .5],
  ]) {
    const size = 7 / zoom;
    group.append(svg('rect', { x: box.x + box.w * x - size / 2, y: box.y + box.h * y - size / 2,
      width: size, height: size, class: 'handle', 'data-handle': handle, style: `cursor:${handle}-resize` }));
  }
  return group;
}

function drawPage(id) {
  const view = views.get(id);
  const page = getPage(id);
  if (!view || !page || editing?.pageId === id) return;
  const active = gesture?.pageId === id ? gesture : null;
  const marks = active?.preview || page.marks;
  const nodes = marks.map(drawMark);
  if (active?.kind === 'brush' && active.points.length) {
    nodes.push(drawMark(makeInk(active.points, sizes.brush, brushColor, opacity)));
  }
  if (selection?.pageId === id) {
    const box = boxFor(marks.filter(mark => selection.ids.has(mark.id)));
    if (box) nodes.push(selectionBox(box));
  }
  if ((active?.kind === 'marquee' || active?.kind === 'text') && active.current) {
    const { x, y, w, h } = corner(active.start, active.current);
    nodes.push(svg('rect', { x, y, width: w, height: h, class: 'selection marquee' }));
  }
  view.layer.replaceChildren(...nodes);
}

function selectMarks(pageId, ids) {
  const previous = selection?.pageId;
  selection = ids.length ? { pageId, ids: new Set(ids) } : null;
  if (previous && previous !== pageId) drawPage(previous);
  if (pageId) drawPage(pageId);
}

function clearSelection() {
  const page = selection?.pageId;
  selection = null;
  if (page) drawPage(page);
}

function selectedMarks() {
  if (!selection) return [];
  return getPage(selection.pageId)?.marks.filter(mark => selection.ids.has(mark.id)) || [];
}

function deleteSelection() {
  const marks = selectedMarks();
  if (!marks.length) return;
  const { pageId, ids } = selection;
  clearSelection();
  updateMarks(pageId, getPage(pageId).marks.filter(mark => !ids.has(mark.id)));
}

const relative = (event, view) => {
  const rect = view.surface.getBoundingClientRect();
  return { x: (event.clientX - rect.left) / zoom, y: (event.clientY - rect.top) / zoom };
};

function setTool(tool) {
  commitText();
  if (tool !== 'select') clearSelection();
  currentTool = tool;
  if (tool === 'brush' || tool === 'eraser') recentTool = tool;
  viewport.dataset.tool = tool;
  for (const [name, button] of tools) {
    button.setAttribute('aria-pressed', name === tool);
    button.title = `${labels[name]} (${settings[name].join(' or ')})`;
  }
  updateSize();
}

function updateSize() {
  const tool = currentTool === 'text' ? 'text' : recentTool;
  $('size-label').textContent = `${labels[tool]} size`;
  $('size-value').textContent = `${sizes[tool]} pt`;
  $('size').value = sizes[tool];
  updateToolCursor();
}

function updateToolCursor() {
  toolCursor.hidden = !cursorPoint || (currentTool !== 'brush' && currentTool !== 'eraser');
  if (toolCursor.hidden) return;
  const diameter = sizes[currentTool] * zoom;
  toolCursor.style.width = toolCursor.style.height = `${diameter}px`;
  toolCursor.style.left = `${cursorPoint.x}px`;
  toolCursor.style.top = `${cursorPoint.y}px`;
}

function addPoint(state, point, shift) {
  if (shift) {
    state.lockOrigin ||= state.points.at(-1);
    const dx = point.x - state.lockOrigin.x;
    const dy = point.y - state.lockOrigin.y;
    if (!state.lock) {
      if (Math.hypot(dx, dy) < 3 / zoom) return;
      state.lock = Math.abs(dx) >= Math.abs(dy) ? 'x' : 'y';
    }
  } else {
    state.lock = null;
    state.lockOrigin = null;
  }
  if (state.lock === 'x') point = { ...point, y: state.lockOrigin.y };
  if (state.lock === 'y') point = { ...point, x: state.lockOrigin.x };
  const previous = state.points.at(-1);
  if (point.x !== previous.x || point.y !== previous.y) state.points.push(point);
}

viewport.addEventListener('pointerdown', event => {
  if (event.button !== 0 || !project || gesture || event.target.closest('button,textarea')) return;
  const row = event.target.closest('.page-row');
  if (!row && currentTool !== 'hand') return;
  commitText();
  const pageId = row?.dataset.page;
  const view = views.get(pageId);
  const page = getPage(pageId);
  const start = view ? relative(event, view) : null;
  const common = { pageId, view, start, pointerId: event.pointerId, clientX: event.clientX, clientY: event.clientY };
  lastPointer = start ? { pageId, ...start } : lastPointer;
  event.preventDefault();
  viewport.focus({ preventScroll: true });
  if (currentTool === 'hand') {
    gesture = { ...common, kind: 'hand', top: viewport.scrollTop, left: viewport.scrollLeft };
    viewport.classList.add('panning');
  } else if (currentTool === 'brush') {
    gesture = { ...common, kind: 'brush', points: [start] };
    drawPage(pageId);
  } else if (currentTool === 'eraser') {
    gesture = { ...common, kind: 'erase', preview: page.marks, last: start };
    eraseAt(gesture, start);
  } else if (currentTool === 'text') {
    const existing = page.marks.findLast(mark => mark.kind === 'text' && hits(mark, start));
    if (existing) {
      beginText(pageId, existing);
      return;
    }
    gesture = { ...common, kind: 'text' };
  } else {
    const handle = event.target.dataset.handle;
    const selected = selection?.pageId === pageId ? selectedMarks() : [];
    if (selected.length && (handle || event.target.dataset.selection === 'move')) {
      gesture = { ...common, kind: handle ? 'resize' : 'move', handle, box: boxFor(selected),
        ids: new Set(selected.map(mark => mark.id)), marks: page.marks };
    } else {
      clearSelection();
      gesture = { ...common, kind: 'marquee' };
    }
  }
  viewport.setPointerCapture(event.pointerId);
});

function eraseAt(state, point) {
  const distance = Math.hypot(point.x - state.last.x, point.y - state.last.y);
  const stride = Math.max(1, sizes.eraser / 4);
  const steps = Math.max(1, Math.ceil(distance / stride));
  const points = Array.from({ length: steps }, (_, index) => {
    const t = (index + 1) / steps;
    return { x: state.last.x + (point.x - state.last.x) * t, y: state.last.y + (point.y - state.last.y) * t };
  });
  const remaining = state.preview.filter(mark => mark.kind !== 'ink' ||
    !points.some(sample => hits(mark, sample, sizes.eraser / 2)));
  if (remaining.length !== state.preview.length) state.preview = remaining;
  state.last = point;
  drawPage(state.pageId);
}

function moveGesture(event) {
  const state = gesture;
  if (!state || state.pointerId !== event.pointerId) return;
  if (state.kind === 'hand') {
    viewport.scrollLeft = state.left - (event.clientX - state.clientX);
    viewport.scrollTop = state.top - (event.clientY - state.clientY);
    return;
  }
  const point = relative(event, state.view);
  state.current = point;
  if (state.kind === 'brush') {
    const events = event.getCoalescedEvents?.() || [];
    for (const sample of events.length ? events : [event]) addPoint(state, relative(sample, state.view), event.shiftKey);
  } else if (state.kind === 'erase') {
    eraseAt(state, point);
    return;
  } else if (state.kind === 'resize' || state.kind === 'move') {
    state.clientPoint = { clientX: event.clientX, clientY: event.clientY };
    const dx = point.x - state.start.x;
    const dy = point.y - state.start.y;
    const nextBox = state.kind === 'resize' ? resizeFrom(state.box, state.handle, dx, dy, event.shiftKey)
      : { ...state.box, x: state.box.x + dx, y: state.box.y + dy };
    if (dx || dy) state.preview = state.marks.map(mark => state.ids.has(mark.id) ? remap(mark, state.box, nextBox) : mark);
    else state.preview = null;
  }
  drawPage(state.pageId);
}

viewport.addEventListener('pointermove', event => {
  const target = viewport.hasPointerCapture(event.pointerId)
    ? document.elementFromPoint(event.clientX, event.clientY) : event.target;
  cursorPoint = event.pointerType !== 'touch' && target?.closest('.page-row') && viewport.contains(target)
    ? { x: event.clientX, y: event.clientY } : null;
  updateToolCursor();
  if (gesture) return moveGesture(event);
  const pageId = event.target.closest('.page-row')?.dataset.page;
  if (pageId) lastPointer = { pageId, ...relative(event, views.get(pageId)) };
});

viewport.addEventListener('pointerleave', () => {
  cursorPoint = null;
  updateToolCursor();
});

for (const type of ['keydown', 'keyup']) {
  window.addEventListener(type, event => {
    if (event.key === 'Shift' && gesture?.kind === 'resize' && gesture.clientPoint) {
      moveGesture({ ...gesture.clientPoint, pointerId: gesture.pointerId, shiftKey: event.shiftKey });
    }
  });
}

viewport.addEventListener('pointerup', event => {
  const state = gesture;
  if (!state || state.pointerId !== event.pointerId) return;
  moveGesture(event);
  gesture = null;
  viewport.classList.remove('panning');
  if (state.kind === 'hand') return;
  const page = getPage(state.pageId);
  const point = state.current || state.start;
  const distance = Math.hypot(point.x - state.start.x, point.y - state.start.y) * zoom;
  if (state.kind === 'brush') {
    updateMarks(page.id, [...page.marks, makeInk(state.points, sizes.brush, brushColor, opacity)]);
  } else if (state.kind === 'move' && state.preview) {
    const target = document.elementFromPoint(event.clientX, event.clientY)?.closest('.page-surface');
    const targetId = target?.closest('.page-row')?.dataset.page;
    if (targetId && targetId !== page.id) {
      const newPoint = relative(event, views.get(targetId));
      const moved = state.preview.filter(mark => state.ids.has(mark.id)).map(mark => ({
        ...mark, x: mark.x + newPoint.x - point.x, y: mark.y + newPoint.y - point.y,
      }));
      selection = { pageId: targetId, ids: state.ids };
      changePages(project.pages.map(item => {
        if (item.id === page.id) return { ...item, marks: item.marks.filter(mark => !state.ids.has(mark.id)) };
        if (item.id === targetId) return { ...item, marks: [...item.marks, ...moved] };
        return item;
      }));
    } else updateMarks(page.id, state.preview);
  } else if (state.preview) updateMarks(page.id, state.preview);
  else if (state.kind === 'marquee') {
    const marked = distance < 4
      ? [page.marks.findLast(mark => hits(mark, point, 3 / zoom))].filter(Boolean)
      : page.marks.filter(mark => inMarquee(mark, corner(state.start, point)));
    selectMarks(page.id, marked.map(mark => mark.id));
  } else if (state.kind === 'text') {
    beginText(page.id, null, distance >= 4
      ? { ...state.start, x: Math.min(state.start.x, point.x), width: Math.max(24, Math.abs(state.start.x - point.x)) }
      : state.start);
  }
  drawPage(page.id);
});

viewport.addEventListener('pointercancel', () => {
  const page = gesture?.pageId;
  gesture = null;
  viewport.classList.remove('panning');
  if (page) drawPage(page);
});

function measureText(mark) {
  textMeasure.font = `${mark.fontSize}px Annotation, Arial, sans-serif`;
  const measured = layoutText(mark, text => textMeasure.measureText(text).width);
  const sx = mark.w ? mark.w / mark.baseW : 1;
  const sy = mark.h ? mark.h / mark.baseH : 1;
  return { ...mark, lines: measured.lines, baseW: measured.width, baseH: measured.height,
    w: measured.width * sx, h: measured.height * sy };
}

function textMark(text, point, width) {
  return measureText({ id: crypto.randomUUID(), kind: 'text', text, x: point.x, y: point.y,
    fixedWidth: width, fontSize: sizes.text, color: brushColor, opacity });
}

function beginText(pageId, existing, point) {
  const view = views.get(pageId);
  const mark = existing || textMark('', point, point.width);
  if (existing) {
    const page = getPage(pageId);
    view.layer.replaceChildren(...page.marks.filter(item => item.id !== mark.id).map(drawMark));
  }
  const foreign = svg('foreignObject', { x: mark.x, y: mark.y });
  const area = document.createElement('textarea');
  area.className = 'text-editor';
  area.value = mark.text;
  area.setAttribute('aria-label', 'Annotation text');
  area.spellcheck = false;
  area.wrap = mark.fixedWidth ? 'soft' : 'off';
  area.style.color = mark.color;
  area.style.fontSize = `${mark.fontSize}px`;
  area.style.lineHeight = '1.24';
  foreign.append(area);
  view.layer.append(foreign);
  const update = () => {
    const preview = measureText({ ...mark, text: area.value });
    const sx = preview.w / preview.baseW;
    const sy = preview.h / preview.baseH;
    const width = Math.max(preview.baseW, mark.fixedWidth ? 0 : 24);
    const height = Math.max(preview.baseH, mark.fontSize * 1.24);
    foreign.setAttribute('width', width * sx + 1);
    foreign.setAttribute('height', height * sy + 1);
    area.style.width = `${width}px`;
    area.style.height = `${height}px`;
    area.style.transform = `scale(${sx}, ${sy})`;
    area.style.transformOrigin = 'top left';
  };
  editing = { pageId, mark, area, existing };
  area.addEventListener('input', update);
  area.addEventListener('blur', () => commitText());
  area.addEventListener('keydown', event => {
    if (event.key === 'Escape') commitText(true);
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault();
      commitText();
    }
  });
  update();
  area.focus({ preventScroll: true });
  area.setSelectionRange(area.value.length, area.value.length);
}

function commitText(cancel = false) {
  if (!editing) return;
  const { pageId, mark, area, existing } = editing;
  editing = null;
  const page = getPage(pageId);
  if (!page) return;
  if (cancel || area.value === existing?.text || (!existing && !area.value.trim())) {
    drawPage(pageId);
    return;
  }
  const next = measureText({ ...mark, text: area.value });
  let marks = page.marks;
  if (existing) marks = marks.flatMap(item => item.id !== mark.id ? [item] : area.value.trim() ? [next] : []);
  else marks = [...marks, next];
  updateMarks(pageId, marks);
}

viewport.addEventListener('dblclick', event => {
  if (currentTool !== 'select') return;
  const pageId = event.target.closest('.page-row')?.dataset.page;
  if (!pageId) return;
  const point = relative(event, views.get(pageId));
  const mark = getPage(pageId).marks.findLast(item => item.kind === 'text' && hits(item, point));
  if (mark) {
    clearSelection();
    beginText(pageId, mark);
  }
});

viewport.addEventListener('wheel', event => {
  if (!project || !settings.zoomWheel.includes(modifiedKey(event, 'Scroll'))) return;
  event.preventDefault();
  setZoom(zoom * Math.exp(-event.deltaY * .0018), event);
}, { passive: false });

viewport.addEventListener('scroll', () => {
  if (!project) return;
  const middle = viewport.getBoundingClientRect().top + viewport.clientHeight * .42;
  const index = project.pages.findIndex(page => views.get(page.id).row.getBoundingClientRect().bottom >= middle);
  if (index >= 0 && index !== activeIndex) {
    activeIndex = index;
    updateChrome();
  }
}, { passive: true });

function clipboardRecord() {
  const marks = selectedMarks();
  return marks.length ? { version: 1, marks } : null;
}

function readClipboardRecord(value) {
  try {
    const item = JSON.parse(value);
    if (item.version !== 1 || !Array.isArray(item.marks) || !item.marks.length) return null;
    const valid = item.marks.every(mark => mark &&
      [mark.x, mark.y, mark.w, mark.h, mark.baseW, mark.baseH, mark.opacity].every(Number.isFinite) &&
      mark.w > 0 && mark.h > 0 && mark.baseW > 0 && mark.baseH > 0 && mark.opacity >= 0 && mark.opacity <= 1 &&
      (mark.kind === 'image' ? /^data:image\/png;base64,/.test(mark.src)
        : /^#[\da-f]{6}$/i.test(mark.color) && (mark.kind === 'text'
          ? typeof mark.text === 'string' && mark.lines?.every(line => typeof line === 'string') && Number.isFinite(mark.fontSize)
          : mark.kind === 'ink' && Number.isFinite(mark.size) && mark.points?.length &&
            mark.points.every(point => Number.isFinite(point.x) && Number.isFinite(point.y)))));
    return valid ? item : null;
  } catch {
    return null;
  }
}

function pastePoint() {
  const page = project.pages[activeIndex];
  const bounds = viewport.getBoundingClientRect();
  const center = relative({ clientX: bounds.left + bounds.width / 2, clientY: bounds.top + bounds.height / 2 }, views.get(page.id));
  return lastPointer && getPage(lastPointer.pageId) ? lastPointer : {
    pageId: page.id, x: clamp(center.x, 20, page.width - 20),
    y: clamp(center.y, 20, page.height - 20),
  };
}

function placeMarks(marks, point) {
  const page = getPage(point.pageId);
  if (!page) return;
  const box = boxFor(marks);
  const pasted = marks.map(mark => ({
    ...mark, id: crypto.randomUUID(),
    x: mark.x - box.x + point.x,
    y: mark.y - box.y + point.y,
  }));
  setTool('select');
  updateMarks(page.id, [...page.marks, ...pasted]);
  selectMarks(page.id, pasted.map(mark => mark.id));
}

async function pasteImage(blob, point) {
  const image = await createImageBitmap(blob);
  const canvas = document.createElement('canvas');
  const limit = Math.min(1, 4096 / Math.max(image.width, image.height));
  canvas.width = Math.max(1, Math.round(image.width * limit));
  canvas.height = Math.max(1, Math.round(image.height * limit));
  canvas.getContext('2d').drawImage(image, 0, 0, canvas.width, canvas.height);
  const scale = Math.min(1, (getPage(point.pageId)?.width || PAGE.width) * .55 / Math.max(image.width, image.height));
  const w = Math.max(1, image.width * scale);
  const h = Math.max(1, image.height * scale);
  image.close();
  placeMarks([{ kind: 'image', src: canvas.toDataURL(), x: 0, y: 0, w, h, baseW: w, baseH: h, opacity: 1 }], point);
}

async function paste({ rich, plain, image }, point = pastePoint()) {
  const record = readClipboardRecord(rich || '') ||
    (plain?.startsWith(clipboardPrefix) ? readClipboardRecord(plain.slice(clipboardPrefix.length)) : null);
  if (record) placeMarks(record.marks, point);
  else if (image) await pasteImage(image, point);
  else if (plain && !plain.startsWith(clipboardPrefix)) placeMarks([textMark(plain, point)], point);
}

const isTyping = target => target instanceof Element &&
  !!target.closest('input,textarea,select,[contenteditable=true]');

for (const action of ['copy', 'cut']) {
  document.addEventListener(action, event => {
    if (!project || isTyping(event.target)) return;
    const record = clipboardRecord();
    if (!record || !event.clipboardData) return;
    event.preventDefault();
    clipboard = record;
    const encoded = JSON.stringify(record);
    event.clipboardData.setData(clipboardMime, encoded);
    event.clipboardData.setData('text/plain', clipboardPrefix + encoded);
    if (action === 'cut') deleteSelection();
    notify(action === 'cut' ? 'Selection cut' : 'Selection copied');
  });
}

document.addEventListener('paste', event => {
  if (!project || isTyping(event.target) || !event.clipboardData) return;
  const data = event.clipboardData;
  const rich = data.getData(clipboardMime);
  const plain = data.getData('text/plain');
  const image = [...data.items].find(item => item.type.startsWith('image/'))?.getAsFile();
  if (!rich && !plain && !image) return;
  event.preventDefault();
  paste({ rich, plain, image }).catch(failure);
});

async function customClipboard(action) {
  if (action === 'paste') {
    let payload;
    try {
      const items = await navigator.clipboard.read();
      const png = items.find(item => item.types.includes('image/png'));
      const text = items.find(item => item.types.includes('text/plain'));
      payload = { image: png && await png.getType('image/png'),
        plain: text && await (await text.getType('text/plain')).text() };
    } catch (error) {
      if (!clipboard) throw error;
      placeMarks(clipboard.marks, pastePoint());
      return;
    }
    return paste(payload);
  }
  const record = clipboardRecord();
  if (!record) return;
  clipboard = record;
  await navigator.clipboard.writeText(clipboardPrefix + JSON.stringify(record));
  if (action === 'cut') deleteSelection();
}

function rgbFor(hex) {
  return [1, 3, 5].map(index => parseInt(hex.slice(index, index + 2), 16));
}

function hslFor(hex) {
  const [r, g, b] = rgbFor(hex).map(channel => channel / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const light = (min + max) / 2;
  if (max === min) return { hue: 0, saturation: 0, light };
  const delta = max - min;
  let hue = max === r ? (g - b) / delta : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  hue = (hue + 6) % 6;
  return { hue: hue * 60, saturation: delta / (1 - Math.abs(2 * light - 1)), light };
}

const hexFor = channels => '#' + channels.map(channel => Math.round(channel).toString(16).padStart(2, '0')).join('');
function hslToHex({ hue, saturation, light }) {
  const a = saturation * Math.min(light, 1 - light);
  const channel = offset => {
    const k = (offset + hue / 30) % 12;
    return 255 * (light - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)));
  };
  return hexFor([channel(0), channel(8), channel(4)]);
}

let hsl = hslFor(brushColor);
const spectrum = $('spectrum');
const colors = spectrum.getContext('2d');
const hueGradient = colors.createLinearGradient(0, 0, spectrum.width, 0);
const grayGradient = colors.createLinearGradient(0, 0, 0, spectrum.height);
['#f00', '#ff0', '#0f0', '#0ff', '#00f', '#f0f', '#f00'].forEach((color, i) => hueGradient.addColorStop(i / 6, color));
grayGradient.addColorStop(0, '#80808000');
grayGradient.addColorStop(1, '#808080');

function updateColor() {
  const { hue, saturation, light } = hsl;
  $('swatch').style.background = brushColor;
  $('hex').value = brushColor.toUpperCase();
  rgbFor(brushColor).forEach((channel, index) => { $(['red', 'green', 'blue'][index]).value = channel; });
  $('lightness').value = Math.round(light * 100);
  $('lightness').style.background = `linear-gradient(white, hsl(${hue} ${saturation * 100}% 50%), black)`;
  colors.fillStyle = hueGradient;
  colors.fillRect(0, 0, spectrum.width, spectrum.height);
  colors.fillStyle = grayGradient;
  colors.fillRect(0, 0, spectrum.width, spectrum.height);
  colors.beginPath();
  colors.arc(clamp(hue / 360 * spectrum.width, 6, spectrum.width - 6),
    clamp((1 - saturation) * spectrum.height, 6, spectrum.height - 6), 6, 0, 2 * Math.PI);
  colors.strokeStyle = '#000a';
  colors.lineWidth = 4;
  colors.stroke();
  colors.strokeStyle = '#fff';
  colors.lineWidth = 2;
  colors.stroke();
}

function chooseColor(hex) {
  if (!/^#[\da-f]{6}$/i.test(hex)) return updateColor();
  brushColor = hex.toLowerCase();
  hsl = hslFor(brushColor);
  updateColor();
}

function chooseSpectrum(event) {
  const rect = spectrum.getBoundingClientRect();
  hsl.hue = clamp((event.clientX - rect.left) / rect.width, 0, 1) * 360;
  hsl.saturation = 1 - clamp((event.clientY - rect.top) / rect.height, 0, 1);
  if (hsl.light < .05 || hsl.light > .95) hsl.light = .5;
  brushColor = hslToHex(hsl);
  updateColor();
}

spectrum.addEventListener('pointerdown', event => {
  spectrum.setPointerCapture(event.pointerId);
  chooseSpectrum(event);
});
spectrum.addEventListener('pointermove', event => {
  if (spectrum.hasPointerCapture(event.pointerId)) chooseSpectrum(event);
});
$('lightness').addEventListener('input', event => {
  hsl.light = Number(event.target.value) / 100;
  brushColor = hslToHex(hsl);
  updateColor();
});
$('hex').addEventListener('change', event => chooseColor('#' + event.target.value.trim().replace(/^#/, '')));
for (const id of ['red', 'green', 'blue']) $(id).addEventListener('change', () => {
  chooseColor(hexFor(['red', 'green', 'blue'].map(channel => clamp(Number($(channel).value), 0, 255))));
});
for (const color of ['#242038', '#ffffff', '#f45972', '#ffba57', '#59cc9b', '#56a8fe', '#a18aff']) {
  const swatch = document.createElement('button');
  swatch.style.background = color;
  swatch.setAttribute('aria-label', `Set color to ${color}`);
  swatch.title = color;
  swatch.addEventListener('click', () => chooseColor(color));
  $('swatches').append(swatch);
}
const opacityInput = $('opacity');
function updateOpacity() {
  opacity = Number(opacityInput.value) / 100;
  $('opacity-value').textContent = `${opacityInput.value}%`;
  $('opacity-knob').style.setProperty('--sweep', `${opacity * 270}deg`);
}
function turnOpacity(event) {
  const rect = opacityInput.getBoundingClientRect();
  const x = event.clientX - rect.left - rect.width / 2;
  const y = event.clientY - rect.top - rect.height / 2;
  if (Math.hypot(x, y) < 4) return;
  const angle = Math.atan2(x, -y) * 180 / Math.PI;
  opacityInput.value = Math.round(clamp((angle + 135) / 270, 0, 1) * 100);
  updateOpacity();
}
opacityInput.addEventListener('input', updateOpacity);
opacityInput.addEventListener('pointerdown', event => {
  event.preventDefault();
  opacityInput.focus();
  opacityInput.setPointerCapture(event.pointerId);
  turnOpacity(event);
});
opacityInput.addEventListener('pointermove', event => {
  if (opacityInput.hasPointerCapture(event.pointerId)) turnOpacity(event);
});
$('size').addEventListener('input', ({ target }) => {
  sizes[currentTool === 'text' ? 'text' : recentTool] = Number(target.value);
  updateSize();
});

function modifiedKey(event, key) {
  const modifiers = [event.ctrlKey && 'Ctrl', event.altKey && 'Alt', event.shiftKey && 'Shift', event.metaKey && 'Meta'];
  return [...modifiers.filter(Boolean), key].join('+');
}

function keyName(event) {
  const key = event.key.length === 1 && /[A-Z]/iu.test(event.key) ? event.key.toLowerCase() : event.key;
  if (['Control', 'Meta', 'Alt', 'Shift', 'Unidentified'].includes(key)) return '';
  return modifiedKey(event, key === ' ' ? 'Space' : key);
}

function refreshShortcutList() {
  const list = $('shortcut-list');
  list.replaceChildren();
  for (const [action, name] of Object.entries(labels)) {
    const row = document.createElement('div');
    row.className = 'shortcut-row';
    const caption = document.createElement('span');
    caption.textContent = name;
    const binding = document.createElement('button');
    binding.textContent = settings[action].join(' / ');
    binding.setAttribute('aria-label', `Change ${name} shortcut`);
    binding.addEventListener('click', () => {
      if (shortcutCapture) shortcutCapture.binding.textContent = settings[shortcutCapture.action].join(' / ');
      shortcutCapture = { action, binding };
      binding.textContent = action === 'zoomWheel' ? 'Hold a modifier and scroll…' : 'Press a key…';
      binding.focus();
    });
    row.append(caption, binding);
    list.append(row);
  }
  $('save-key').textContent = settings.save.join(' / ');
  for (const [name, button] of tools) button.title = `${labels[name]} (${settings[name].join(' or ')})`;
}

function setKeyboardShortcut(key) {
  if (!key) return;
  const { action, binding } = shortcutCapture;
  if (key === 'Escape') {
    shortcutCapture = null;
    binding.textContent = settings[action].join(' / ');
    return;
  }
  if (action === 'zoomWheel' && !key.endsWith('+Scroll')) {
    binding.textContent = 'Hold a modifier and scroll…';
    return;
  }
  if (Object.entries(settings).some(([name, keys]) => name !== action && keys.includes(key))) {
    binding.textContent = 'Key in use. Try another.';
    return;
  }
  const tail = action === 'delete' ? settings.delete.slice(1).filter(value => value !== key) : [];
  settings = { ...settings, [action]: [key, ...tail] };
  localStorage.setItem(namespace, JSON.stringify(settings));
  shortcutCapture = null;
  refreshShortcutList();
}

document.addEventListener('keydown', event => {
  if (shortcutCapture) {
    event.preventDefault();
    setKeyboardShortcut(keyName(event));
    return;
  }
  if (!project || document.querySelector('dialog[open]')) return;
  const combo = keyName(event);
  const action = Object.keys(settings).find(name => settings[name].includes(combo));
  if (editing && action === 'save') {
    event.preventDefault();
    save().catch(failure);
    return;
  }
  if (isTyping(event.target) || !action) {
    if (event.key === 'Escape') {
      closeMenu();
      clearSelection();
    }
    return;
  }
  if (['copy', 'cut', 'paste'].includes(action)) {
    if (shortcuts[action].includes(combo)) return;
    event.preventDefault();
    customClipboard(action).catch(failure);
    return;
  }
  event.preventDefault();
  if (!event.repeat || action === 'smaller' || action === 'larger') runAction(action);
});
$('shortcuts-dialog').addEventListener('wheel', event => {
  if (shortcutCapture?.action !== 'zoomWheel') return;
  event.preventDefault();
  setKeyboardShortcut(modifiedKey(event, 'Scroll'));
}, { passive: false });

function run(operation) {
  if (busy) return;
  busy = true;
  Promise.resolve().then(operation).catch(failure).finally(() => { busy = false; });
}

function runAction(action) {
  if (workspaceTools.includes(action)) return setTool(action);
  if (action === 'undo' || action === 'redo') return undoRedo(action);
  if (action === 'save') return save().catch(failure);
  if (action === 'export') {
    if (busy) return;
    busy = true;
    return exportCurrent().catch(failure).finally(() => { busy = false; });
  }
  if (action === 'delete') return deleteSelection();
  if (action === 'smaller' || action === 'larger') {
    sizes[recentTool] = clamp(sizes[recentTool] + (action === 'smaller' ? -1 : 1), 1, 100);
    return updateSize();
  }
  if (action === 'home' || action === 'exit') return run(() => exitOrHome(action));
  if (action === 'blank') return $('blank-dialog').showModal();
  if (action === 'import') return $('file-input').click();
  if (action === 'shortcuts') {
    refreshShortcutList();
    return $('shortcuts-dialog').showModal();
  }
  if (action === 'add-page') return addPage();
  if (action === 'remove-page') return removePage();
  if (action === 'prev-page') return goToPage(activeIndex - 1);
  if (action === 'next-page') return goToPage(activeIndex + 1);
  if (action === 'zoom-out') return setZoom(zoom / 1.17);
  if (action === 'zoom-in') return setZoom(zoom * 1.17);
  if (action === 'fit') {
    setZoom(fitScale());
    viewport.scrollLeft = Math.max(0, (viewport.scrollWidth - viewport.clientWidth) / 2);
  }
}

document.addEventListener('click', event => {
  if (!event.target.closest('.file-group')) closeMenu();
  const close = event.target.closest('[data-close]');
  if (close) return $(close.dataset.close).close();
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  closeMenu();
  runAction(button.dataset.action);
});
$('files-button').addEventListener('click', () => {
  $('files-menu').hidden = !$('files-menu').hidden;
  $('files-button').setAttribute('aria-expanded', String(!$('files-menu').hidden));
});
$('reset-shortcuts').addEventListener('click', () => {
  settings = { ...shortcuts };
  localStorage.removeItem(namespace);
  shortcutCapture = null;
  refreshShortcutList();
});
$('shortcuts-dialog').addEventListener('close', () => { shortcutCapture = null; });
$('discard-close').addEventListener('click', () => {
  $('close-dialog').close();
  run(() => leave(pendingClose));
});
$('save-close').addEventListener('click', () => run(async () => {
  await save();
  $('close-dialog').close();
  await leave(pendingClose);
}));
$('page-number').addEventListener('change', event => goToPage(Number(event.target.value || 1) - 1));
$('page-number').addEventListener('keydown', event => {
  if (event.key === 'Enter') event.target.blur();
});
$('blank-form').addEventListener('submit', event => {
  event.preventDefault();
  run(async () => {
    const name = $('blank-name').value.trim() || 'Untitled';
    const pages = Array.from({ length: Number($('blank-pages').value) }, () => newPage());
    await createProject(name, pages);
    $('blank-dialog').close();
  });
});
$('file-input').addEventListener('change', event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  run(async () => {
    notify('Opening PDF…');
    const bytes = await file.arrayBuffer();
    const opened = await openPDF(bytes);
    try {
      const pages = await describePDF(opened);
      await createProject(file.name.replace(/\.pdf$/i, ''), pages.map(page => newPage(page, page)), bytes, opened);
      notify(`Opened ${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`);
    } catch (error) {
      await opened.destroy();
      throw error;
    }
  });
});
window.addEventListener('beforeunload', event => {
  if (project && (project.pages !== savedPages || editing?.area.value !== editing?.existing?.text)) event.preventDefault();
});

updateOpacity();
updateColor();
refreshShortcutList();
document.fonts.load('16px Annotation').catch(() => {});
showLibrary().catch(failure);
