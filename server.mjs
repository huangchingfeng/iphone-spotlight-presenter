import http from 'node:http';
import https from 'node:https';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// MARK: - 參數解析

function parseArgs(argv) {
  const opts = {
    port: 8765,
    httpsPort: null,
    token: null,
    tunnel: false,
    noOverlay: false,
    openPair: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--port' && argv[i + 1]) {
      opts.port = Number(argv[++i]);
    } else if (arg === '--https-port' && argv[i + 1]) {
      opts.httpsPort = Number(argv[++i]);
    } else if (arg === '--token' && argv[i + 1]) {
      opts.token = String(argv[++i]).trim();
    } else if (arg === '--tunnel') {
      opts.tunnel = true;
    } else if (arg === '--no-overlay') {
      opts.noOverlay = true;
    } else if (arg === '--open-pair') {
      opts.openPair = true;
    }
  }
  if (!Number.isInteger(opts.port) || opts.port <= 0) opts.port = 8765;
  if (opts.httpsPort === null || !Number.isInteger(opts.httpsPort)) {
    opts.httpsPort = opts.port + 1;
  }
  if (!opts.token) {
    const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    const bytes = crypto.randomBytes(6);
    opts.token = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join('');
  }
  return opts;
}

const config = parseArgs(process.argv.slice(2));

// MARK: - 網路與路徑工具

function getLanIPs() {
  const interfaces = os.networkInterfaces();
  const preferred = [];
  const others = [];
  for (const [name, addrs] of Object.entries(interfaces)) {
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === 'IPv4' && !addr.internal) {
        if (name.startsWith('en')) preferred.push(addr.address);
        else others.push(addr.address);
      }
    }
  }
  return [...new Set([...preferred, ...others])];
}

const lanIPs = getLanIPs();
const primaryLanIP = lanIPs[0] || '127.0.0.1';

function isLocalhostRequest(req) {
  const raw = req.socket.remoteAddress || '';
  return raw === '127.0.0.1' || raw === '::1' || raw === '::ffff:127.0.0.1';
}

function findBinary(candidates) {
  for (const bin of candidates) {
    if (bin.startsWith('/')) {
      if (fs.existsSync(bin)) return bin;
    } else {
      const res = spawnSync('which', [bin], { encoding: 'utf8' });
      if (res.status === 0 && res.stdout.trim()) return res.stdout.trim();
    }
  }
  return null;
}

const OPENSSL_BIN = findBinary(['/opt/homebrew/bin/openssl', '/usr/bin/openssl', 'openssl']);
const QRENCODE_BIN = findBinary(['/opt/homebrew/bin/qrencode', 'qrencode']);
const CLOUDFLARED_BIN = findBinary(['/opt/homebrew/bin/cloudflared', '/usr/local/bin/cloudflared', 'cloudflared']);

// MARK: - 自簽 HTTPS 憑證 (.certs/)

function ensureSelfSignedCert() {
  const certDir = path.join(__dirname, '.certs');
  const keyPath = path.join(certDir, 'server.key');
  const certPath = path.join(certDir, 'server.crt');
  const ipMetaPath = path.join(certDir, 'ips.txt');
  const ipSignature = [...new Set(['127.0.0.1', ...lanIPs])].sort().join(',');

  if (
    fs.existsSync(keyPath) &&
    fs.existsSync(certPath) &&
    fs.existsSync(ipMetaPath) &&
    fs.readFileSync(ipMetaPath, 'utf8').trim() === ipSignature
  ) {
    return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
  }

  if (!OPENSSL_BIN) return null;
  fs.mkdirSync(certDir, { recursive: true });

  const sanEntries = ['DNS:localhost', 'IP:127.0.0.1', ...lanIPs.map((ip) => `IP:${ip}`)];
  const extPath = path.join(certDir, 'openssl.cnf');
  const cnf = `[req]
default_bits = 2048
prompt = no
default_md = sha256
x509_extensions = v3_req
distinguished_name = dn

[dn]
CN = SpotlightPresenter.local

[v3_req]
subjectAltName = ${sanEntries.join(',')}
basicConstraints = CA:FALSE
keyUsage = digitalSignature, keyEncipherment
extendedKeyUsage = serverAuth
`;
  fs.writeFileSync(extPath, cnf, 'utf8');

  const res = spawnSync(
    OPENSSL_BIN,
    [
      'req',
      '-x509',
      '-newkey',
      'rsa:2048',
      '-nodes',
      '-days',
      '365',
      '-keyout',
      keyPath,
      '-out',
      certPath,
      '-config',
      extPath,
    ],
    { stdio: 'pipe', encoding: 'utf8' }
  );

  if (res.status !== 0 || !fs.existsSync(keyPath) || !fs.existsSync(certPath)) {
    console.warn('⚠️ 無法產生自簽 HTTPS 憑證：', res.stderr?.trim() || '未知錯誤');
    return null;
  }

  fs.writeFileSync(ipMetaPath, ipSignature, 'utf8');
  return { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) };
}

// MARK: - QR Code 產生

function generateQrSvg(targetUrl) {
  if (QRENCODE_BIN) {
    const res = spawnSync(
      QRENCODE_BIN,
      ['-t', 'SVG', '-m', '2', '-s', '6', '--foreground=0B0F17', '--background=FFFFFF', '-o', '-', targetUrl],
      { encoding: 'utf8', maxBuffer: 2 * 1024 * 1024 }
    );
    if (res.status === 0 && res.stdout.includes('<svg')) {
      return res.stdout;
    }
  }

  // Python qrcode 備援
  const pyScript = [
    'import sys, io, qrcode, qrcode.image.svg',
    'url = sys.argv[1]',
    'img = qrcode.make(url, image_factory=qrcode.image.svg.SvgPathImage, border=2)',
    'buf = io.BytesIO()',
    'img.save(buf)',
    'sys.stdout.buffer.write(buf.getvalue())',
  ].join('; ');
  const pyRes = spawnSync('python3', ['-c', pyScript, targetUrl], {
    encoding: 'utf8',
    maxBuffer: 2 * 1024 * 1024,
  });
  if (pyRes.status === 0 && pyRes.stdout.includes('<svg')) {
    return pyRes.stdout;
  }

  // 極簡錯誤 SVG（避免 crash）
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 280 280"><rect width="280" height="280" fill="#fff"/><text x="140" y="135" text-anchor="middle" font-family="sans-serif" font-size="14" fill="#111">無法產生 QR Code</text><text x="140" y="160" text-anchor="middle" font-family="sans-serif" font-size="11" fill="#666">請直接複製下方網址</text></svg>`;
}

function printTerminalQr(targetUrl) {
  if (!QRENCODE_BIN) return;
  const res = spawnSync(QRENCODE_BIN, ['-t', 'ANSIUTF8', '-m', '1', targetUrl], {
    encoding: 'utf8',
  });
  if (res.status === 0 && res.stdout) {
    console.log(res.stdout);
  }
}

// MARK: - 系統狀態與浮層子程序

const state = {
  overlayReady: false,
  overlayRunning: false,
  overlay: {
    accessibility: false,
    screenRecording: false,
    screenCount: 1,
    currentScreen: 0,
    mode: 'spotlight',
    active: false,
    blackout: false,
    timerRunning: false,
    timerRemaining: 0,
    timerLarge: false,
  },
  httpsEnabled: false,
  tunnelUrl: null,
  tunnelStatus: config.tunnel ? 'starting' : 'disabled',
  lastCommandAt: null,
  lastKey: null,
};

let overlayProc = null;
let overlayStdoutBuf = '';
let cloudflaredProc = null;
let shuttingDown = false;

function getPairUrls() {
  const lanHttp = `http://${primaryLanIP}:${config.port}/?token=${encodeURIComponent(config.token)}`;
  const lanHttps = state.httpsEnabled
    ? `https://${primaryLanIP}:${config.httpsPort}/?token=${encodeURIComponent(config.token)}`
    : null;
  const tunnel = state.tunnelUrl
    ? `${state.tunnelUrl}/?token=${encodeURIComponent(config.token)}`
    : null;
  return { lanHttp, lanHttps, tunnel };
}

function sendToOverlay(cmd) {
  // 同步本地狀態（讓 --no-overlay 測試與配對頁都能即時反映）
  if (cmd && typeof cmd === 'object') {
    if (cmd.type === 'mode' && cmd.mode) state.overlay.mode = cmd.mode;
    if (cmd.type === 'active' && typeof cmd.active === 'boolean') state.overlay.active = cmd.active;
    if (cmd.type === 'blackout') {
      state.overlay.blackout = typeof cmd.enabled === 'boolean' ? cmd.enabled : !state.overlay.blackout;
    }
    if (cmd.type === 'timer') {
      if (cmd.action === 'stop' || cmd.seconds === 0) {
        state.overlay.timerRunning = false;
        state.overlay.timerRemaining = 0;
      } else if (cmd.action === 'toggle_large') {
        state.overlay.timerLarge = !state.overlay.timerLarge;
      } else if (typeof cmd.seconds === 'number' && cmd.seconds > 0) {
        state.overlay.timerRunning = true;
        state.overlay.timerRemaining = cmd.seconds;
        if (typeof cmd.large === 'boolean') state.overlay.timerLarge = cmd.large;
      }
    }
    if (cmd.type === 'reset_all') {
      state.overlay.active = false;
      state.overlay.blackout = false;
      state.overlay.timerRunning = false;
      state.overlay.timerRemaining = 0;
    }
    if (cmd.type === 'key' && cmd.key) {
      state.lastKey = { key: cmd.key, at: Date.now() };
    }
    state.lastCommandAt = Date.now();
  }

  if (overlayProc && overlayProc.stdin && !overlayProc.stdin.destroyed) {
    try {
      overlayProc.stdin.write(`${JSON.stringify(cmd)}\n`);
    } catch (err) {
      console.warn('⚠️ 無法寫入浮層指令：', err.message);
    }
  }
}

function startOverlayProcess() {
  if (config.noOverlay) {
    console.log('🧪 --no-overlay 模式：不啟動 Mac 浮層視窗');
    return;
  }
  const binaryPath = path.join(__dirname, 'build', 'SpotlightOverlay');
  if (!fs.existsSync(binaryPath)) {
    console.warn(`⚠️ 找不到浮層執行檔：${binaryPath}（請先執行 bash build.sh）`);
    return;
  }

  const pairPageUrl = `http://127.0.0.1:${config.port}/pair`;
  overlayProc = spawn(binaryPath, ['--pair-url', pairPageUrl], {
    stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, PAIR_URL: pairPageUrl },
  });
  state.overlayRunning = true;

  overlayProc.stdout.on('data', (chunk) => {
    overlayStdoutBuf += chunk.toString('utf8');
    let idx;
    while ((idx = overlayStdoutBuf.indexOf('\n')) !== -1) {
      const line = overlayStdoutBuf.slice(0, idx).trim();
      overlayStdoutBuf = overlayStdoutBuf.slice(idx + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        if (msg.event === 'ready') {
          state.overlayReady = true;
        }
        if (typeof msg.accessibility === 'boolean') state.overlay.accessibility = msg.accessibility;
        if (typeof msg.screenRecording === 'boolean') state.overlay.screenRecording = msg.screenRecording;
        if (typeof msg.screenCount === 'number') state.overlay.screenCount = msg.screenCount;
        if (typeof msg.currentScreen === 'number') state.overlay.currentScreen = msg.currentScreen;
        if (typeof msg.mode === 'string') state.overlay.mode = msg.mode;
        if (typeof msg.active === 'boolean') state.overlay.active = msg.active;
        if (typeof msg.blackout === 'boolean') state.overlay.blackout = msg.blackout;
        if (typeof msg.timerRunning === 'boolean') state.overlay.timerRunning = msg.timerRunning;
        if (typeof msg.timerRemaining === 'number') state.overlay.timerRemaining = msg.timerRemaining;
        if (typeof msg.timerLarge === 'boolean') state.overlay.timerLarge = msg.timerLarge;

        broadcastWs({
          event: msg.event || 'status',
          connectedPhones: wsClients.size,
          overlayReady: state.overlayReady,
          overlay: state.overlay,
          message: msg.message || null,
        });
      } catch {
        // 忽略非 JSON 行
      }
    }
  });

  overlayProc.stderr.on('data', (chunk) => {
    const text = chunk.toString('utf8').trim();
    if (text) console.warn('[Overlay]', text);
  });

  overlayProc.on('exit', (code, signal) => {
    state.overlayRunning = false;
    state.overlayReady = false;
    overlayProc = null;
    if (!shuttingDown) {
      console.log(`ℹ️ 浮層程式已結束 (code=${code}, signal=${signal})`);
    }
  });
}

function startCloudflaredTunnel() {
  if (!config.tunnel) return;
  if (!CLOUDFLARED_BIN) {
    state.tunnelStatus = 'unavailable';
    console.warn('⚠️ 找不到 cloudflared，無法啟動企業跨網隧道。請確認已安裝 cloudflared。');
    return;
  }

  console.log('🌐 正在啟動 Cloudflare 企業跨網 HTTPS 隧道...');
  // 隔離既有 ~/.cloudflared/config.yml，避免 quick tunnel 流量落入原有服務的 404 規則
  const cfHome = path.join(__dirname, '.certs', 'cf-home');
  fs.mkdirSync(cfHome, { recursive: true });
  cloudflaredProc = spawn(
    CLOUDFLARED_BIN,
    ['tunnel', '--no-autoupdate', '--config', '/dev/null', '--url', `http://127.0.0.1:${config.port}`],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, HOME: cfHome },
    }
  );

  const handleOutput = (chunk) => {
    const text = chunk.toString('utf8');
    const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (match && !state.tunnelUrl) {
      state.tunnelUrl = match[0];
      state.tunnelStatus = 'ready';
      const urls = getPairUrls();
      console.log(`\n✅ 企業跨網 HTTPS 隧道已就緒！`);
      console.log(`📱 iPhone 掃碼配對網址（免憑證警告、支援陀螺儀、5G 也能連）：\n   ${urls.tunnel}\n`);
      printTerminalQr(urls.tunnel);
      broadcastWs({
        event: 'tunnel_ready',
        tunnelUrl: state.tunnelUrl,
        tunnelStatus: state.tunnelStatus,
      });
    }
  };

  cloudflaredProc.stdout.on('data', handleOutput);
  cloudflaredProc.stderr.on('data', handleOutput);
  cloudflaredProc.on('exit', () => {
    if (!shuttingDown) {
      state.tunnelStatus = 'stopped';
    }
    cloudflaredProc = null;
  });
}

// MARK: - 純 Node RFC 6455 WebSocket 實作

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const wsClients = new Set();

function encodeWsFrame(payload, opcode = 0x1) {
  const data = Buffer.isBuffer(payload) ? payload : Buffer.from(String(payload), 'utf8');
  const len = data.length;
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x80 | opcode;
    header[1] = len;
  } else if (len < 65536) {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(len, 2);
  } else {
    header = Buffer.alloc(10);
    header[0] = 0x80 | opcode;
    header[1] = 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  return Buffer.concat([header, data]);
}

function sendWs(client, obj) {
  if (client.socket.destroyed) return;
  try {
    client.socket.write(encodeWsFrame(JSON.stringify(obj), 0x1));
  } catch {
    wsClients.delete(client);
  }
}

function broadcastWs(obj, excludeClient = null) {
  const frame = encodeWsFrame(JSON.stringify(obj), 0x1);
  for (const client of wsClients) {
    if (client === excludeClient || client.socket.destroyed) continue;
    try {
      client.socket.write(frame);
    } catch {
      wsClients.delete(client);
    }
  }
}

function handleUpgrade(req, socket) {
  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
    socket.destroy();
    return;
  }

  if (reqUrl.pathname !== '/ws') {
    socket.write('HTTP/1.1 404 Not Found\r\n\r\n');
    socket.destroy();
    return;
  }

  const providedToken = (reqUrl.searchParams.get('token') || '').trim();
  const isLocal = isLocalhostRequest(req);
  if (providedToken !== config.token && !(isLocal && providedToken === 'local')) {
    socket.write('HTTP/1.1 401 Unauthorized\r\nContent-Type: text/plain\r\n\r\nInvalid token');
    socket.destroy();
    return;
  }

  const key = req.headers['sec-websocket-key'];
  if (!key) {
    socket.write('HTTP/1.1 400 Bad Request\r\n\r\nMissing Sec-WebSocket-Key');
    socket.destroy();
    return;
  }

  const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
  const headers = [
    'HTTP/1.1 101 Switching Protocols',
    'Upgrade: websocket',
    'Connection: Upgrade',
    `Sec-WebSocket-Accept: ${accept}`,
    '',
    '',
  ];
  socket.write(headers.join('\r\n'));

  const client = {
    socket,
    role: reqUrl.searchParams.get('role') || 'phone',
    buffer: Buffer.alloc(0),
    fragments: [],
    fragmentOpcode: null,
  };
  wsClients.add(client);

  const countPhones = () => [...wsClients].filter((c) => c.role === 'phone').length;

  // 歡迎狀態同步
  sendWs(client, {
    event: 'welcome',
    connectedPhones: countPhones(),
    overlayReady: state.overlayReady,
    overlay: state.overlay,
  });

  if (client.role === 'phone') {
    broadcastWs(
      { event: 'clients', connectedPhones: countPhones() },
      client
    );
  }

  const processBuffer = () => {
    while (client.buffer.length >= 2) {
      const byte0 = client.buffer[0];
      const byte1 = client.buffer[1];
      const fin = (byte0 & 0x80) !== 0;
      const opcode = byte0 & 0x0f;
      const masked = (byte1 & 0x80) !== 0;
      let payloadLen = byte1 & 0x7f;
      let offset = 2;

      if (payloadLen === 126) {
        if (client.buffer.length < 4) return;
        payloadLen = client.buffer.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (client.buffer.length < 10) return;
        const bigLen = client.buffer.readBigUInt64BE(2);
        if (bigLen > 1024n * 1024n) {
          socket.destroy();
          return;
        }
        payloadLen = Number(bigLen);
        offset = 10;
      }

      const maskLen = masked ? 4 : 0;
      const totalFrameLen = offset + maskLen + payloadLen;
      if (client.buffer.length < totalFrameLen) return;

      let payload;
      if (masked) {
        const maskKey = client.buffer.subarray(offset, offset + 4);
        const raw = client.buffer.subarray(offset + 4, totalFrameLen);
        payload = Buffer.allocUnsafe(payloadLen);
        for (let i = 0; i < payloadLen; i += 1) {
          payload[i] = raw[i] ^ maskKey[i & 3];
        }
      } else {
        payload = Buffer.from(client.buffer.subarray(offset + 4, totalFrameLen));
      }

      client.buffer = client.buffer.subarray(totalFrameLen);

      if (opcode === 0x8) {
        // Close
        try {
          socket.write(encodeWsFrame(Buffer.alloc(0), 0x8));
        } catch {
          // ignore
        }
        socket.end();
        return;
      }
      if (opcode === 0x9) {
        // Ping -> Pong
        try {
          socket.write(encodeWsFrame(payload, 0xa));
        } catch {
          // ignore
        }
        continue;
      }
      if (opcode === 0xa) {
        // Pong
        continue;
      }

      if (opcode === 0x1 || opcode === 0x0) {
        if (opcode === 0x1) {
          client.fragments = [payload];
          client.fragmentOpcode = 0x1;
        } else {
          client.fragments.push(payload);
        }
        if (fin && client.fragmentOpcode === 0x1) {
          const fullText = Buffer.concat(client.fragments).toString('utf8');
          client.fragments = [];
          client.fragmentOpcode = null;
          handleWsMessage(client, fullText);
        }
      }
    }
  };

  socket.on('data', (chunk) => {
    client.buffer = Buffer.concat([client.buffer, chunk]);
    processBuffer();
  });

  const cleanup = () => {
    if (wsClients.delete(client) && client.role === 'phone') {
      broadcastWs({ event: 'clients', connectedPhones: countPhones() });
    }
  };
  socket.on('close', cleanup);
  socket.on('end', cleanup);
  socket.on('error', cleanup);
}

function handleWsMessage(client, text) {
  let msg;
  try {
    msg = JSON.parse(text);
  } catch {
    return;
  }
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'ping') {
    sendToOverlay({ type: 'ping' });
    sendWs(client, {
      event: 'pong',
      ts: Date.now(),
      overlayReady: state.overlayReady,
      overlay: state.overlay,
    });
    return;
  }

  sendToOverlay(msg);

  // 狀態型指令廣播給其他已連線裝置（手機 ↔ 配對頁同步）
  if (['mode', 'active', 'blackout', 'timer', 'reset_all', 'next_screen'].includes(msg.type)) {
    broadcastWs({
      event: 'status',
      connectedPhones: [...wsClients].filter((c) => c.role === 'phone').length,
      overlayReady: state.overlayReady,
      overlay: state.overlay,
    });
  }
}

// MARK: - HTTP / HTTPS 靜態檔案與 API 路由

const STATIC_FILES = {
  '/': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/index.html': { file: 'public/index.html', type: 'text/html; charset=utf-8' },
  '/app.js': { file: 'public/app.js', type: 'application/javascript; charset=utf-8' },
  '/pair': { file: 'public/pair.html', type: 'text/html; charset=utf-8', localOnly: true },
  '/pair.html': { file: 'public/pair.html', type: 'text/html; charset=utf-8', localOnly: true },
  '/pair.js': { file: 'public/pair.js', type: 'application/javascript; charset=utf-8', localOnly: true },
  '/manifest.json': { file: 'public/manifest.json', type: 'application/manifest+json; charset=utf-8' },
  '/assets/logo.svg': { file: 'assets/logo.svg', type: 'image/svg+xml' },
};

function sendJson(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function handleRequest(req, res) {
  let reqUrl;
  try {
    reqUrl = new URL(req.url || '/', `http://${req.headers.host || 'localhost'}`);
  } catch {
    res.writeHead(400);
    res.end('Bad Request');
    return;
  }

  const pathname = reqUrl.pathname;
  const local = isLocalhostRequest(req);

  // API: 系統狀態
  if (pathname === '/api/status' && req.method === 'GET') {
    const phoneCount = [...wsClients].filter((c) => c.role === 'phone').length;
    const payload = {
      connectedPhones: phoneCount,
      overlayReady: state.overlayReady,
      overlayRunning: state.overlayRunning,
      overlay: state.overlay,
      httpsEnabled: state.httpsEnabled,
      tunnelStatus: state.tunnelStatus,
      primaryLanIP,
      port: config.port,
      httpsPort: state.httpsEnabled ? config.httpsPort : null,
      lastCommandAt: state.lastCommandAt,
      lastKey: state.lastKey,
    };
    if (local) {
      payload.token = config.token;
      payload.urls = getPairUrls();
    }
    return sendJson(res, 200, payload);
  }

  // API: SVG QR Code（僅限 Mac 本機配對頁）
  if (pathname === '/api/qr.svg' && req.method === 'GET') {
    if (!local) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: localhost only');
      return;
    }
    const target = reqUrl.searchParams.get('target') || 'lan';
    const urls = getPairUrls();
    let chosen = urls.lanHttp;
    if (target === 'https' && urls.lanHttps) chosen = urls.lanHttps;
    else if (target === 'tunnel' && urls.tunnel) chosen = urls.tunnel;
    const svg = generateQrSvg(chosen);
    res.writeHead(200, {
      'Content-Type': 'image/svg+xml; charset=utf-8',
      'Cache-Control': 'no-store',
    });
    res.end(svg);
    return;
  }

  // API: Mac 本機測試按鈕
  if (pathname === '/api/test-command' && req.method === 'POST') {
    if (!local) {
      return sendJson(res, 403, { error: 'Forbidden: localhost only' });
    }
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString('utf8');
      if (body.length > 65536) req.destroy();
    });
    req.on('end', () => {
      try {
        const cmd = JSON.parse(body || '{}');
        if (!cmd || typeof cmd.type !== 'string') {
          return sendJson(res, 400, { error: 'Invalid command payload' });
        }
        sendToOverlay(cmd);
        broadcastWs({
          event: 'status',
          connectedPhones: [...wsClients].filter((c) => c.role === 'phone').length,
          overlayReady: state.overlayReady,
          overlay: state.overlay,
        });
        return sendJson(res, 200, { ok: true, overlay: state.overlay });
      } catch {
        return sendJson(res, 400, { error: 'Invalid JSON' });
      }
    });
    return;
  }

  // 靜態檔案
  const entry = STATIC_FILES[pathname];
  if (entry && (req.method === 'GET' || req.method === 'HEAD')) {
    if (entry.localOnly && !local) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Forbidden: pair page is only accessible on this Mac.');
      return;
    }
    const fullPath = path.join(__dirname, entry.file);
    if (!fs.existsSync(fullPath)) {
      res.writeHead(404);
      res.end('Not found');
      return;
    }
    const content = fs.readFileSync(fullPath);
    res.writeHead(200, {
      'Content-Type': entry.type,
      'Cache-Control': 'no-cache',
    });
    if (req.method === 'HEAD') res.end();
    else res.end(content);
    return;
  }

  res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
  res.end('Not Found');
}

// MARK: - 啟動伺服器與優雅關閉

const httpServer = http.createServer(handleRequest);
httpServer.on('upgrade', handleUpgrade);

let httpsServer = null;
const certMaterial = ensureSelfSignedCert();
if (certMaterial) {
  httpsServer = https.createServer(certMaterial, handleRequest);
  httpsServer.on('upgrade', handleUpgrade);
}

function shutdown() {
  if (shuttingDown) return;
  shuttingDown = true;
  console.log('\n🛑 正在關閉 iPhone 簡報聚光燈遙控器...');

  for (const client of wsClients) {
    try {
      client.socket.destroy();
    } catch {
      // ignore
    }
  }
  wsClients.clear();

  if (overlayProc) {
    try {
      overlayProc.stdin.end();
      overlayProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    overlayProc = null;
  }
  if (cloudflaredProc) {
    try {
      cloudflaredProc.kill('SIGTERM');
    } catch {
      // ignore
    }
    cloudflaredProc = null;
  }

  httpServer.close();
  if (httpsServer) httpsServer.close();
  setTimeout(() => process.exit(0), 150).unref();
}

process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
process.on('exit', () => {
  if (overlayProc) {
    try { overlayProc.kill('SIGTERM'); } catch { /* ignore */ }
  }
  if (cloudflaredProc) {
    try { cloudflaredProc.kill('SIGTERM'); } catch { /* ignore */ }
  }
});

httpServer.listen(config.port, '0.0.0.0', () => {
  startOverlayProcess();

  const onReady = () => {
    const urls = getPairUrls();
    console.log('\n🔦 iPhone 簡報聚光燈遙控器已啟動');
    console.log(`   Mac 配對頁：   http://127.0.0.1:${config.port}/pair`);
    console.log(`   配對 Token：   ${config.token}`);
    console.log(`   同 Wi-Fi 快速版 (HTTP)：  ${urls.lanHttp}`);
    if (urls.lanHttps) {
      console.log(`   同 Wi-Fi 陀螺儀版 (HTTPS)：${urls.lanHttps}`);
    }
    if (config.tunnel) {
      startCloudflaredTunnel();
    } else {
      console.log('\n掃描下方 QR Code（或直接在瀏覽器開 Mac 配對頁切換 HTTPS / 企業跨網版）：');
      printTerminalQr(urls.lanHttp);
    }

    if (config.openPair) {
      spawn('open', [`http://127.0.0.1:${config.port}/pair`], {
        stdio: 'ignore',
        detached: true,
      }).unref();
    }
  };

  if (httpsServer) {
    httpsServer.on('error', (err) => {
      console.warn(`⚠️ HTTPS 埠 ${config.httpsPort} 無法啟動（改以純 HTTP 執行）：${err.message}`);
      state.httpsEnabled = false;
      onReady();
    });
    httpsServer.listen(config.httpsPort, '0.0.0.0', () => {
      state.httpsEnabled = true;
      onReady();
    });
  } else {
    onReady();
  }
});
