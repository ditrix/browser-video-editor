# Editing Desk

MP4/MOV cutting in the browser without re-encoding. Files of any size are not loaded into memory: only the `moov` index is read, and the export is assembled as a `Blob` from a new header and `File.slice()` of the source.

## Files
- `src/core.js` — dependency-free core: MP4/MOV parsing (stsz/stco/co64/stsc/stts/ctts/stss/elst), keyframe-based cutting plan, audio synchronization, building a new moov (faststart, co64, 64-bit mdat), dropping leading frames of an open GOP, and relabeling HEVC CRA→BLA at junctions.
- `src/app.html` — interface: preview, canvas timeline, markers, clips, undo, export.
- `build.py` — builds `index.html` (`python3 build.py`).
- `demo.mp4` — demo clip that the page loads on startup.
- `test/` — checks in Node 22 + ffmpeg:
  - `node test/run.js in.mp4 out.mp4 "0-5,8-12,15-K"` — cutting by keyframe indices (K = to the end);
  - `node test/run2.js ...` — same for files >4 GB (works around the `fs.openAsBlob` bug in Node);
  - `python3 test/cmp.py in.mp4 out.mp4 "0 10;16 24;30 40"` — frame-by-frame MD5 comparison with the source.

## Running
Build `index.html` and open it via a local server (the demo is loaded via fetch):
`python3 build.py && python3 -m http.server` → http://localhost:8000
Outside an iframe, system open/save dialogs work (Chrome/Edge) with write progress.

## Limitations
Cuts are at keyframes; fragmented MP4, MKV/WebM, and encrypted tracks are not supported.