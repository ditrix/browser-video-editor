const fs = require('fs'); const VCore = require('../src/core.js');
class FakeFile { constructor(p) { this.p = p; this.fd = fs.openSync(p, 'r'); this.size = fs.statSync(p).size; this.a = 0; }
  slice(a, b) { const f = Object.create(FakeFile.prototype); Object.assign(f, { p: this.p, fd: this.fd, a: this.a + a, size: Math.min(b, this.size) - a }); return f; }
  async arrayBuffer() { const b = Buffer.alloc(this.size); fs.readSync(this.fd, b, 0, this.size, this.a); return b.buffer.slice(b.byteOffset, b.byteOffset + b.length); } }
(async () => {
  const [src, out, segSpec] = process.argv.slice(2);
  const file = new FakeFile(src);
  const info = await VCore.open(file); const K = info.kd.length;
  console.log({ parseMs: info.parseMs.toFixed(1), bytesRead: info.bytesRead, keys: K });
  const segs = segSpec.split(',').map(p => { const [a, b] = p.split('-'); return { a: +a, b: b === 'K' ? K : +b }; });
  const r = await VCore.exportBlob(info, segs, { noBlob: true });
  console.log('plan', { ms: r.ms.toFixed(1), ranges: r.ranges, size: r.size });
  const t0 = Date.now(); const fo = fs.openSync(out, 'w'); let pos = 0; const buf = Buffer.alloc(64 << 20);
  for (const p of r.parts) {
    if (p instanceof Uint8Array) { fs.writeSync(fo, p, 0, p.length, pos); pos += p.length; continue; }
    let left = p.size, at = p.a;
    while (left > 0) { const n = fs.readSync(p.fd, buf, 0, Math.min(buf.length, left), at); fs.writeSync(fo, buf, 0, n, pos); pos += n; at += n; left -= n; }
  }
  fs.closeSync(fo); console.log('copy ms', Date.now() - t0, 'bytes', pos);
})();
