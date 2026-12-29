'use strict';
// Turns a drawing written as text into exact pixels and a real PNG. Nothing in a drawing is ever run as code:
// every line is one of the known words below followed by whole numbers, or it is an error.
const zlib = require('zlib');

const MAX = { drawings: 4, text: 200000, side: 512, sheetSide: 4096, sheet: 2 * 1024 * 1024, frames: 64, colours: 62, parts: 60, blocks: 200, ops: 6000, work: 60e6 };
const KEY = /^[A-Za-z0-9]$/;

// ---------- drawing on one small canvas ----------

const canvas = (w, h) => ({ w, h, px: new Uint32Array(w * h) }); // 0xRRGGBBAA, 0 is transparent
function line(put, x0, y0, x1, y1) {
  const dx = Math.abs(x1 - x0), dy = -Math.abs(y1 - y0), sx = x0 < x1 ? 1 : -1, sy = y0 < y1 ? 1 : -1;
  for (let e = dx + dy; ;) {
    put(x0, y0);
    if (x0 === x1 && y0 === y1) return;
    const e2 = 2 * e;
    if (e2 >= dy) { e += dy; x0 += sx; }
    if (e2 <= dx) { e += dx; y0 += sy; }
  }
}
// Runs one step. `spend` counts pixels looked at, so a small text cannot ask for endless work.
function step(c, op, spend) {
  const { w, h, px } = c, { name, colour, n } = op;
  const put = (x, y) => { if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = colour; };
  const area = (x, y, aw, ah, f) => { const x1 = Math.min(w, x + aw), y1 = Math.min(h, y + ah); x = Math.max(0, x); y = Math.max(0, y); spend(Math.max(0, x1 - x) * Math.max(0, y1 - y)); for (let j = y; j < y1; j++) for (let i = x; i < x1; i++) if (!f || f(i, j)) put(i, j); };
  const pairs = f => { for (let i = 0; i < n.length; i += 2) f(n[i], n[i + 1], n[i + 2] ?? n[0], n[i + 3] ?? n[1], i + 2 >= n.length); };
  spend(1);
  if (name === 'pixel') return pairs(put);
  if (name === 'line') return pairs((x, y, x2, y2, end) => { if (!end) { spend(Math.max(Math.abs(x2 - x), Math.abs(y2 - y))); line(put, x, y, x2, y2); } });
  if (name === 'rect') return area(...n);
  if (name === 'box') { const [x, y, bw, bh] = n; return area(x, y, bw, bh, (i, j) => i === x || j === y || i === x + bw - 1 || j === y + bh - 1); }
  if (name === 'ellipse' || name === 'ring') {
    const [x, y, ew, eh] = n, inside = (i, j) => ((2 * (i - x) + 1 - ew) / ew) ** 2 + ((2 * (j - y) + 1 - eh) / eh) ** 2 <= 1;
    return area(x, y, ew, eh, name === 'ellipse' ? inside : (i, j) => inside(i, j) && !(inside(i - 1, j) && inside(i + 1, j) && inside(i, j - 1) && inside(i, j + 1)));
  }
  if (name === 'polygon') {
    const xs = n.filter((_, i) => !(i % 2)), ys = n.filter((_, i) => i % 2), x = Math.min(...xs), y = Math.min(...ys);
    spend((Math.min(w, Math.max(...xs) + 1) - Math.max(0, x)) * (Math.min(h, Math.max(...ys) + 1) - Math.max(0, y)) * xs.length);
    area(x, y, Math.max(...xs) - x + 1, Math.max(...ys) - y + 1, (i, j) => { let odd = false; for (let a = 0, b = xs.length - 1; a < xs.length; b = a++) if (ys[a] > j !== ys[b] > j && i < ((xs[b] - xs[a]) * (j - ys[a])) / (ys[b] - ys[a]) + xs[a]) odd = !odd; return odd; });
    return pairs((ax, ay, bx, by) => { spend(Math.max(Math.abs(bx - ax), Math.abs(by - ay))); line(put, ax, ay, bx, by); }); // the edges belong to the shape
  }
  if (name === 'fill') {
    const [x, y] = n, from = x >= 0 && y >= 0 && x < w && y < h ? px[y * w + x] : colour;
    if (from === colour) return;
    const todo = [y * w + x];
    px[todo[0]] = colour;
    while (todo.length) {
      const p = todo.pop(), i = p % w;
      spend(1);
      for (const q of [i > 0 ? p - 1 : -1, i < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < px.length && px[q] === from) { px[q] = colour; todo.push(q); }
    }
    return;
  }
  if (name === 'outline') {
    const was = px.slice(), solid = (i, j) => i >= 0 && j >= 0 && i < w && j < h && was[j * w + i] !== 0;
    return area(0, 0, w, h, (i, j) => !solid(i, j) && (solid(i - 1, j) || solid(i + 1, j) || solid(i, j - 1) || solid(i, j + 1)));
  }
  if (name === 'rows') { spend(op.rows.length * w); op.rows.forEach((r, j) => r.forEach((v, i) => { const x = n[0] + i, y = n[1] + j; if (v !== null && x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = v; })); return; }
  // part: flip first, then quarter turns clockwise, then the place of its top left corner
  const p = op.part;
  spend(p.px.length);
  for (let j = 0; j < p.h; j++) for (let i = 0; i < p.w; i++) {
    const v = p.px[j * p.w + i];
    if (!v) continue;
    let x = op.flipx ? p.w - 1 - i : i, y = op.flipy ? p.h - 1 - j : j, pw = p.w, ph = p.h;
    for (let t = 0; t < op.turn; t++) { [x, y] = [ph - 1 - y, x]; [pw, ph] = [ph, pw]; }
    x += n[0]; y += n[1];
    if (x >= 0 && y >= 0 && x < w && y < h) px[y * w + x] = v;
  }
}

// ---------- reading a drawing ----------

const SHAPES = { pixel: n => n >= 2 && n % 2 === 0, line: n => n >= 4 && n % 2 === 0, rect: n => n === 4, box: n => n === 4, ellipse: n => n === 4, ring: n => n === 4, polygon: n => n >= 6 && n % 2 === 0, fill: n => n === 2, outline: n => n === 0 };

// Returns { path, w, h, frames, columns, fps, sheet } or { path, errors }.
function render(source) {
  const errors = [], colours = new Map([['.', 0]]), parts = new Map(), out = { path: '', w: 0, h: 0, frames: 1, columns: 1, fps: 8 };
  let at = 0, work = 0, ops = 0, blocks = 0, frames = null;
  const bad = why => { if (errors.length < 10) errors.push(`${at ? `line ${at}: ` : ''}${why}`); };
  const whole = (s, lo, hi) => (/^-?\d{1,5}$/.test(s ?? '') && +s >= lo && +s <= hi ? +s : null);
  const spend = n => { work += n; if (work > MAX.work) throw new Error('This drawing asks for too much work. Use fewer or smaller shapes.'); };
  if (typeof source !== 'string' || !source.trim()) return { path: '', errors: ['The drawing is empty'] };
  if (source.length > MAX.text) return { path: '', errors: ['The drawing is too long'] };
  const lines = source.replace(/\r\n?/g, '\n').split('\n');

  // Everything between a "part" or "draw" line and its "end".
  function body() {
    const list = [];
    for (; at < lines.length;) {
      const f = lines[at++].trim().split(/\s+/), [name] = f;
      if (!name || name.startsWith('//')) continue;
      if (name === 'end' && f.length === 1) return list;
      if (++ops > MAX.ops) throw new Error(`There are more than ${MAX.ops} steps. Use parts, or draw less.`);
      if (Object.hasOwn(SHAPES, name)) {
        const colour = colours.get(f[1]), n = f.slice(2).map(s => whole(s, -1024, 1024));
        if (colour === undefined) bad(`${JSON.stringify(f[1] ?? '')} is not a colour of this drawing`);
        else if (n.includes(null) || !SHAPES[name](n.length)) bad(`"${name}" has the wrong numbers after it`);
        else if (['rect', 'box', 'ellipse', 'ring'].includes(name) && (n[2] < 1 || n[3] < 1)) bad(`"${name}" needs a width and a height of 1 or more`);
        else list.push({ name, colour, n });
      } else if (name === 'rows') {
        const n = f.slice(1).map(s => whole(s, -1024, 1024)), rows = [], from = at;
        for (; at < lines.length && lines[at].trim() !== '/rows'; at++) {
          const chars = [...lines[at].trim()], wrong = chars.find(k => !colours.has(k));
          if (wrong) { at++; bad(`${JSON.stringify(wrong)} is not a colour of this drawing`); at--; }
          if (chars.length > MAX.side) { at++; bad('this row is too long'); at--; }
          rows.push(chars.map(k => (k === '.' ? null : colours.get(k) ?? null)));
        }
        if (at >= lines.length) { at = from; throw new Error(`"rows" on line ${from} has no "/rows" after it`); }
        at++;
        if (n.length !== 2 || n.includes(null)) bad('"rows" needs x and y'); else if (rows.length > MAX.side) bad('there are too many rows'); else list.push({ name, n, rows });
      } else if (name === 'part') {
        const p = parts.get(f[1]), n = [whole(f[2], -1024, 1024), whole(f[3], -1024, 1024)], more = f.slice(4), turn = more.find(m => /^turn[123]$/.test(m));
        if (!p) bad(`there is no part called ${JSON.stringify((f[1] ?? '').slice(0, 40))} above this line`);
        else if (n.includes(null)) bad('"part" needs a name, x and y');
        else if (more.some(m => !/^(flipx|flipy|turn[123])$/.test(m)) || new Set(more.map(m => m.replace(/\d/, ''))).size !== more.length) bad('after x and y, "part" takes only flipx, flipy, and one of turn1, turn2 or turn3');
        else list.push({ name, n, part: p, flipx: more.includes('flipx'), flipy: more.includes('flipy'), turn: turn ? +turn[4] : 0 });
      } else bad(`${JSON.stringify(name.slice(0, 40))} is not something that can be drawn`);
    }
    throw new Error('The last "part" or "draw" has no "end".');
  }
  const ready = () => {
    if (frames) return true;
    if (!out.w) { throw new Error('"frame", with a width and a height, must come before the first "part" or "draw".'); }
    out.columns = Math.min(out.columns, out.frames);
    const sw = out.w * out.columns, sh = out.h * Math.ceil(out.frames / out.columns);
    if (sw * sh > MAX.sheet || Math.max(sw, sh) > MAX.sheetSide) throw new Error(`The whole sheet would be ${sw} by ${sh} pixels, which is too large. The most is ${MAX.sheetSide} on a side and ${MAX.sheet} pixels in all. Use smaller or fewer frames, or split it into several sheets.`);
    frames = Array.from({ length: out.frames }, () => canvas(out.w, out.h));
    return true;
  };

  try {
    while (at < lines.length) {
      const f = lines[at++].trim().split(/\s+/), [name] = f, num = (i, lo, hi) => whole(f[i], lo, hi);
      if (!name || name.startsWith('//')) continue;
      if (frames && ['frame', 'frames', 'columns'].includes(name)) bad(`"${name}" must come before the first "part" or "draw"`);
      else if (name === 'sprite') { if (out.path) bad('there is more than one "sprite" line'); else out.path = lines[at - 1].trim().slice(6).trim(); }
      else if (name === 'frame') { const w = num(1, 1, MAX.side), h = num(2, 1, MAX.side); if (w && h && f.length === 3) { out.w = w; out.h = h; } else throw new Error(`"frame" needs a width and a height from 1 to ${MAX.side}.`); }
      else if (name === 'frames') { const n = num(1, 1, MAX.frames); if (n) out.frames = n; else throw new Error(`"frames" must be from 1 to ${MAX.frames}. Split longer animations into several sheets.`); }
      else if (name === 'columns') { const n = num(1, 1, MAX.frames); if (n) out.columns = n; else bad(`"columns" must be from 1 to ${MAX.frames}`); }
      else if (name === 'fps') { const n = num(1, 1, 60); if (n) out.fps = n; else bad('"fps" must be from 1 to 60'); }
      else if (name === 'color') {
        const m = /^#([0-9a-f]{6})([0-9a-f]{2})?$/i.exec(f[2] ?? '');
        if (!KEY.test(f[1] ?? '') || !m || f.length !== 3) bad('"color" needs one letter or digit, then a colour such as #1a2b3c');
        else if (colours.has(f[1])) bad(`the colour ${f[1]} is there twice`);
        else { const v = parseInt(m[1] + (m[2] || 'ff'), 16); colours.set(f[1], v & 0xff ? v >>> 0 : 0); }
      } else if (name === 'part') {
        ready();
        const w = num(2, 1, MAX.side), h = num(3, 1, MAX.side), line = at;
        const list = body();
        if (!/^[\w-]{1,40}$/.test(f[1] ?? '') || !w || !h || f.length !== 4) { at = line; throw new Error('"part" needs a name, a width and a height.'); }
        if (parts.has(f[1]) || parts.size >= MAX.parts) { at = line; throw new Error(parts.has(f[1]) ? `The part ${f[1]} is there twice.` : `There are more than ${MAX.parts} parts.`); }
        const c = canvas(w, h);
        for (const op of list) step(c, op, spend);
        spend(w * h);
        parts.set(f[1], c);
      } else if (name === 'draw') {
        ready();
        const line = at, m = /^(\d{1,2})(?:-(\d{1,2}))?$/.exec(f[1] ?? ''), from = f[1] === 'all' ? 1 : m ? +m[1] : 0, to = f[1] === 'all' ? out.frames : m ? +(m[2] || m[1]) : 0;
        const list = body();
        if (f.length !== 2 || from < 1 || to < from || to > out.frames) { at = line; throw new Error(`"draw" needs "all", a frame such as 1, or frames such as 1-4. This drawing has ${out.frames}.`); }
        if (++blocks > MAX.blocks) throw new Error(`There are more than ${MAX.blocks} "draw" blocks.`);
        for (let i = from; i <= to; i++) for (const op of list) step(frames[i - 1], op, spend);
      } else bad(`${JSON.stringify(name.slice(0, 40))} is not expected here`);
    }
    at = 0;
    if (!out.path) bad('There is no "sprite" line with the path of the PNG');
    if (!errors.length && !blocks) bad('Nothing is drawn. Add at least one "draw" block');
    if (!errors.length && frames.every(c => c.px.every(v => !v))) bad('Every frame is empty');
  } catch (e) { bad(e.message); }
  if (errors.length) return { path: out.path.slice(0, 200), errors };

  const sheet = canvas(out.w * out.columns, out.h * Math.ceil(out.frames / out.columns));
  frames.forEach((c, i) => paste(sheet, c, (i % out.columns) * out.w, Math.floor(i / out.columns) * out.h));
  return { ...out, cells: frames, sheet };
}
function paste(to, from, x, y) { for (let j = 0; j < from.h; j++) to.px.set(from.px.subarray(j * from.w, (j + 1) * from.w), (y + j) * to.w + x); }

// ---------- PNG ----------

function png({ w, h, px }) {
  const raw = Buffer.alloc((w * 4 + 1) * h);
  for (let y = 0, o = 0; y < h; y++) { o++; for (let x = 0; x < w; x++, o += 4) raw.writeUInt32BE(px[y * w + x], o); }
  const chunk = (type, data) => { const b = Buffer.alloc(data.length + 12); b.writeUInt32BE(data.length); b.write(type, 4, 'latin1'); data.copy(b, 8); b.writeUInt32BE(zlib.crc32(b.subarray(4, data.length + 8)), data.length + 8); return b; };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w); head.writeUInt32BE(h, 4); head.set([8, 6, 0, 0, 0], 8); // 8 bits, colour with transparency
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', head), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}

// The frames side by side, enlarged by a whole number on a plain backdrop, for the model that drew them to look at.
function preview({ w, h, cells }) {
  const show = cells.slice(0, 16), side = 1400, gap = 2;
  let cols = 1, zoom = 1;
  for (let c = 1; c <= show.length; c++) { const z = Math.min(16, Math.floor(Math.min(side / (c * w + 1), side / (Math.ceil(show.length / c) * h + 1)))); if (z > zoom || c === 1) { zoom = Math.max(1, z); cols = c; } }
  const out = canvas(cols * (w * zoom + gap) + gap, Math.ceil(show.length / cols) * (h * zoom + gap) + gap);
  out.px.fill(0x30343aff);
  show.forEach((c, i) => {
    const x0 = gap + (i % cols) * (w * zoom + gap), y0 = gap + Math.floor(i / cols) * (h * zoom + gap);
    for (let y = 0; y < h * zoom; y++) for (let x = 0; x < w * zoom; x++) out.px[(y0 + y) * out.w + x0 + x] = over(c.px[Math.floor(y / zoom) * w + Math.floor(x / zoom)], 0x9aa1aaff);
  });
  return { data: png(out), zoom, cols, shown: show.length };
}
function over(a, b) {
  const t = (a & 0xff) / 255, mix = s => Math.round(((a >>> s) & 0xff) * t + ((b >>> s) & 0xff) * (1 - t));
  return ((mix(24) << 24) | (mix(16) << 16) | (mix(8) << 8) | 0xff) >>> 0;
}

// ---------- what a thread is told, and how its drawings are found in an answer ----------

const RULES = `You can make pixel art and animation sheets for this project. You never run code to do it: you write a drawing as text, and the app checks it and makes the real PNG in the copy of the project. The user then reviews it before anything reaches the real folder.

A drawing is made of lines like these. Everything is whole pixels, x goes right and y goes down from 0 0 at the top left, and there is no blending or smoothing.
sprite Art/Crab.png
frame 24 16
frames 2
columns 1
fps 6
color k #2b1420
color r #c8443a
color h #f08a5c
part claw 5 5
rows 0 0
.kkk.
krrhk
kr.kk
krrrk
.kkk.
/rows
end
draw all
ellipse r 6 5 12 8
line h 9 6 14 6
pixel k 10 8 13 8
end
draw 1
part claw 1 3
part claw 18 3 flipx
end
draw 2
part claw 1 2
part claw 18 2 flipx
end
draw all
outline k
end

- First "sprite" and the path of the PNG in the project, then "frame" width height, "frames" (default 1), "columns" (frames per row of the sheet, default 1, so one below the other), "fps" (only for the preview), and the colours. A colour is one letter or digit and a value, #rrggbb or #rrggbbaa. "." always means transparent. Frames go left to right, then down.
- "part" name width height ... "end" draws something once, to be placed many times. "draw" all, or 1, or 2-5 ... "end" adds to those frames, on top of what is there. Blocks happen in the order written.
- Inside both: "pixel" c x y (more x y), "line" c x y x y (more x y), "rect" c x y w h, "box" c x y w h (only the edge), "ellipse" c x y w h, "ring" c x y w h (only the edge), "polygon" c x y x y x y (more x y), "fill" c x y (flood fill), "outline" c (a one-pixel edge around everything drawn so far in the frame or part), "rows" x y with one line of colours per row up to "/rows" (a "." leaves what is under it), and "part" name x y, then any of flipx, flipy, turn1, turn2, turn3 (quarter turns clockwise). In shapes, the colour "." erases.
- Limits: frames up to ${MAX.side} by ${MAX.side}, ${MAX.frames} frames, ${MAX.parts} parts, ${MAX.ops} steps, sheets up to ${MAX.sheetSide} on a side and about 2 million pixels, ${MAX.drawings} drawings per answer. If the work is larger, such as 36 frames of 512 by 512, do not try it: say so, and offer a smaller size or several sheets.

How to draw well:
- Before drawing, look at sprites near where yours will go and at the code that loads it. Match its frame size, frame count, order, facing direction and any padding, and the size, palette and outline style of the sprites around it.
- Plan the silhouette first. Give the body real shape, with three to five shades per material, light from one side (usually top left), and a darker outline. Avoid plain ovals and stick legs. Use "rows" for heads, faces and anything that needs detail, and shapes for large masses.
- Animate by moving parts: legs on opposite phases, a body bob of a pixel or two, a tail and ears that follow late. Keep the feet on the same ground line, keep the size steady, and make the last frame lead into the first.
- Make original art. References are for understanding the subject, never for copying or tracing.
- To change a picture you drew before, send the whole drawing again with only the needed lines changed. Do not start over.
- Do not describe the drawing text to the user. Say in a sentence or two what you drew.`;

const BLOCK = /[ \t]*<drawing>[ \t]*\n([^]*?)\n[ \t]*<\/drawing>[ \t]*\n?/g;
function takeDrawings(text) {
  const sources = [], rest = String(text || '').replace(/\r\n/g, '\n').replace(BLOCK, (_, s) => { sources.push(s); return ''; });
  return { text: rest.replace(/\n{3,}/g, '\n\n').trim(), sources };
}

module.exports = { MAX, RULES, render, png, preview, takeDrawings };
