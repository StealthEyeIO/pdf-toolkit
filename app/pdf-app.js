'use strict';
/* StealthEye PDF Toolkit — six lossless structural jobs, entirely in-browser.
   Writing: @cantoo/pdf-lib (copyPages). Reading/rendering: PDF.js (thumbnails
   only — it never saves). ZIP: fflate. No uploads, no analytics. */
const VENDOR = 'vendor/';
const CEIL = { singlePdf: 50 * 1024 * 1024, total: 100 * 1024 * 1024, pages: 200, mergeFiles: 20, images: 50, imageEach: 20 * 1024 * 1024, imgSide: 3000 };
const state = { job: 'merge', files: [], splitFile: null, orgFile: null, images: [], busy: false, cancel: false };
let PDFLib = null, fflateLib = null, pdfjs = null;

function loadScript(src) { return new Promise((res, rej) => { const s = document.createElement('script'); s.src = src; s.onload = res; s.onerror = () => rej(new Error('failed to load ' + src)); document.head.appendChild(s); }); }
async function loadLibs() {
  if (!PDFLib) { await loadScript(VENDOR + 'pdf-lib.min.js'); PDFLib = window.PDFLib; }
  if (!fflateLib) { await loadScript(VENDOR + 'fflate.min.js'); fflateLib = window.fflate; }
  if (!pdfjs) {
    pdfjs = await import(VENDOR + 'pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = VENDOR + 'pdfjs/pdf.worker.min.mjs';
  }
}
const $ = (id) => document.getElementById(id);
const fmtMB = (n) => (n / 1048576).toFixed(1) + ' MB';
function setStatus(msg, isErr) { const el = $('status'); el.textContent = msg || ''; el.className = 'status' + (isErr ? ' err' : ''); }
function setProgress(done, total, label) {
  const w = $('progress-wrap');
  if (total == null) { w.hidden = true; return; }
  w.hidden = false;
  $('progress-bar').style.width = Math.round(100 * done / total) + '%';
  $('progress-label').textContent = (label || '') + ' ' + done + ' / ' + total;
}
async function tick() { await new Promise(r => setTimeout(r, 0)); }

/* ---------- intake ---------- */
function sniffPdf(buf) { const h = new Uint8Array(buf.slice(0, 5)); return h[0] === 0x25 && h[1] === 0x50 && h[2] === 0x44 && h[3] === 0x46 && h[4] === 0x2d; }
async function loadPdfEntry(file) {
  const bytes = await file.arrayBuffer();
  if (!sniffPdf(bytes)) return { name: file.name, error: 'That file is not a PDF — its first bytes are not the PDF signature. Nothing was processed.' };
  if (file.size > CEIL.singlePdf) return { name: file.name, error: 'That file is ' + fmtMB(file.size) + ' — the single-file ceiling is 50 MB so phones survive. Split the job into smaller pieces and run it in parts.' };
  let doc;
  try { doc = await PDFLib.PDFDocument.load(bytes, { ignoreEncryption: false }); }
  catch (e) {
    const m = String(e && e.message || e);
    if (/encrypt/i.test(m)) return { name: file.name, encrypted: true, error: 'This PDF is password-protected. Remove the password in the app that created it / with a tool you trust, then try the unprotected copy. This tool never asks for passwords.' };
    return { name: file.name, error: 'That file appears damaged — it could not be read as a PDF. Nothing was processed.' };
  }
  const pages = doc.getPageCount();
  if (pages > CEIL.pages) return { name: file.name, error: 'That document has ' + pages + ' pages — the ceiling is 200 pages per document. Split the job into smaller pieces and run it in parts.' };
  // Integrity cross-check: the writing library is lenient and can silently
  // recover a damaged file with pages missing. PDF.js reads strictly; if the
  // two readers disagree, the file is refused as damaged — never processed.
  const entry = { name: file.name, size: file.size, bytes, doc, pages };
  try {
    const jd = await pdfjsDoc(entry);
    if (jd.numPages !== pages) return { name: file.name, error: 'That file appears damaged — two independent readers disagree about its page count (' + pages + ' vs ' + jd.numPages + '), so it may be silently incomplete. Nothing was processed.' };
  } catch (e) {
    return { name: file.name, error: 'That file appears damaged — it could not be read as a PDF. Nothing was processed.' };
  }
  return entry;
}
function totalBytes() { return state.files.reduce((a, f) => a + (f.size || 0), 0); }

async function addPdfFiles(fileList, target) {
  await loadLibs();
  const incoming = [...fileList].filter(f => /\.pdf$/i.test(f.name) || f.type === 'application/pdf');
  if (!incoming.length) { setStatus('No PDF files in that selection.', true); return; }
  if (target === 'merge' && state.files.length + incoming.length > CEIL.mergeFiles) { setStatus('Merge takes at most 20 files. That selection would make ' + (state.files.length + incoming.length) + '.', true); return; }
  setStatus('Reading ' + incoming.length + ' file(s)…');
  const entries = [];
  for (const f of incoming) { entries.push(await loadPdfEntry(f)); await tick(); }
  const good = entries.filter(e => !e.error);
  const bad = entries.filter(e => e.error);
  if (target === 'merge') {
    state.files.push(...good);
    if (totalBytes() > CEIL.total) { state.files.splice(state.files.length - good.length); setStatus('The total would pass 100 MB — the per-job ceiling. Remove a file and run the job in parts.', true); renderMergeList(); return; }
    renderMergeList();
  } else if (target === 'split' || target === 'organize') {
    const e = entries[0];
    if (e && !e.error) { if (target === 'split') { state.splitFile = e; renderSplit(); } else { state.orgFile = e; renderOrganizer(); } }
  }
  if (bad.length) setStatus(bad.map(b => b.name + ': ' + b.error).join(' '), true);
  else if (good.length) setStatus(good.length + ' file(s) ready.');
}

/* ---------- downloads & metadata ---------- */
function download(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
}
async function finishDoc(out, sources) {
  const clear = $('clear-meta') && $('clear-meta').checked;
  if (clear) { out.setTitle(''); out.setAuthor(''); out.setSubject(''); out.setKeywords([]); out.setCreator(''); }
  else if (sources && sources[0]) {
    try { const t = sources[0].doc.getTitle(); if (t) out.setTitle(t); const a = sources[0].doc.getAuthor(); if (a) out.setAuthor(a); } catch (e) { /* metadata is best-effort */ }
  }
  out.setProducer('StealthEye PDF Toolkit');
  const saved = await out.save({ useObjectStreams: false });
  return new Blob([patchProducer(saved)], { type: 'application/pdf' });
}
/* The writing library stamps its own name into Producer at save time,
   overriding setProducer. The plan requires the tool's name there, so the
   saved bytes are patched in place: the UTF-16BE hex string is replaced at
   exactly the same byte length (space-padded), keeping every xref offset
   valid. Verified by re-reading the output in the battery. */
function patchProducer(bytes) {
  const needle = [0x2F, 0x50, 0x72, 0x6F, 0x64, 0x75, 0x63, 0x65, 0x72]; // /Producer
  let at = -1;
  for (let i = 0; i + needle.length < bytes.length; i++) {
    if (needle.every((b, k) => bytes[i + k] === b)) { at = i; break; }
  }
  if (at < 0) return bytes;
  let j = at + needle.length;
  while (j < bytes.length && (bytes[j] === 0x20 || bytes[j] === 0x0A || bytes[j] === 0x0D)) j++;
  if (bytes[j] !== 0x3C) return bytes; // '<'
  let end = j + 1;
  while (end < bytes.length && bytes[end] !== 0x3E) end++;
  const hexLen = end - (j + 1);
  if (hexLen < 8 || hexLen % 2) return bytes;
  const target = 'StealthEye PDF Toolkit';
  let hex = 'FEFF';
  for (const ch of target) hex += ch.charCodeAt(0).toString(16).padStart(4, '0');
  while (hex.length < hexLen) hex += '0020';
  if (hex.length > hexLen) return bytes;
  const out = bytes.slice();
  for (let k = 0; k < hexLen; k++) out[j + 1 + k] = hex.charCodeAt(k);
  return out;
}

/* ---------- merge ---------- */
function renderMergeList() {
  const ul = $('merge-list'); ul.innerHTML = '';
  state.files.forEach((f, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="fname"></span><span class="fmeta"></span>';
    li.querySelector('.fname').textContent = f.name;
    li.querySelector('.fmeta').textContent = f.pages + ' pages · ' + fmtMB(f.size);
    const up = document.createElement('button'); up.textContent = '↑'; up.title = 'Move up'; up.disabled = i === 0;
    up.onclick = () => { [state.files[i - 1], state.files[i]] = [state.files[i], state.files[i - 1]]; renderMergeList(); };
    const dn = document.createElement('button'); dn.textContent = '↓'; dn.title = 'Move down'; dn.disabled = i === state.files.length - 1;
    dn.onclick = () => { [state.files[i + 1], state.files[i]] = [state.files[i], state.files[i + 1]]; renderMergeList(); };
    const rm = document.createElement('button'); rm.textContent = '✕'; rm.title = 'Remove';
    rm.onclick = () => { state.files.splice(i, 1); renderMergeList(); };
    li.append(up, dn, rm); ul.appendChild(li);
  });
  $('merge-go').disabled = state.files.length < 2 || state.busy;
  $('merge-note').textContent = state.files.length ? state.files.reduce((a, f) => a + f.pages, 0) + ' pages total · ' + fmtMB(totalBytes()) : '';
}
async function runMerge() {
  if (state.files.length < 2) return;
  const totalPages = state.files.reduce((a, f) => a + f.pages, 0);
  if (totalPages > CEIL.pages) { setStatus('The merged result would be ' + totalPages + ' pages — the ceiling is 200 pages per result. Run it in parts.', true); return; }
  state.busy = true; state.cancel = false; renderMergeList(); setStatus('Merging…');
  try {
    const out = await PDFLib.PDFDocument.create();
    let done = 0;
    for (const f of state.files) {
      const pages = await out.copyPages(f.doc, f.doc.getPageIndices());
      pages.forEach(p => out.addPage(p));
      done += f.pages; setProgress(done, totalPages, 'Copying pages'); await tick();
      if (state.cancel) throw new Error('cancelled');
    }
    download(await finishDoc(out, state.files), 'merged.pdf');
    setStatus('Done — merged.pdf (' + totalPages + ' pages). Pages were copied exactly: text stays text, vectors stay vectors.');
  } catch (e) { setStatus(e.message === 'cancelled' ? 'Cancelled.' : 'The merge failed: ' + e.message, true); }
  setProgress(0, null); state.busy = false; renderMergeList();
}

/* ---------- thumbnails (PDF.js, lazy) ---------- */
async function pdfjsDoc(entry) {
  if (entry._jsdoc) return entry._jsdoc;
  const task = pdfjs.getDocument({ data: entry.bytes.slice(0), isEvalSupported: false, cMapUrl: VENDOR + 'pdfjs/cmaps/', cMapPacked: true, standardFontDataUrl: VENDOR + 'pdfjs/standard_fonts/' });
  entry._jsdoc = await task.promise;
  return entry._jsdoc;
}
async function renderThumb(entry, pageNum, canvas) {
  const doc = await pdfjsDoc(entry);
  const page = await doc.getPage(pageNum);
  const base = page.getViewport({ scale: 1 });
  const scale = 150 / base.width;
  const vp = page.getViewport({ scale });
  canvas.width = Math.floor(vp.width); canvas.height = Math.floor(vp.height);
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
}
function lazyThumb(entry, pageNum, canvas) {
  const io = new IntersectionObserver(async (obs) => {
    for (const en of obs) {
      if (en.isIntersecting) { io.unobserve(canvas); try { await renderThumb(entry, pageNum, canvas); } catch (e) { canvas.title = 'Preview unavailable'; } }
    }
  }, { rootMargin: '300px' });
  io.observe(canvas);
}

/* ---------- organize (reorder / delete / rotate) ---------- */
let orgOrder = []; // [{page: 1-based, rot: added degrees}]
function renderOrganizer() {
  const f = state.orgFile; const grid = $('org-grid'); grid.innerHTML = '';
  $('org-head').textContent = f ? f.name + ' — ' + f.pages + ' pages. Drag to reorder, click to select, rotate or delete, then save.' : '';
  if (!f) return;
  orgOrder = Array.from({ length: f.pages }, (_, i) => ({ page: i + 1, rot: 0 }));
  drawOrgGrid();
}
function drawOrgGrid() {
  const f = state.orgFile; const grid = $('org-grid'); grid.innerHTML = '';
  orgOrder.forEach((item, idx) => {
    const cell = document.createElement('div');
    cell.className = 'thumb'; cell.draggable = true; cell.dataset.idx = idx;
    const cv = document.createElement('canvas');
    cv.style.transform = 'rotate(' + item.rot + 'deg)';
    const label = document.createElement('span'); label.className = 'tlabel';
    label.textContent = 'p.' + item.page + (item.rot ? ' · +' + item.rot + '°' : '');
    cell.append(cv, label);
    cell.onclick = () => cell.classList.toggle('sel');
    cell.ondragstart = (e) => { e.dataTransfer.setData('text/plain', String(idx)); };
    cell.ondragover = (e) => e.preventDefault();
    cell.ondrop = (e) => { e.preventDefault(); const from = Number(e.dataTransfer.getData('text/plain')); const [moved] = orgOrder.splice(from, 1); orgOrder.splice(idx, 0, moved); drawOrgGrid(); };
    grid.appendChild(cell);
    lazyThumb(f, item.page, cv);
  });
  $('org-save').disabled = !orgOrder.length || state.busy;
  $('org-count').textContent = orgOrder.length + ' of ' + f.pages + ' pages in the result';
}
function orgSelected() { return [...document.querySelectorAll('#org-grid .thumb.sel')].map(el => Number(el.dataset.idx)); }
function orgRotate(deg, all) {
  const idxs = all ? orgOrder.map((_, i) => i) : orgSelected();
  if (!idxs.length) { setStatus('Select at least one page first (click its thumbnail).', true); return; }
  idxs.forEach(i => { orgOrder[i].rot = (orgOrder[i].rot + deg) % 360; });
  drawOrgGrid();
}
function orgDelete() {
  const idxs = orgSelected().sort((a, b) => b - a);
  if (!idxs.length) { setStatus('Select at least one page first (click its thumbnail).', true); return; }
  idxs.forEach(i => orgOrder.splice(i, 1));
  drawOrgGrid();
}
async function orgSave() {
  const f = state.orgFile; if (!f || !orgOrder.length) return;
  state.busy = true; drawOrgGrid(); setStatus('Building the new document…');
  try {
    const out = await PDFLib.PDFDocument.create();
    const copied = await out.copyPages(f.doc, orgOrder.map(o => o.page - 1));
    copied.forEach((p, i) => {
      const added = orgOrder[i].rot;
      if (added) p.setRotation(PDFLib.degrees(((p.getRotation().angle + added) % 360 + 360) % 360));
      out.addPage(p);
    });
    download(await finishDoc(out, [f]), 'organized.pdf');
    setStatus('Done — organized.pdf (' + orgOrder.length + ' pages, in your order, rotations applied on top of each page\'s existing rotation).');
  } catch (e) { setStatus('Save failed: ' + e.message, true); }
  state.busy = false; drawOrgGrid();
}

/* ---------- split ---------- */
function renderSplit() {
  const f = state.splitFile;
  $('split-head').textContent = f ? f.name + ' — ' + f.pages + ' pages.' : '';
  const grid = $('split-grid'); grid.innerHTML = '';
  if (!f) return;
  for (let i = 1; i <= f.pages; i++) {
    const cell = document.createElement('div'); cell.className = 'thumb'; cell.dataset.page = i;
    const cv = document.createElement('canvas');
    const label = document.createElement('span'); label.className = 'tlabel'; label.textContent = 'p.' + i;
    cell.append(cv, label);
    cell.onclick = () => cell.classList.toggle('sel');
    grid.appendChild(cell);
    lazyThumb(f, i, cv);
  }
}
function parseRanges(text, max) {
  const out = [];
  for (const part of text.split(',')) {
    const m = part.trim().match(/^(\d+)?\s*(?:-\s*(\d+)?)?$/);
    if (!m || (!m[1] && !m[2])) throw new Error('Could not read the range "' + part.trim() + '". Use forms like 1-3, 5, 8-');
    let a = m[1] ? Number(m[1]) : 1, b = m[2] ? Number(m[2]) : (part.includes('-') ? max : a);
    if (a < 1 || b > max || a > b) throw new Error('Range "' + part.trim() + '" is outside 1–' + max + '.');
    for (let i = a; i <= b; i++) out.push(i);
  }
  return [...new Set(out)];
}
async function runSplit() {
  const f = state.splitFile; if (!f) { setStatus('Add a PDF first.', true); return; }
  const mode = document.querySelector('input[name="split-mode"]:checked').value;
  let groups = [];
  try {
    if (mode === 'ranges') {
      const pages = parseRanges($('split-ranges').value, f.pages);
      if (!pages.length) throw new Error('Enter at least one page or range.');
      groups = [pages];
    } else if (mode === 'extract') {
      const sel = [...document.querySelectorAll('#split-grid .thumb.sel')].map(el => Number(el.dataset.page)).sort((a, b) => a - b);
      if (!sel.length) throw new Error('Click the pages to extract first.');
      groups = [sel];
    } else {
      const n = Math.max(1, Number($('split-n').value) || 0);
      if (!n) throw new Error('Enter how many pages per part.');
      for (let i = 0; i < f.pages; i += n) groups.push(Array.from({ length: Math.min(n, f.pages - i) }, (_, k) => i + k + 1));
    }
  } catch (e) { setStatus(e.message, true); return; }
  state.busy = true; state.cancel = false; setStatus('Splitting…');
  try {
    const blobs = [];
    for (let g = 0; g < groups.length; g++) {
      const out = await PDFLib.PDFDocument.create();
      const copied = await out.copyPages(f.doc, groups[g].map(p => p - 1));
      copied.forEach(p => out.addPage(p));
      blobs.push({ blob: await finishDoc(out, [f]), name: groups.length === 1 ? 'extract.pdf' : 'part-' + (g + 1) + '.pdf' });
      setProgress(g + 1, groups.length, 'Building parts'); await tick();
      if (state.cancel) throw new Error('cancelled');
    }
    if (blobs.length === 1) download(blobs[0].blob, blobs[0].name);
    else {
      const total = blobs.reduce((a, b) => a + b.blob.size, 0);
      if (total <= CEIL.total) {
        const files = {};
        for (const b of blobs) files[b.name] = new Uint8Array(await b.blob.arrayBuffer());
        const zip = fflateLib.zipSync(files, { level: 0 });
        download(new Blob([zip], { type: 'application/zip' }), 'split.zip');
      } else { blobs.forEach(b => download(b.blob, b.name)); }
    }
    setStatus('Done — ' + blobs.length + ' file(s) built from ' + f.name + '.');
  } catch (e) { setStatus(e.message === 'cancelled' ? 'Cancelled.' : 'Split failed: ' + e.message, true); }
  setProgress(0, null); state.busy = false;
}

/* ---------- images to PDF ---------- */
async function addImages(fileList) {
  await loadLibs();
  const incoming = [...fileList].filter(f => f.type.startsWith('image/') || /\.(jpe?g|png|webp|gif|bmp|avif)$/i.test(f.name));
  if (!incoming.length) { setStatus('No image files in that selection.', true); return; }
  if (state.images.length + incoming.length > CEIL.images) { setStatus('Images-to-PDF takes at most 50 images.', true); return; }
  for (const f of incoming) {
    if (f.size > CEIL.imageEach) { setStatus(f.name + ' is ' + fmtMB(f.size) + ' — the per-image ceiling is 20 MB.', true); continue; }
    state.images.push({ name: f.name, file: f, note: '' });
  }
  renderImageList(); setStatus(state.images.length + ' image(s) ready.');
}
function renderImageList() {
  const ul = $('img-list'); ul.innerHTML = '';
  state.images.forEach((im, i) => {
    const li = document.createElement('li');
    li.innerHTML = '<span class="fname"></span><span class="fmeta"></span>';
    li.querySelector('.fname').textContent = im.name;
    li.querySelector('.fmeta').textContent = fmtMB(im.file.size) + (im.note ? ' · ' + im.note : '');
    const up = document.createElement('button'); up.textContent = '↑'; up.disabled = i === 0;
    up.onclick = () => { [state.images[i - 1], state.images[i]] = [state.images[i], state.images[i - 1]]; renderImageList(); };
    const dn = document.createElement('button'); dn.textContent = '↓'; dn.disabled = i === state.images.length - 1;
    dn.onclick = () => { [state.images[i + 1], state.images[i]] = [state.images[i], state.images[i + 1]]; renderImageList(); };
    const rm = document.createElement('button'); rm.textContent = '✕';
    rm.onclick = () => { state.images.splice(i, 1); renderImageList(); };
    li.append(up, dn, rm); ul.appendChild(li);
  });
  $('img-go').disabled = !state.images.length || state.busy;
}
async function imageBytesFor(im) {
  const buf = new Uint8Array(await im.file.arrayBuffer());
  const isJpg = buf[0] === 0xFF && buf[1] === 0xD8;
  const isPng = buf[0] === 0x89 && buf[1] === 0x50;
  if (isJpg || isPng) {
    // oversize photos are re-encoded smaller, disclosed on the row
    const bmp = await createImageBitmap(im.file);
    if (bmp.width > CEIL.imgSide || bmp.height > CEIL.imgSide) {
      im.note = 're-encoded at max ' + CEIL.imgSide + ' px (was ' + bmp.width + '×' + bmp.height + ')';
      return { kind: 'jpg', bytes: await canvasJpeg(bmp), w: bmp.width, h: bmp.height };
    }
    return { kind: isJpg ? 'jpg' : 'png', bytes: buf, w: bmp.width, h: bmp.height };
  }
  const bmp = await createImageBitmap(im.file);
  im.note = 're-encoded to JPEG (this format cannot be embedded directly)';
  return { kind: 'jpg', bytes: await canvasJpeg(bmp), w: bmp.width, h: bmp.height };
}
async function canvasJpeg(bmp) {
  const scale = Math.min(1, CEIL.imgSide / Math.max(bmp.width, bmp.height));
  const cv = document.createElement('canvas');
  cv.width = Math.round(bmp.width * scale); cv.height = Math.round(bmp.height * scale);
  cv.getContext('2d').drawImage(bmp, 0, 0, cv.width, cv.height);
  return new Uint8Array(await (await new Promise(r => cv.toBlob(r, 'image/jpeg', 0.92))).arrayBuffer());
}
async function runImages() {
  if (!state.images.length) return;
  state.busy = true; state.cancel = false; renderImageList(); setStatus('Building the PDF…');
  try {
    const out = await PDFLib.PDFDocument.create();
    const sizeSel = $('img-size').value, marginSel = Number($('img-margin').value);
    for (let i = 0; i < state.images.length; i++) {
      const im = state.images[i];
      const got = await imageBytesFor(im);
      const emb = got.kind === 'jpg' ? await out.embedJpg(got.bytes) : await out.embedPng(got.bytes);
      let pw, ph;
      if (sizeSel === 'a4') { pw = 595.28; ph = 841.89; }
      else if (sizeSel === 'letter') { pw = 612; ph = 792; }
      else { pw = got.w * 72 / 96 + marginSel * 2; ph = got.h * 72 / 96 + marginSel * 2; }
      const page = out.addPage([pw, ph]);
      const availW = pw - marginSel * 2, availH = ph - marginSel * 2;
      const s = Math.min(availW / emb.width, availH / emb.height);
      const w = emb.width * s, h = emb.height * s;
      page.drawImage(emb, { x: (pw - w) / 2, y: (ph - h) / 2, width: w, height: h });
      setProgress(i + 1, state.images.length, 'Embedding images'); await tick();
      if (state.cancel) throw new Error('cancelled');
    }
    download(await finishDoc(out, null), 'images.pdf');
    renderImageList();
    setStatus('Done — images.pdf (' + state.images.length + ' pages). JPG and PNG photos are embedded exactly; anything else was re-encoded, as marked on its row.');
  } catch (e) { setStatus(e.message === 'cancelled' ? 'Cancelled.' : 'Build failed: ' + e.message, true); }
  setProgress(0, null); state.busy = false; renderImageList();
}

/* ---------- wiring ---------- */
function showJob(job) {
  state.job = job;
  document.querySelectorAll('.job-tab').forEach(b => b.classList.toggle('active', b.dataset.job === job));
  document.querySelectorAll('.job-panel').forEach(p => { p.hidden = p.dataset.panel !== job; });
}
function wireDrop(id, handler) {
  const z = $(id); if (!z) return;
  const input = z.querySelector('input[type="file"]');
  z.addEventListener('dragover', e => { e.preventDefault(); z.classList.add('over'); });
  z.addEventListener('dragleave', () => z.classList.remove('over'));
  z.addEventListener('drop', e => { e.preventDefault(); z.classList.remove('over'); handler([...e.dataTransfer.files]); });
  input.addEventListener('change', () => { const files = [...input.files]; input.value = ''; handler(files); });
}
document.addEventListener('DOMContentLoaded', async () => {
  document.querySelectorAll('.job-tab').forEach(b => b.onclick = () => showJob(b.dataset.job));
  wireDrop('drop-merge', fl => addPdfFiles(fl, 'merge'));
  wireDrop('drop-split', fl => addPdfFiles(fl, 'split'));
  wireDrop('drop-org', fl => addPdfFiles(fl, 'organize'));
  wireDrop('drop-img', fl => addImages(fl));
  $('merge-go').onclick = runMerge;
  $('split-go').onclick = runSplit;
  $('org-save').onclick = orgSave;
  $('org-rot-l').onclick = () => orgRotate(90, false);
  $('org-rot-r').onclick = () => orgRotate(270, false);
  $('org-rot-all').onclick = () => orgRotate(90, true);
  $('org-del').onclick = orgDelete;
  $('img-go').onclick = runImages;
  $('cancel-btn').onclick = () => { state.cancel = true; };
  $('clear-btn').onclick = () => {
    state.files = []; state.splitFile = null; state.orgFile = null; state.images = [];
    renderMergeList(); renderSplit(); renderOrganizer(); renderImageList();
    setStatus('Cleared — every file reference dropped. Nothing was ever uploaded, so there is nothing stored to delete.');
  };
  if ('serviceWorker' in navigator) { try { await navigator.serviceWorker.register('sw.js'); } catch (e) { /* offline is a bonus, never a blocker */ } }
  const cfg = window.SE_PDF_CONFIG || { job: 'merge' };
  showJob(cfg.job || 'merge');
  try { await loadLibs(); } catch (e) { setStatus('The tool libraries failed to load: ' + e.message, true); }
  window.SE_PDF_STATE = state;
  renderMergeList(); renderImageList();
});
