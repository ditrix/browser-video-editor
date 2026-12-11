const fs = require('fs');
const VCore = require('../src/core.js');
(async () => {
  const [src, out, segSpec] = process.argv.slice(2);
  const file = await fs.openAsBlob(src);
  const info = await VCore.open(file);
  const K = info.kd.length;
  console.log(JSON.stringify({ dur: info.duration.toFixed(3), fps: info.fps.toFixed(3), keys: K, slaves: info.slaves.length,
    dropped: info.dropped.map(t => t.handler), parseMs: info.parseMs.toFixed(1), bytesRead: info.bytesRead, moovAtEnd: info.moovAtEnd }));
  // segSpec like "0-3,5-K" (keyframe indices)
  const segs = segSpec.split(',').map(p => { const [a, b] = p.split('-'); return { a: +a, b: b === 'K' ? K : +b }; });
  const r = await VCore.exportBlob(info, segs);
  console.log('plan', { ms: r.ms.toFixed(1), ranges: r.ranges, size: r.size, header: r.headerSize, samples: r.samples });
  console.log('keytimes', segs.map(s => [info.kt[s.a].toFixed(3), s.b < K ? info.kt[s.b].toFixed(3) : 'end']));
  const t0 = Date.now();
  const ws = fs.createWriteStream(out);
  const { Readable } = require('stream');
  await new Promise((res, rej) => { Readable.fromWeb(r.blob.stream()).pipe(ws).on('finish', res).on('error', rej); });
  console.log('write ms', Date.now() - t0);
})().catch(e => { console.error(e); process.exit(1); });
