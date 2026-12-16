import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createReadStream, existsSync } from 'node:fs';
import { mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { delimiter, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { exportPDF } from './web/pdf.mjs';

const root = fileURLToPath(new URL('.', import.meta.url));
const data = process.env.ANNOTATOR_DATA || join(process.env.LOCALAPPDATA || homedir(), 'Annotator');
const documents = join(data, 'Documents');
const port = Number(process.env.ANNOTATOR_PORT || 43821);
const host = `127.0.0.1:${port}`;
const origin = `http://${host}`;
const windows = process.env.SystemRoot || 'C:\\Windows';
const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
const bundledRuntimes = (process.env.PATH || '').split(delimiter)
  .map(path => path.match(/^(.*[\\/]OpenAI\.CodexPrimaryRuntime\.[^\\/]+[\\/]dependencies)[\\/]/i)?.[1])
  .filter(Boolean);
const dependencies = [
  process.env.ANNOTATOR_NODE_MODULES,
  join(root, 'node_modules'),
  ...new Set(bundledRuntimes.map(path => join(path, 'node', 'node_modules'))),
].filter(Boolean);
const vendorPath = (path) => dependencies.map(base => join(base, path)).find(existsSync);
const files = new Map([
  ['/', [join(root, 'web', 'index.html'), 'text/html']],
  ['/app.mjs', [join(root, 'web', 'app.mjs'), 'text/javascript']],
  ['/model.mjs', [join(root, 'web', 'model.mjs'), 'text/javascript']],
  ['/pdf.mjs', [join(root, 'web', 'pdf.mjs'), 'text/javascript']],
  ['/font.mjs', [join(root, 'web', 'font.mjs'), 'text/javascript']],
  ['/style.css', [join(root, 'web', 'style.css'), 'text/css']],
  ['/arial.ttf', [join(windows, 'Fonts', 'arial.ttf'), 'font/ttf']],
  ['/vendor/pdf.mjs', [vendorPath('pdfjs-dist/build/pdf.mjs'), 'text/javascript']],
  ['/vendor/pdf.worker.mjs', [vendorPath('pdfjs-dist/build/pdf.worker.mjs'), 'text/javascript']],
]);
const pdfLibEntry = vendorPath('pdf-lib/cjs/index.js');
if (!files.get('/vendor/pdf.mjs')[0] || !pdfLibEntry) {
  console.error('PDF dependencies are missing. Run npm install once, then reopen Launch-Annotator.cmd.');
  process.exit(1);
}
const PDFLib = createRequire(import.meta.url)(pdfLibEntry);

await mkdir(documents, { recursive: true });
const writeQueues = new Map();
function enqueue(key, operation) {
  const previous = writeQueues.get(key) || Promise.resolve();
  const pending = previous.catch(() => {}).then(operation);
  writeQueues.set(key, pending);
  return pending.finally(() => {
    if (writeQueues.get(key) === pending) writeQueues.delete(key);
  });
}

async function atomicWrite(path, bytes) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporary, bytes);
    await rename(temporary, path);
  } finally {
    await unlink(temporary).catch(() => {});
  }
}

async function readBody(req, limit) {
  let size = 0;
  const parts = [];
  for await (const part of req) {
    size += part.length;
    if (size > limit) throw new Error('This file exceeds the storage limit.');
    parts.push(part);
  }
  return Buffer.concat(parts);
}

const json = (res, value, status = 200) => {
  res.writeHead(status, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify(value));
};

async function sendFile(res, path, type) {
  if (!path || !existsSync(path)) return json(res, { error: 'File unavailable.' }, 404);
  res.writeHead(200, { 'Content-Type': type, 'Content-Length': (await stat(path)).size });
  createReadStream(path).on('error', () => res.destroy()).pipe(res);
}

async function pdfForProject(record, folder) {
  const original = record.hasSource ? await readFile(join(folder, 'source.pdf')) : null;
  const font = record.pages.some(page => page.marks.some(mark => mark.kind === 'text'))
    ? await readFile(join(windows, 'Fonts', 'arial.ttf')) : null;
  return exportPDF(record, original, font, PDFLib);
}

function launchWindow() {
  const candidates = [
    join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
    join(programFiles, 'Google', 'Chrome', 'Application', 'chrome.exe'),
    join(process.env.LOCALAPPDATA || homedir(), 'Google', 'Chrome', 'Application', 'chrome.exe'),
  ];
  const browser = candidates.find(existsSync);
  if (!browser) {
    console.log(`Open ${origin} in Edge or Chrome.`);
    return;
  }
  const child = spawn(browser, [`--app=${origin}`, `--user-data-dir=${join(data, 'Browser')}`, '--no-first-run'],
    { detached: true, stdio: 'ignore', windowsHide: true });
  child.on('error', () => console.log(`Open ${origin} in Edge or Chrome.`));
  child.unref();
}

export async function handleRequest(req, res, onExit = () => {}) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (req.headers.host !== host || (req.headers.origin && req.headers.origin !== origin)) {
    return json(res, { error: 'Invalid origin.' }, 403);
  }
  try {
    const path = new URL(req.url, origin).pathname;
    const method = req.method;
    if (method === 'GET' && files.has(path)) return await sendFile(res, ...files.get(path));
    const asset = path.match(/^\/vendor\/(cmaps|standard_fonts|wasm)\/([\w.-]+\.(?:bcmap|pfb|ttf|wasm|mjs|js))$/);
    if (method === 'GET' && asset) {
      const type = asset[2].endsWith('.wasm') ? 'application/wasm'
        : /\.m?js$/.test(asset[2]) ? 'text/javascript' : 'application/octet-stream';
      return await sendFile(res, vendorPath(`pdfjs-dist/${asset[1]}/${asset[2]}`), type);
    }
    if (method !== 'GET' && req.headers['x-annotator'] !== '1') {
      return json(res, { error: 'Invalid request.' }, 403);
    }
    if (path === '/api/status') return json(res, { app: 'Annotator' });
    if (path === '/api/export' && method === 'POST') {
      const record = JSON.parse(await readBody(req, 100 * 1024 * 1024));
      if (!/^[a-f\d-]{36}$/.test(record.id) || !Array.isArray(record.pages) || !record.pages.length) {
        throw new Error('Invalid project.');
      }
      const result = await pdfForProject(record, join(documents, record.id));
      res.writeHead(200, { 'Content-Type': 'application/pdf', 'Content-Length': result.length });
      res.end(result);
      return;
    }
    if (path === '/api/library' && method === 'GET') {
      const entries = await readdir(documents, { withFileTypes: true });
      const rows = await Promise.all(entries.filter(item => item.isDirectory()).map(async ({ name }) => {
        try {
          const { id, name: title, pages, updated, thumbnail } = JSON.parse(await readFile(join(documents, name, 'project.json'), 'utf8'));
          return { id, name: title, pages: pages.length, updated, thumbnail };
        } catch {
          return null;
        }
      }));
      return json(res, rows.filter(Boolean).sort((a, b) => b.updated - a.updated));
    }
    const project = path.match(/^\/api\/project\/([a-f\d-]{36})(\/source)?$/);
    if (project) {
      const [, id, source] = project;
      const folder = join(documents, id);
      const item = join(folder, source ? 'source.pdf' : 'project.json');
      if (method === 'GET') return await sendFile(res, item, source ? 'application/pdf' : 'application/json');
      if (method === 'PUT') {
        const bytes = await readBody(req, (source ? 250 : 100) * 1024 * 1024);
        let record;
        if (source) {
          if (!bytes.subarray(0, 1024).includes('%PDF-')) throw new Error('The imported file has no PDF header.');
        } else {
          record = JSON.parse(bytes);
          if (record.id !== id || !Array.isArray(record.pages) || !record.pages.length) throw new Error('Invalid project.');
        }
        await enqueue(id, async () => {
          await mkdir(folder, { recursive: true });
          if (record) {
            const currentPDF = await pdfForProject(record, folder);
            await atomicWrite(join(folder, 'current.pdf'), currentPDF);
          }
          await atomicWrite(item, bytes);
        });
        return json(res, { saved: true });
      }
    }
    if (path === '/api/exit' && method === 'POST') {
      json(res, { closed: true });
      res.once('finish', onExit);
      return;
    }
    json(res, { error: 'File unavailable.' }, 404);
  } catch (error) {
    if (!res.headersSent) json(res, { error: error.message }, 400);
    else res.destroy();
  }
}

function start() {
  const server = createServer((req, res) => handleRequest(req, res, () => server.close()));
  server.on('error', async (error) => {
    if (error.code === 'EADDRINUSE' && !process.env.ANNOTATOR_NO_BROWSER) {
      const status = await fetch(`${origin}/api/status`, { signal: AbortSignal.timeout(2000) })
        .then(result => result.json()).catch(() => null);
      if (status?.app === 'Annotator') return launchWindow();
    }
    console.error(`Annotator could not start. ${error.message}`);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`Annotator is ready at ${origin}`);
    if (!process.env.ANNOTATOR_NO_BROWSER) launchWindow();
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) start();
