// Checks what XHR / fetch see when requesting the PDF through the custom protocol.
import { _electron as electron } from 'playwright-core';
const pdf = process.argv[2];
const app = await electron.launch({ args: ['.', '--page=pdf', '--transport=ipc', `--pdf=${pdf}`] });
const win = await app.firstWindow();
await win.waitForLoadState('domcontentloaded');
const r = await win.evaluate(async () => {
  const xhr = (range) => new Promise((res) => {
    const x = new XMLHttpRequest();
    x.open('GET', 'app://local/pdf');
    if (range) x.setRequestHeader('Range', range);
    x.responseType = 'arraybuffer';
    x.onreadystatechange = () => {
      if (x.readyState === 2) {
        const h = { status: x.status, all: x.getAllResponseHeaders(), acceptRanges: x.getResponseHeader('Accept-Ranges'), len: x.getResponseHeader('Content-Length'), cr: x.getResponseHeader('Content-Range') };
        x.abort(); res(h);
      }
    };
    x.onerror = () => res({ error: true, status: x.status });
    x.send();
  });
  const f = await fetch('app://local/pdf', { headers: { Range: 'bytes=0-99' } });
  const fb = await f.arrayBuffer();
  return { xhrFull: await xhr(null), xhrRange: await xhr('bytes=0-99'), fetchRange: { status: f.status, bytes: fb.byteLength, cr: f.headers.get('content-range') } };
});
console.log(JSON.stringify(r, null, 1));
await app.close();
