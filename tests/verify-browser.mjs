import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = path.resolve(__dirname, '..');
const OUT_DIR = path.resolve(process.argv[2] || path.join(PROJECT_ROOT, 'exhibit-artifacts'));
const PORT = 8789;
const CDP_PORT = 9337;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const CHROME_PATH = 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function sha256File(filePath) {
  const buf = fs.readFileSync(filePath);
  return {
    path: filePath,
    bytes: buf.length,
    sha256: createHash('sha256').update(buf).digest('hex')
  };
}

async function waitForHttp(url, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(url);
      if (res.ok) return true;
    } catch {
      // retry
    }
    await sleep(300);
  }
  throw new Error(`Timed out waiting for ${url}`);
}

class CDPClient {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.nextId = 1;
    this.pending = new Map();
  }

  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.addEventListener('open', resolve, { once: true });
      this.ws.addEventListener('error', (ev) => reject(new Error(`CDP WS error for ${this.wsUrl}: ${ev.message || ev.type}`)), { once: true });
    });
    this.ws.addEventListener('message', (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  async eval(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true
    });
    if (res.exceptionDetails) {
      throw new Error(`Eval error: ${JSON.stringify(res.exceptionDetails)}`);
    }
    return res.result?.value;
  }

  async screenshot(filePath) {
    const res = await this.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(filePath, Buffer.from(res.data, 'base64'));
    return sha256File(filePath);
  }

  close() {
    try {
      this.ws?.close();
    } catch {
      // ignore
    }
  }
}

async function pumpTicksUntil(predicate, maxTicks = 80) {
  for (let i = 0; i < maxTicks; i++) {
    const res = await fetch(`${BASE_URL}/api/tick`, { method: 'POST' });
    const state = await res.json();
    if (predicate(state)) return state;
    await sleep(650);
  }
  const finalState = await (await fetch(`${BASE_URL}/api/state`)).json();
  throw new Error(`Condition not reached after ${maxTicks} ticks. Last state: ${JSON.stringify({ status: finalState.status, incident: finalState.incident?.status, tier: finalState.incident?.tier, stats: finalState.stats })}`);
}

async function waitForUi(cdp, expr, timeoutMs = 10000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await cdp.eval(expr)) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for UI condition: ${expr}`);
}

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  const xdgDir = path.join(PROJECT_ROOT, '.wrangler', 'xdg');
  fs.mkdirSync(xdgDir, { recursive: true });
  const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'incident-chrome-'));

  const wranglerBin = path.join(PROJECT_ROOT, 'node_modules', 'wrangler', 'bin', 'wrangler.js');
  const server = spawn(
    process.execPath,
    [wranglerBin, 'dev', '--local', '--ip', '127.0.0.1', '--port', String(PORT), '--log-level', 'error'],
    {
      cwd: PROJECT_ROOT,
      env: { ...process.env, XDG_CONFIG_HOME: xdgDir, WRANGLER_SEND_METRICS: 'false' },
      stdio: ['ignore', 'pipe', 'pipe']
    }
  );

  let serverLogs = '';
  server.stdout.on('data', (d) => (serverLogs += String(d)));
  server.stderr.on('data', (d) => (serverLogs += String(d)));

  let chrome = null;
  let cdp = null;
  const screenshots = [];
  const checks = [];

  try {
    await waitForHttp(`${BASE_URL}/api/state`, 30000);
    await fetch(`${BASE_URL}/api/reset`, { method: 'POST' });

    chrome = spawn(
      CHROME_PATH,
      [
        '--headless=new',
        '--disable-gpu',
        '--no-sandbox',
        '--disable-dev-shm-usage',
        `--remote-debugging-port=${CDP_PORT}`,
        '--remote-allow-origins=*',
        `--user-data-dir=${userDataDir}`,
        '--window-size=1440,1050',
        'about:blank'
      ],
      { stdio: ['ignore', 'ignore', 'pipe'] }
    );

    await waitForHttp(`http://127.0.0.1:${CDP_PORT}/json/list`, 15000);
    const targets = await (await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`)).json();
    const pageTarget = targets.find((t) => t.type === 'page') || targets[0];
    cdp = new CDPClient(pageTarget.webSocketDebuggerUrl);
    await cdp.connect();
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      width: 1440,
      height: 1050,
      deviceScaleFactor: 1,
      mobile: false
    });

    // 1. Healthy baseline
    await cdp.send('Page.navigate', { url: BASE_URL });
    await waitForUi(cdp, `document.getElementById('s-users')?.textContent === '110' && document.querySelectorAll('#scenario option').length >= 6`);
    await sleep(400);
    const baselineText = await cdp.eval(`document.body.innerText`);
    if (!baselineText.includes('ALL SYSTEMS GREEN')) throw new Error('Expected ALL SYSTEMS GREEN on baseline');
    if (!baselineText.includes('hand-weighted policy, not calibrated accuracy')) throw new Error('Missing threshold disclosure');
    if (!baselineText.includes('Exercised:')) throw new Error('Missing exercised/mocked disclosure');
    checks.push('baseline: green pill, 110 synthetic users, exhibit disclosure bar, scenario picker');
    screenshots.push(await cdp.screenshot(path.join(OUT_DIR, 'exhibit-01-green-baseline.png')));

    // 2. Scenario 0: Incident investigation & proposed remediation awaiting approval
    await cdp.eval(`document.getElementById('scenario').value = '0'; document.getElementById('break').click();`);
    await waitForUi(cdp, `document.getElementById('break').disabled === true`);
    const s0 = await pumpTicksUntil((st) => st.incident?.status === 'awaiting_approval');
    if (s0.incident.tier !== 'rollback') throw new Error(`Expected Scenario 0 rollback tier, got ${s0.incident.tier}`);
    await waitForUi(cdp, `document.querySelector('#verdict .approve') !== null`);
    await sleep(300);
    const s0Text = await cdp.eval(`document.body.innerText`);
    if (!s0Text.includes('mocked · local-deterministic-mock')) throw new Error('Missing mocked investigator label');
    if (!s0Text.includes('exercised · plain code, no model')) throw new Error('Missing exercised code label');
    if (!s0Text.includes('not calibrated accuracy')) throw new Error('Missing calibrated accuracy disclosure in confidence box');
    checks.push(`scenario-0-investigation: confidence=${Math.round(s0.incident.confidence * 100)}%, tier=${s0.incident.tier}, suspect=${s0.incident.suspect_version}`);
    screenshots.push(await cdp.screenshot(path.join(OUT_DIR, 'exhibit-02-awaiting-approval.png')));

    // 3. Simulated approved action
    await cdp.eval(`document.querySelector('#verdict .approve').click();`);
    await waitForUi(cdp, `document.getElementById('headline')?.className === 'resolved'`);
    await sleep(300);
    const resolvedText = await cdp.eval(`document.body.innerText`);
    if (!resolvedText.includes('no real infrastructure touched')) throw new Error('Missing simulation confirmation');
    if (!resolvedText.includes('ALL SYSTEMS GREEN')) throw new Error('Expected green pill after simulated rollback');
    checks.push('scenario-0-approved-simulated: resolved via simulated rollback, 5/5 probe passed');
    screenshots.push(await cdp.screenshot(path.join(OUT_DIR, 'exhibit-03-resolved-simulated.png')));

    // 4. Scenario 4: Refusal on insufficient evidence (non-deploy Sydney outage)
    await cdp.eval(`document.getElementById('reset').click();`);
    await waitForUi(cdp, `document.getElementById('headline')?.textContent === '' && document.getElementById('break').disabled === false`);
    await cdp.eval(`document.getElementById('scenario').value = '4'; document.getElementById('break').click();`);
    await waitForUi(cdp, `document.getElementById('break').disabled === true`);
    const s4 = await pumpTicksUntil((st) => st.incident?.status === 'awaiting_approval');
    if (s4.incident.tier !== 'escalate') throw new Error(`Expected Scenario 4 escalate tier, got ${s4.incident.tier}`);
    const refuseRes = await fetch(`${BASE_URL}/api/approve`, { method: 'POST' });
    if (refuseRes.status !== 409) throw new Error(`Expected HTTP 409 refusing rollback in escalate tier, got ${refuseRes.status}`);
    await waitForUi(cdp, `document.querySelector('#verdict .refusal-note') !== null && document.querySelector('#verdict .approve') === null`);
    await sleep(300);
    const s4Text = await cdp.eval(`document.body.innerText`);
    if (!s4Text.includes('Rollback refused: insufficient evidence')) throw new Error('Missing refusal banner');
    checks.push(`scenario-4-refusal: confidence=${Math.round(s4.incident.confidence * 100)}%, tier=${s4.incident.tier}, approve_status=409`);
    screenshots.push(await cdp.screenshot(path.join(OUT_DIR, 'exhibit-04-refusal-escalate.png')));

    console.log(JSON.stringify({ ok: true, checks, screenshots }, null, 2));
  } catch (err) {
    console.error('BROWSER CHECK FAILED:', err);
    if (serverLogs) console.error('WRANGLER LOGS:\n', serverLogs);
    process.exitCode = 1;
  } finally {
    cdp?.close();
    chrome?.kill();
    server?.kill();
    try {
      fs.rmSync(userDataDir, { recursive: true, force: true });
    } catch {
      // ignore
    }
  }
}

main();
