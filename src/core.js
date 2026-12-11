/* Lossless MP4/MOV cutter core.
   Never loads media data into memory: reads only box headers and the moov index,
   and builds the output as a Blob made of [new header] + File.slice() ranges. */
const VCore = (() => {
  const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'edts', 'dinf']);
  const DROP_STBL = new Set(['stts', 'ctts', 'stss', 'stsc', 'stsz', 'stz2', 'stco', 'co64',
    'sdtp', 'sbgp', 'sgpd', 'stps', 'cslg', 'stdp', 'padb', 'subs', 'saiz', 'saio']);
  const TWO32 = 4294967296;
  const stats = { bytesRead: 0 };

  const fourcc = (dv, o) => String.fromCharCode(dv.getUint8(o), dv.getUint8(o + 1), dv.getUint8(o + 2), dv.getUint8(o + 3));
  const u64 = (dv, o) => dv.getUint32(o) * TWO32 + dv.getUint32(o + 4);
  const i64 = (dv, o) => dv.getInt32(o) * TWO32 + dv.getUint32(o + 4);
  const dvOf = p => new DataView(p.buffer, p.byteOffset, p.byteLength);

  async function readBytes(blob, a, b) {
    const buf = new Uint8Array(await blob.slice(a, b).arrayBuffer());
    stats.bytesRead += buf.length;
    return buf;
  }

  async function scanTop(blob) {
    const boxes = []; let off = 0; const n = blob.size;
    while (off + 8 <= n) {
      const h = await readBytes(blob, off, Math.min(off + 16, n)); const dv = dvOf(h);
      let size = dv.getUint32(0); const type = fourcc(dv, 4); let hdr = 8;
      if (size === 1) { if (h.length < 16) break; size = u64(dv, 8); hdr = 16; }
      else if (size === 0) size = n - off;
      if (size < hdr || !/^[\x20-\x7e]{4}$/.test(type)) break; // trailing garbage
      boxes.push({ type, off, size, hdr });
      off += size;
    }
    return boxes;
  }

  function parseBoxes(u8, start, end) {
    const out = []; const dv = dvOf(u8); let o = start;
    while (o + 8 <= end) {
      let size = dv.getUint32(o); const type = fourcc(dv, o + 4); let hdr = 8;
      if (size === 1) { size = u64(dv, o + 8); hdr = 16; } else if (size === 0) size = end - o;
      if (size < hdr || o + size > end) break;
      const node = { type };
      if (CONTAINERS.has(type)) node.children = parseBoxes(u8, o + hdr, o + size);
      else node.payload = u8.subarray(o + hdr, o + size);
      out.push(node); o += size;
    }
    return out;
  }
  const find = (node, type) => node && node.children && node.children.find(c => c.type === type);
  const path = (node, ...types) => types.reduce((n, t) => find(n, t), node);

  function serialize(node) {
    let body;
    if (node.children) {
      const parts = node.children.map(serialize);
      body = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
      let o = 0; for (const p of parts) { body.set(p, o); o += p.length; }
    } else body = node.payload;
    const out = new Uint8Array(8 + body.length);
    dvOf(out).setUint32(0, out.length);
    for (let i = 0; i < 4; i++) out[4 + i] = node.type.charCodeAt(i);
    out.set(body, 8);
    return out;
  }

  // Simple growable big-endian writer
  class W {
    constructor(n = 64) { this.b = new Uint8Array(n); this.o = 0; }
    need(k) { if (this.o + k > this.b.length) { const nb = new Uint8Array(Math.max(this.b.length * 2, this.o + k)); nb.set(this.b); this.b = nb; } this.dv = null; }
    get v() { return this.dv || (this.dv = dvOf(this.b)); }
    u8(x) { this.need(1); this.b[this.o++] = x; }
    u32(x) { this.need(4); this.v.setUint32(this.o, x >>> 0); this.o += 4; }
    i32(x) { this.need(4); this.v.setInt32(this.o, x); this.o += 4; }
    u64(x) { this.need(8); this.v.setUint32(this.o, Math.floor(x / TWO32)); this.v.setUint32(this.o + 4, x % TWO32); this.o += 8; }
    i64(x) { const hi = Math.floor(x / TWO32); this.need(8); this.v.setInt32(this.o, hi); this.v.setUint32(this.o + 4, x - hi * TWO32); this.o += 8; }
    done() { return this.b.subarray(0, this.o); }
  }

  function parseTrack(trak, movieTs) {
    const tkhd = find(trak, 'tkhd').payload; const tv = dvOf(tkhd); const tver = tkhd[0];
    const id = tver === 1 ? tv.getUint32(20) : tv.getUint32(12);
    const width = (tver === 1 ? tv.getUint32(88) : tv.getUint32(76)) / 65536;
    const height = (tver === 1 ? tv.getUint32(92) : tv.getUint32(80)) / 65536;
    const mdia = find(trak, 'mdia');
    const handler = fourcc(dvOf(find(mdia, 'hdlr').payload), 8);
    const mdhd = find(mdia, 'mdhd').payload; const mv = dvOf(mdhd);
    const timescale = mdhd[0] === 1 ? mv.getUint32(20) : mv.getUint32(12);
    const t = { id, handler, timescale, width, height, trak, n: 0 };
    const stbl = path(mdia, 'minf', 'stbl');
    if (!stbl) { t.unsupported = 'нет таблицы сэмплов'; return t; }
    const get = ty => { const b = find(stbl, ty); return b && { p: b.payload, dv: dvOf(b.payload) }; };
    const stsd = get('stsd');
    t.codec = stsd && stsd.p.length >= 16 ? fourcc(stsd.dv, 12) : '?';
    if (t.codec === 'hvc1' || t.codec === 'hev1') {
      const p = stsd.p; for (let i = 16; i + 26 < p.length; i++) if (p[i] === 0x68 && p[i + 1] === 0x76 && p[i + 2] === 0x63 && p[i + 3] === 0x43) { t.nalLen = (p[i + 4 + 21] & 3) + 1; break; }
    }
    if (['encv', 'enca'].includes(t.codec)) { t.unsupported = 'зашифрованная дорожка'; return t; }
    const stsz = get('stsz');
    if (!stsz) { t.unsupported = 'формат stz2 не поддержан'; return t; }
    const fixed = stsz.dv.getUint32(4), n = stsz.dv.getUint32(8);
    const size = new Uint32Array(n);
    if (fixed) size.fill(fixed); else for (let i = 0; i < n; i++) size[i] = stsz.dv.getUint32(12 + 4 * i);
    let co = get('stco'), is64 = false; if (!co) { co = get('co64'); is64 = true; }
    if (!co || !get('stsc') || !get('stts')) { t.unsupported = 'неполный индекс'; return t; }
    const nch = co.dv.getUint32(4); const chunkOff = new Float64Array(nch);
    for (let i = 0; i < nch; i++) chunkOff[i] = is64 ? u64(co.dv, 8 + 8 * i) : co.dv.getUint32(8 + 4 * i);
    const stsc = get('stsc'); const ne = stsc.dv.getUint32(4);
    const offset = new Float64Array(n); const sdi = new Uint16Array(n);
    let s = 0;
    for (let e = 0; e < ne && s < n; e++) {
      const first = stsc.dv.getUint32(8 + 12 * e) - 1, spc = stsc.dv.getUint32(12 + 12 * e), d = stsc.dv.getUint32(16 + 12 * e);
      const lastCh = e + 1 < ne ? stsc.dv.getUint32(8 + 12 * (e + 1)) - 1 : nch;
      for (let c = first; c < lastCh && s < n; c++) {
        let o = chunkOff[c];
        for (let k = 0; k < spc && s < n; k++) { offset[s] = o; sdi[s] = d; o += size[s]; s++; }
      }
    }
    const dts = new Float64Array(n), dur = new Uint32Array(n);
    { const st = get('stts'); const ne2 = st.dv.getUint32(4); let s2 = 0, tt = 0;
      for (let e = 0; e < ne2; e++) { const cnt = st.dv.getUint32(8 + 8 * e), delta = st.dv.getUint32(12 + 8 * e);
        for (let k = 0; k < cnt && s2 < n; k++) { dts[s2] = tt; dur[s2] = delta; tt += delta; s2++; } }
      while (s2 < n) { dts[s2] = tt; s2++; } }
    const cto = new Int32Array(n);
    const ct = get('ctts');
    if (ct) { const ne3 = ct.dv.getUint32(4); let s3 = 0;
      for (let e = 0; e < ne3; e++) { const cnt = ct.dv.getUint32(8 + 8 * e), off = ct.dv.getInt32(12 + 8 * e);
        for (let k = 0; k < cnt && s3 < n; k++) cto[s3++] = off; } }
    let sync = null; const ss = get('stss');
    if (ss) { sync = new Uint8Array(n); const cnt = ss.dv.getUint32(4);
      for (let i = 0; i < cnt; i++) { const idx = ss.dv.getUint32(8 + 4 * i) - 1; if (idx < n) sync[idx] = 1; } }
    let mediaStart = 0, delay = 0;
    const elst = path(trak, 'edts', 'elst');
    if (elst) { const p = elst.payload, dv = dvOf(p), v = p[0], cnt = dv.getUint32(4); let o = 8;
      for (let i = 0; i < cnt; i++) {
        const segDur = v === 1 ? u64(dv, o) : dv.getUint32(o);
        const mt = v === 1 ? i64(dv, o + 8) : dv.getInt32(o + 4);
        o += v === 1 ? 20 : 12;
        if (mt === -1) delay += segDur / movieTs; else { mediaStart = mt; break; }
      } }
    Object.assign(t, { n, size, offset, sdi, dts, dur, cto, sync, mediaStart, delay });
    let bytes = 0; for (let i = 0; i < n; i++) bytes += size[i]; t.bytes = bytes;
    return t;
  }

  const pts = (t, i) => (t.dts[i] + t.cto[i] - t.mediaStart) / t.timescale + t.delay;

  async function open(file) {
    stats.bytesRead = 0;
    const t0 = performance.now();
    const top = await scanTop(file);
    if (top.some(b => b.type === 'moof')) throw new Error('Фрагментированный MP4 (как из записи экрана или стрима) пока не поддержан.');
    const moovB = top.find(b => b.type === 'moov');
    if (!moovB) throw new Error('Не нашёл индекс moov. Поддерживаются MP4, MOV и M4V.');
    const ftypB = top.find(b => b.type === 'ftyp');
    const ftyp = ftypB ? (await readBytes(file, ftypB.off + ftypB.hdr, ftypB.off + ftypB.size)) : null;
    const moovBytes = await readBytes(file, moovB.off, moovB.off + moovB.size);
    const moov = { type: 'moov', children: parseBoxes(moovBytes, moovB.hdr, moovB.size) };
    if (find(moov, 'mvex')) throw new Error('Фрагментированный MP4 пока не поддержан.');
    const mvhd = find(moov, 'mvhd').payload; const mdv = dvOf(mvhd);
    const movieTs = mvhd[0] === 1 ? mdv.getUint32(20) : mdv.getUint32(12);
    const tracks = moov.children.filter(c => c.type === 'trak').map(tr => parseTrack(tr, movieTs));
    const ok = tracks.filter(t => !t.unsupported && t.n > 0);
    const master = ok.find(t => t.handler === 'vide') || ok.find(t => t.handler === 'soun');
    if (!master) throw new Error('В файле нет видео- или аудиодорожки, которую можно резать.');
    const slaves = ok.filter(t => t !== master && t.handler === 'soun');
    const dropped = tracks.filter(t => t !== master && !slaves.includes(t));
    // keyframes of master in presentation order
    const keys = [];
    for (let i = 0; i < master.n; i++) if (!master.sync || master.sync[i]) keys.push(i);
    keys.sort((a, b) => pts(master, a) - pts(master, b));
    const kd = Int32Array.from(keys);
    const kt = Float64Array.from(keys, i => pts(master, i));
    let duration = 0;
    for (let i = 0; i < master.n; i++) duration = Math.max(duration, pts(master, i) + master.dur[i] / master.timescale);
    const info = {
      file, ftyp, moov, movieTs, tracks, master, slaves, dropped, kd, kt, duration,
      fps: master.handler === 'vide' ? master.n / duration : 0,
      moovSize: moovB.size, moovAtEnd: top.indexOf(moovB) > top.findIndex(b => b.type === 'mdat'),
      parseMs: performance.now() - t0, bytesRead: stats.bytesRead,
    };
    return info;
  }

  // nearest sample index (presentation order assumed == decode order, true for audio)
  function nearestIdx(t, time) {
    let lo = 0, hi = t.n - 1;
    while (lo < hi) { const m = (lo + hi) >> 1; if (pts(t, m) < time) lo = m + 1; else hi = m; }
    if (lo > 0 && Math.abs(pts(t, lo - 1) - time) <= Math.abs(pts(t, lo) - time)) lo--;
    if (lo === t.n - 1 && time > pts(t, lo) + t.dur[lo] / t.timescale / 2) lo = t.n;
    return lo;
  }

  // segs: [{a, b}] keyframe indices; b may equal kd.length (= end of file)
  function plan(info, segs) {
    const M = info.master, K = info.kd.length;
    const tracks = [M, ...info.slaves];
    const sel = tracks.map(() => []);
    const chunks = tracks.map(() => ({ off: [], cnt: [], sdi: [] }));
    const ranges = []; let cur = null; let dataLen = 0; let lastTrack = -1;
    let vCum = 0; const aCum = tracks.map(() => 0);
    const adj = new Map(); const patch = new Set(); let leadDropped = 0; let prevB = -1;
    for (const seg of segs) {
      const d0 = info.kd[seg.a], d1 = seg.b < K ? info.kd[seg.b] : M.n;
      // open GOP: leading pictures after the keyframe (in decode order) that are shown before it
      // reference the previous GOP; drop them unless the previous segment continues seamlessly.
      let skip = 0;
      if (seg.a !== prevB) { const p0 = pts(M, d0); while (d0 + 1 + skip < d1 && pts(M, d0 + 1 + skip) < p0) skip++; }
      prevB = seg.b;
      const lists = [skip ? [[d0, d0 + 1], [d0 + 1 + skip, d1]] : [[d0, d1]]];
      let extra = 0; for (let i = d0 + 1; i < d0 + 1 + skip; i++) extra += M.dur[i];
      if (skip) { adj.set(sel[0].length, extra); leadDropped += skip; if (M.nalLen) patch.add(d0); }
      let segDur = 0; for (let i = d0; i < d1; i++) segDur += M.dur[i];
      vCum += segDur / M.timescale;
      const s = info.kt[seg.a];
      for (let j = 1; j < tracks.length; j++) {
        const A = tracks[j];
        const a0 = Math.min(nearestIdx(A, s), A.n);
        const need = vCum - aCum[j];
        let a1 = a0 < A.n ? nearestIdx(A, pts(A, a0) + need) : a0;
        if (a1 < a0) a1 = a0;
        let d = 0; for (let i = a0; i < a1; i++) d += A.dur[i];
        aCum[j] += d / A.timescale;
        lists.push([[a0, a1]]);
      }
      const ri = lists.map(() => 0), ptr = lists.map(l => l[0][0]);
      const advance = q => { while (ri[q] < lists[q].length && ptr[q] >= lists[q][ri[q]][1]) { ri[q]++; if (ri[q] < lists[q].length) ptr[q] = lists[q][ri[q]][0]; } };
      lists.forEach((_, q) => advance(q));
      for (;;) {
        let j = -1, best = Infinity;
        for (let q = 0; q < lists.length; q++) if (ri[q] < lists[q].length) { const o = tracks[q].offset[ptr[q]]; if (o < best) { best = o; j = q; } }
        if (j < 0) break;
        const tr = tracks[j], i = ptr[j]++;
        advance(j);
        sel[j].push(i);
        const so = tr.offset[i], sz = tr.size[i];
        if (j === 0 && patch.has(i)) { cur = null; ranges.push({ patch: i, a: so, b: so + sz }); }
        else if (cur && cur[1] === so) cur[1] += sz; else { cur = [so, so + sz]; ranges.push(cur); }
        const cl = chunks[j], L = cl.cnt.length - 1;
        if (lastTrack === j && cl.sdi[L] === tr.sdi[i]) cl.cnt[L]++;
        else { cl.off.push(dataLen); cl.cnt.push(1); cl.sdi.push(tr.sdi[i]); }
        lastTrack = j; dataLen += sz;
      }
    }
    return { tracks, sel, chunks, ranges, dataLen, adj, leadDropped, patch };
  }

  function rle(arr) { const out = []; for (const v of arr) { const L = out[out.length - 1]; if (L && L[1] === v) L[0]++; else out.push([1, v]); } return out; }

  function buildTrak(info, t, sel, ch, base, outDur, adj) {
    const n = sel.length;
    // stts
    const w = new W(); const durs = new Array(n); let mediaDur = 0; let minPts = Infinity;
    let maxEnd = 0;
    for (let k = 0; k < n; k++) { const i = sel[k]; const dk = t.dur[i] + (adj ? adj.get(k) || 0 : 0); durs[k] = dk; if (k < 400) minPts = Math.min(minPts, mediaDur + t.cto[i]);
      maxEnd = Math.max(maxEnd, mediaDur + t.cto[i] + dk); mediaDur += dk; }
    if (!n) minPts = 0;
    const box = (type, fill) => { const ww = new W(); fill(ww); return { type, payload: ww.done() }; };
    const sttsR = rle(durs);
    const stts = box('stts', ww => { ww.u32(0); ww.u32(sttsR.length); for (const [c, v] of sttsR) { ww.u32(c); ww.u32(v); } });
    let ctts = null;
    if (sel.some(i => t.cto[i] !== 0)) {
      const neg = sel.some(i => t.cto[i] < 0);
      const r = rle(sel.map(i => t.cto[i]));
      ctts = box('ctts', ww => { ww.u32(neg ? 0x01000000 : 0); ww.u32(r.length); for (const [c, v] of r) { ww.u32(c); ww.i32(v); } });
    }
    let stss = null;
    if (t.sync) { const idx = []; for (let k = 0; k < n; k++) if (t.sync[sel[k]]) idx.push(k + 1);
      stss = box('stss', ww => { ww.u32(0); ww.u32(idx.length); for (const v of idx) ww.u32(v); }); }
    const sizes = sel.map(i => t.size[i]);
    const allSame = n > 0 && sizes.every(v => v === sizes[0]);
    const stsz = box('stsz', ww => { ww.u32(0); ww.u32(allSame ? sizes[0] : 0); ww.u32(n); if (!allSame) for (const v of sizes) ww.u32(v); });
    const scR = []; for (let c = 0; c < ch.cnt.length; c++) { const L = scR[scR.length - 1]; if (!L || L[1] !== ch.cnt[c] || L[2] !== ch.sdi[c]) scR.push([c + 1, ch.cnt[c], ch.sdi[c]]); }
    const stsc = box('stsc', ww => { ww.u32(0); ww.u32(scR.length); for (const [f, c, d] of scR) { ww.u32(f); ww.u32(c); ww.u32(d); } });
    const co64 = box('co64', ww => { ww.u32(0); ww.u32(ch.off.length); for (const o of ch.off) ww.u64(base + o); });

    const mdia = find(t.trak, 'mdia'), minf = find(mdia, 'minf'), stbl = find(minf, 'stbl');
    const keep = stbl.children.filter(c => !DROP_STBL.has(c.type) && c.type !== 'stsd');
    const newStbl = { type: 'stbl', children: [find(stbl, 'stsd'), stts, ctts, stss, stsc, stsz, co64, ...keep].filter(Boolean) };
    const newMinf = { type: 'minf', children: minf.children.map(c => c.type === 'stbl' ? newStbl : c) };
    // mdhd duration
    const mdhd = find(mdia, 'mdhd'); const mp = mdhd.payload.slice(); const mdv = dvOf(mp);
    if (mp[0] === 1) { mdv.setUint32(24, Math.floor(mediaDur / TWO32)); mdv.setUint32(28, mediaDur % TWO32); }
    else mdv.setUint32(16, Math.min(mediaDur, 0xffffffff));
    const newMdia = { type: 'mdia', children: mdia.children.map(c => c.type === 'minf' ? newMinf : c.type === 'mdhd' ? { type: 'mdhd', payload: mp } : c) };
    // presentation
    const mediaTime = t === info.master ? Math.max(0, minPts) : 0;
    const presDur = Math.max(0, Math.round((Math.max(maxEnd, mediaDur) - mediaTime) / t.timescale * info.movieTs));
    const elst = box('elst', ww => { ww.u32(0x01000000); ww.u32(1); ww.u64(presDur); ww.i64(mediaTime); ww.u32(0x00010000); });
    const edts = { type: 'edts', children: [elst] };
    const tk = find(t.trak, 'tkhd'); const tp = tk.payload.slice(); const tdv = dvOf(tp);
    if (tp[0] === 1) { tdv.setUint32(28, Math.floor(presDur / TWO32)); tdv.setUint32(32, presDur % TWO32); }
    else tdv.setUint32(20, Math.min(presDur, 0xffffffff));
    tp[3] |= 1; // enabled
    const children = [];
    for (const c of t.trak.children) {
      if (c.type === 'tref' || c.type === 'edts') continue;
      if (c.type === 'tkhd') { children.push({ type: 'tkhd', payload: tp }, edts); continue; }
      children.push(c.type === 'mdia' ? newMdia : c);
    }
    outDur.v = Math.max(outDur.v, presDur);
    return { type: 'trak', children };
  }

  function buildMoov(info, P, base) {
    const outDur = { v: 0 };
    const traks = P.tracks.map((t, j) => buildTrak(info, t, P.sel[j], P.chunks[j], base, outDur, j === 0 ? P.adj : null));
    const mv = find(info.moov, 'mvhd'); const mp = mv.payload.slice(); const dv = dvOf(mp);
    if (mp[0] === 1) { dv.setUint32(24, Math.floor(outDur.v / TWO32)); dv.setUint32(28, outDur.v % TWO32); }
    else dv.setUint32(16, Math.min(outDur.v, 0xffffffff));
    const children = [];
    let placed = false;
    for (const c of info.moov.children) {
      if (c.type === 'trak') { if (!placed) { children.push(...traks); placed = true; } continue; }
      if (c.type === 'mvhd') { children.push({ type: 'mvhd', payload: mp }); continue; }
      if (c.type === 'iods') continue;
      children.push(c);
    }
    return serialize({ type: 'moov', children });
  }

  // HEVC splice: CRA (21) -> BLA_N_LP (18) so the decoder restarts POC and expects no leading pictures
  function craToBla(u8, nalLen) {
    let o = 0, n = 0; const dv = dvOf(u8);
    while (o + nalLen < u8.length) {
      let len = 0; for (let k = 0; k < nalLen; k++) len = len * 256 + u8[o + k];
      const h = o + nalLen; if (((u8[h] >> 1) & 0x3f) === 21) { u8[h] = (u8[h] & 0x81) | (18 << 1); n++; }
      o = h + len;
    }
    return n;
  }

  async function exportBlob(info, segs, opts = {}) {
    const t0 = performance.now();
    const P = plan(info, segs);
    const ftyp = serialize({ type: 'ftyp', payload: info.ftyp || new Uint8Array([105, 115, 111, 109, 0, 0, 2, 0, 105, 115, 111, 109, 105, 115, 111, 50, 97, 118, 99, 49, 109, 112, 52, 49]) });
    const big = P.dataLen + 8 > 0xffffffff;
    const mdatHdr = new Uint8Array(big ? 16 : 8); const hv = dvOf(mdatHdr);
    if (big) { hv.setUint32(0, 1); hv.setUint32(8, Math.floor((P.dataLen + 16) / TWO32)); hv.setUint32(12, (P.dataLen + 16) % TWO32); }
    else hv.setUint32(0, P.dataLen + 8);
    mdatHdr.set([109, 100, 97, 116], 4);
    const probe = buildMoov(info, P, 0);
    const base = ftyp.length + probe.length + mdatHdr.length;
    const moov = buildMoov(info, P, base);
    if (moov.length !== probe.length) throw new Error('internal: moov size changed');
    const head = new Uint8Array(base);
    head.set(ftyp, 0); head.set(moov, ftyp.length); head.set(mdatHdr, ftyp.length + moov.length);
    const parts = [head]; let patched = 0;
    for (const r of P.ranges) {
      if (r.patch !== undefined) { const u = await readBytes(info.file, r.a, r.b); patched += craToBla(u, info.master.nalLen) ? 1 : 0; parts.push(u); }
      else parts.push(info.file.slice(r[0], r[1]));
    }
    const blob = opts.noBlob ? null : new Blob(parts, { type: 'video/mp4' });
    return { blob, parts, headerSize: base, ranges: P.ranges.length, size: base + P.dataLen,
      samples: P.sel.reduce((a, s) => a + s.length, 0), leadDropped: P.leadDropped, patched, ms: performance.now() - t0 };
  }

  return { open, exportBlob, pts, stats };
})();
if (typeof module !== 'undefined') module.exports = VCore;
