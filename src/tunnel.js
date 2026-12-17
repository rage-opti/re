// Optional Cloudflare Tunnel. If TUNNEL_TOKEN is set in .env, downloads the official cloudflared
// binary (once) and keeps it running, so the API is reachable at your Cloudflare hostname even
// when the host doesn't allow incoming connections. Nothing is opened inbound.
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const DIR = process.env.DATA_DIR || path.join(__dirname, '..', 'data');

async function download(dest) {
  if (process.platform !== 'linux' && process.platform !== 'win32') throw new Error('unsupported platform ' + process.platform);
  const arch = { x64: 'amd64', arm64: 'arm64', arm: 'arm', ia32: '386' }[process.arch];
  if (!arch) throw new Error('unsupported CPU ' + process.arch);
  const file = process.platform === 'win32' ? `cloudflared-windows-${arch}.exe` : `cloudflared-linux-${arch}`;
  const url = `https://github.com/cloudflare/cloudflared/releases/latest/download/${file}`;
  console.log('[tunnel] downloading cloudflared...');
  const r = await fetch(url, { redirect: 'follow' });
  if (!r.ok) throw new Error(`download failed (HTTP ${r.status})`);
  const tmp = dest + '.part';
  fs.writeFileSync(tmp, Buffer.from(await r.arrayBuffer()));
  fs.chmodSync(tmp, 0o755);
  fs.renameSync(tmp, dest);
}

function startTunnel() {
  const token = (process.env.TUNNEL_TOKEN || '').trim();
  if (!token) return;
  const bin = path.join(DIR, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared');
  let delay = 5000;
  const run = async () => {
    try {
      if (!fs.existsSync(bin)) await download(bin);
    } catch (e) {
      console.error('[tunnel] could not get cloudflared:', e.message, '- retrying in 60s');
      return setTimeout(run, 60000);
    }
    // the token goes in through the environment, so it never shows up in process lists or logs
    const p = spawn(bin, ['tunnel', '--no-autoupdate', 'run'], { env: { ...process.env, TUNNEL_TOKEN: token }, stdio: ['ignore', 'pipe', 'pipe'] });
    const started = Date.now();
    const log = (b) => String(b).split('\n').forEach((l) => {
      if (/Registered tunnel connection/i.test(l)) console.log('[tunnel] connected to Cloudflare');
      else if (/\bERR\b|error/i.test(l) && !/context canceled/i.test(l)) console.log('[tunnel]', l.replace(/^\S+\s+/, '').slice(0, 200));
    });
    p.stdout.on('data', log); p.stderr.on('data', log);
    p.on('exit', (code) => {
      if (Date.now() - started > 60000) delay = 5000; else delay = Math.min(delay * 2, 300000);
      console.log(`[tunnel] stopped (code ${code}) - restarting in ${Math.round(delay / 1000)}s`);
      setTimeout(run, delay);
    });
    process.once('exit', () => { try { p.kill(); } catch (e) {} });
  };
  run();
}

module.exports = { startTunnel };
