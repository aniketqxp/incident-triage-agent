import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const dir = path.dirname(fileURLToPath(import.meta.url));
const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'incident-browser-'));
const executable = process.env.CHROME_PATH || 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';
const chrome = spawn(executable, ['--headless=new', '--disable-gpu', '--no-sandbox', '--disable-background-networking', '--no-first-run', '--remote-debugging-port=9338', `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws, nextId = 0;
const pending = new Map(), requests = [];
try {
  let targets;
  for (let i = 0; i < 100; i++) {
    try { targets = await (await fetch('http://127.0.0.1:9338/json/list')).json(); break; } catch { await delay(100); }
  }
  if (!targets) throw new Error('Chrome did not start');
  ws = new WebSocket(targets.find(x => x.type === 'page').webSocketDebuggerUrl);
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject; });
  ws.onmessage = event => {
    const msg = JSON.parse(event.data);
    if (msg.method === 'Network.requestWillBeSent') requests.push(msg.params.request.url);
    if (msg.id && pending.has(msg.id)) {
      const [resolve, reject] = pending.get(msg.id); pending.delete(msg.id);
      msg.error ? reject(new Error(msg.error.message)) : resolve(msg.result);
    }
  };
  const send = (method, params = {}) => new Promise((resolve, reject) => { const id = ++nextId; pending.set(id, [resolve, reject]); ws.send(JSON.stringify({ id, method, params })); });
  const evaluate = async expression => { const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }); if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails)); return result.result.value; };
  const screenshot = async name => { const metrics = await send('Page.getLayoutMetrics'); const size = metrics.cssContentSize; const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: 0, width: Math.ceil(size.width), height: Math.ceil(size.height), scale: 1 } }); fs.writeFileSync(path.join(dir, '..', name), Buffer.from(result.data, 'base64')); };
  await send('Page.enable'); await send('Runtime.enable'); await send('Network.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await send('Page.navigate', { url: pathToFileURL(path.join(dir, '../site/index.html')).href }); await delay(700);
  const initial = await evaluate(`({ title: document.title, options: document.querySelectorAll('#scenario option').length })`);
  if (initial.options !== 5) throw new Error('Expected five scenarios: ' + JSON.stringify(initial));
  const guards = await evaluate(`document.querySelector('#guard-cases').innerText`);
  for (const expected of ['Invalid reporters', 'Failed reproduction', 'Rollback ineligible', 'Negated code attribution']) {
    if (!guards.includes(expected)) throw new Error('Missing guard trace: ' + expected);
  }
  const negative = await evaluate(`[...document.querySelectorAll('#guard-cases .prov-box')].find(b => b.innerText.includes('Negative reporters')).innerText`);
  if (!/escalate/.test(negative) || !/reporter count is negative/.test(negative) || !/Approval: No rollback is awaiting approval/.test(negative)) throw new Error('Negative case not refused: ' + negative);
  const order = () => evaluate(`(() => { const r = s => document.querySelector(s).getBoundingClientRect(); return { leftX: r('.left').x, rightX: r('.right').x, selectorY: r('#scenario').y, decisionY: r('#verdict').y, mapY: r('#map').y, diagnosticsY: r('#boundary-grid').y }; })()`);
  const desktopOrder = await order();
  if (!(desktopOrder.leftX < desktopOrder.rightX)) throw new Error('Desktop columns changed: ' + JSON.stringify(desktopOrder));
  await evaluate(`document.querySelector('#scenario').value='0'; document.querySelector('#play').click()`);
  const text = await evaluate(`document.body.innerText + [...document.querySelectorAll('#scenario option')].map(o => o.text).join(' ')`);
  if (/confidence \d|\d% ·/i.test(text) || !text.includes('Policy score 98/100')) throw new Error('Score labelling wrong');
  const eligible = await evaluate(`document.querySelector('#verdict').innerText`);
  if (!eligible.includes('Approve rollback')) throw new Error('Approval absent: ' + eligible);
  await screenshot('desktop.png');
  await evaluate(`document.querySelector('#verdict .approve').click()`);
  const approved = await evaluate(`document.querySelector('#headline').innerText`);
  if (!approved.includes('Resolved')) throw new Error('Approval did not resolve: ' + approved);
  await evaluate(`document.querySelector('#reset').click(); document.querySelector('#scenario').value='3'; document.querySelector('#play').click(); [...document.querySelectorAll('#verdict .choice')].find(b => b.innerText.includes('v43')).click()`);
  const elimination = await evaluate(`document.querySelector('#verdict').innerText`);
  if (!elimination.includes('Approve rollback of v42')) throw new Error('Elimination did not nominate v42: ' + elimination);
  await evaluate(`document.querySelector('#verdict .approve').click()`);
  if (!(await evaluate(`document.querySelector('#headline').innerText`)).includes('Resolved')) throw new Error('Elimination path did not resolve');
  await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('#reset').click(); document.querySelector('#scenario').value='4'; document.querySelector('#play').click(); document.querySelector('#verdict .refuse-test').click()`);
  const denied = await evaluate(`({ text: document.querySelector('#verdict').innerText, width: document.documentElement.scrollWidth, viewport: innerWidth })`);
  if (!denied.text.includes('Policy gate refused rollback')) throw new Error('Refusal absent: ' + denied.text);
  if (denied.width > denied.viewport) throw new Error('Mobile overflow: ' + JSON.stringify(denied));
  const mobileOrder = await order();
  if (!(mobileOrder.selectorY < mobileOrder.decisionY && mobileOrder.decisionY < mobileOrder.mapY && mobileOrder.mapY < mobileOrder.diagnosticsY)) throw new Error('Mobile order wrong: ' + JSON.stringify(mobileOrder));
  await screenshot('mobile.png');
  await send('Emulation.setDeviceMetricsOverride', { width: 1440, height: 1000, deviceScaleFactor: 1, mobile: false });
  await delay(300);
  const restored = await order();
  if (!(restored.leftX < restored.rightX)) throw new Error('Desktop order not restored: ' + JSON.stringify(restored));
  const remote = requests.filter(url => /^https?:/i.test(url));
  if (remote.length) throw new Error('Unexpected remote requests: ' + remote.join(', '));
  console.log(JSON.stringify({ negative, desktopOrder, mobileOrder, restored, initial, approved, elimination: 'v43 then v42 resolved', denied, remoteRequests: remote.length }, null, 2));
} finally {
  ws?.close(); chrome.kill(); await delay(500); try { fs.rmSync(profile, { recursive: true, force: true }); } catch {}
}
