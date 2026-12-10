/**
 * Headless-Chrome integration test (no API key required).
 *   node tests/run-browser-tests.mjs
 * 1. Missing-key screen: index.html without js/config.js must show a clear error.
 * 2. Placeholder-key screen.
 * 3. Whole game flow against a fake google.maps (harness-stub.js + driver.mjs),
 *    with the browser speech voice, ElevenLabs OK, and ElevenLabs failing.
 */
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync, existsSync, copyFileSync, unlinkSync, renameSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const chrome = ['google-chrome', 'chromium', 'chromium-browser', 'chrome'].find((c) => spawnSync('which', [c]).status === 0);
if (!chrome) { console.log('No Chrome/Chromium found - skipping browser tests'); process.exit(0); }
import net from 'node:net';
const port = await new Promise((res) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => res(p)); }); });

// build harness.html from index.html so the DOM is always the real one
const html = readFileSync(path.join(root, 'index.html'), 'utf8')
  .replace('href="css/style.css"', 'href="../css/style.css"')
  .replace('<script src="js/config.js"></script>', '<script src="harness-stub.js"></script>')
  .replace('<script type="module" src="js/main.js"></script>', '<script type="module" src="../js/main.js"></script>\n  <script type="module" src="driver.mjs"></script>');
writeFileSync(path.join(root, 'tests', 'harness.html'), html);

const server = spawn('python3', ['-m', 'http.server', String(port), '--bind', '127.0.0.1'], { cwd: root, stdio: 'ignore' });
await new Promise((r) => setTimeout(r, 800));

function dump(url, budget = 90000) {
  const r = spawnSync(chrome, ['--headless=new', '--no-sandbox', '--disable-gpu', '--autoplay-policy=no-user-gesture-required',
    `--virtual-time-budget=${budget}`, '--window-size=1280,800', '--dump-dom', url], { encoding: 'utf8', timeout: 240000, maxBuffer: 1 << 28 });
  return r.stdout || '';
}
let failed = 0;
const ok = (name, cond, detail = '') => { console.log(`  ${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : ' - ' + detail}`); if (!cond) failed++; };

try {
  console.log('missing-key screens');
  // js/config.js is git-ignored; make sure we test the "no config" state without destroying the user's file
  const cfgPath = path.join(root, 'js', 'config.js');
  const hadConfig = existsSync(cfgPath);
  if (hadConfig) renameSync(cfgPath, cfgPath + '.bak');
  try {
    let dom = dump(`http://127.0.0.1:${port}/index.html`, 6000);
    ok('no config.js -> "API key missing" screen is visible', /Google Maps API key missing/.test(dom) && /id="screen-error"(?![^>]*hidden)/.test(dom), dom.slice(0, 200));
    ok('...with setup instructions', /config\.example\.js/.test(dom) && /GOOGLE_MAPS_API_KEY/.test(dom));
    ok('...and the game HUD / menu stay hidden', /id="hud"[^>]*hidden/.test(dom) && /id="screen-main"[^>]*hidden/.test(dom));
    writeFileSync(cfgPath, "window.TAXI_CONFIG = { GOOGLE_MAPS_API_KEY: 'YOUR_API_KEY_HERE' };\n");
    dom = dump(`http://127.0.0.1:${port}/index.html`, 6000);
    ok('placeholder key -> "API key not set" screen', /Google Maps API key not set/.test(dom), dom.slice(0, 200));
  } finally {
    if (existsSync(cfgPath)) unlinkSync(cfgPath);
    if (hadConfig) renameSync(cfgPath + '.bak', cfgPath);
  }

  for (const [label, qs] of [['browser voice', ''], ['ElevenLabs ok', '?eleven=ok'], ['ElevenLabs failing -> fallback', '?eleven=fail']]) {
    console.log(`full game flow (fake Google Maps), ${label}`);
    const dom = dump(`http://127.0.0.1:${port}/tests/harness.html${qs}`, 120000);
    const m = dom.match(/<pre id="result">([\s\S]*?)<\/pre>/);
    if (!m) { ok('harness produced a report', false, dom.slice(0, 300)); continue; }
    const report = JSON.parse(m[1].replace(/&quot;/g, '"').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
    for (const r of report.results) ok(r.name, r.ok, r.detail);
    console.log(`  -> ${report.total - report.failed}/${report.total} checks passed`);
  }
} finally {
  server.kill();
}
console.log(failed ? `\n${failed} browser check(s) failed` : '\nAll browser checks passed');
process.exit(failed ? 1 : 0);
