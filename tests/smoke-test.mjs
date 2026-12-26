import assert from 'node:assert/strict';
import http from 'node:http';
import crypto from 'node:crypto';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const PORT = 18765;
const HTTPS_PORT = 18766;
const TOKEN = 'TEST42';

function wait(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

async function waitForServer(timeoutMs = 8000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/api/status`);
      if (res.ok) return;
    } catch {
      // retry
    }
    await wait(150);
  }
  throw new Error('Server did not start in time');
}

function encodeClientFrame(text) {
  const payload = Buffer.from(text, 'utf8');
  const len = payload.length;
  const maskKey = crypto.randomBytes(4);
  let header;
  if (len < 126) {
    header = Buffer.alloc(2);
    header[0] = 0x81;
    header[1] = 0x80 | len;
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(len, 2);
  }
  const masked = Buffer.allocUnsafe(len);
  for (let i = 0; i < len; i += 1) {
    masked[i] = payload[i] ^ maskKey[i & 3];
  }
  return Buffer.concat([header, maskKey, masked]);
}

function decodeServerFrames(buf) {
  const messages = [];
  let offset = 0;
  while (buf.length - offset >= 2) {
    const b1 = buf[offset + 1];
    let len = b1 & 0x7f;
    let headerLen = 2;
    if (len === 126) {
      if (buf.length - offset < 4) break;
      len = buf.readUInt16BE(offset + 2);
      headerLen = 4;
    }
    if (buf.length - offset < headerLen + len) break;
    const payload = buf.subarray(offset + headerLen, offset + headerLen + len).toString('utf8');
    messages.push(JSON.parse(payload));
    offset += headerLen + len;
  }
  return { messages, rest: buf.subarray(offset) };
}

function rawWsHandshake(wsPath) {
  return new Promise((resolve, reject) => {
    const key = crypto.randomBytes(16).toString('base64');
    const req = http.request({
      host: '127.0.0.1',
      port: PORT,
      path: wsPath,
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Key': key,
        'Sec-WebSocket-Version': '13',
      },
    });
    req.on('upgrade', (res, socket, head) => {
      resolve({ statusCode: res.statusCode, headers: res.headers, key, socket, head });
    });
    req.on('response', (res) => {
      res.resume();
      resolve({ statusCode: res.statusCode, socket: null, head: Buffer.alloc(0) });
    });
    req.on('error', reject);
    req.end();
  });
}

async function run() {
  // 1. Swift 自我測試
  const overlayBin = path.join(ROOT, 'build', 'SpotlightOverlay');
  const selfTest = spawnSync(overlayBin, ['--self-test'], { encoding: 'utf8' });
  assert.equal(selfTest.status, 0, `SpotlightOverlay --self-test failed: ${selfTest.stderr}`);
  const selfJson = JSON.parse(selfTest.stdout.trim());
  assert.equal(selfJson.event, 'self_test_ok');
  console.log('✅ 1/5 SpotlightOverlay --self-test 通過', selfJson);

  // 2. 啟動伺服器 (--no-overlay)
  const server = spawn(
    'node',
    ['server.mjs', '--no-overlay', '--port', String(PORT), '--https-port', String(HTTPS_PORT), '--token', TOKEN],
    { cwd: ROOT, stdio: ['ignore', 'pipe', 'pipe'] }
  );

  try {
    await waitForServer();
    console.log('✅ 2/5 Server 啟動成功');

    // 3. HTTP 路由檢查
    const routes = [
      '/',
      `/?token=${TOKEN}`,
      '/pair',
      '/app.js',
      '/pair.js',
      '/manifest.json',
      '/assets/logo.svg',
      '/api/status',
      '/api/qr.svg?target=lan',
      '/api/qr.svg?target=https',
    ];
    for (const r of routes) {
      const res = await fetch(`http://127.0.0.1:${PORT}${r}`);
      assert.equal(res.status, 200, `Route ${r} returned ${res.status}`);
      const text = await res.text();
      assert.ok(text.length > 20, `Route ${r} returned empty body`);
      if (r.startsWith('/api/qr.svg')) {
        assert.ok(text.includes('<svg'), `Route ${r} did not return valid SVG`);
      }
      if (r === '/api/status') {
        const status = JSON.parse(text);
        assert.equal(status.token, TOKEN);
        assert.ok(status.urls.lanHttp.includes(`token=${TOKEN}`));
      }
    }
    console.log('✅ 3/5 所有 HTTP 路由與 SVG QR Code 驗證通過');

    // 4. WebSocket token 安全性檢查
    const noToken = await rawWsHandshake('/ws?role=phone');
    assert.equal(noToken.statusCode, 401, 'Missing token should return 401');
    const badToken = await rawWsHandshake('/ws?role=phone&token=WRONG1');
    assert.equal(badToken.statusCode, 401, 'Wrong token should return 401');
    console.log('✅ 4/5 WebSocket Token 驗證阻擋測試通過 (401)');

    // 5. WebSocket 功能與狀態同步檢查
    const conn = await rawWsHandshake(`/ws?role=phone&token=${TOKEN}`);
    assert.equal(conn.statusCode, 101, 'Valid token should upgrade with 101');
    const expectedAccept = crypto
      .createHash('sha1')
      .update(conn.key + '258EAFA5-E914-47DA-95CA-C5AB0DC85B11')
      .digest('base64');
    assert.equal(
      conn.headers['sec-websocket-accept'],
      expectedAccept,
      'Sec-WebSocket-Accept must match RFC 6455 GUID'
    );
    let rxBuf = conn.head || Buffer.alloc(0);
    if (rxBuf.length >= 2) {
      assert.ok(
        !(rxBuf[0] === 0x0d && rxBuf[1] === 0x0a),
        'WebSocket stream must not start with extra CRLF bytes'
      );
    }
    const received = [];

    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('WS messages timed out')), 4000);
      const checkDone = () => {
        const hasWelcome = received.some((m) => m.event === 'welcome');
        const hasPong = received.some((m) => m.event === 'pong');
        const hasTimer = received.some((m) => m.overlay && m.overlay.timerRemaining === 180);
        const hasBlackout = received.some((m) => m.overlay && m.overlay.blackout === true);
        if (hasWelcome && hasPong && hasTimer && hasBlackout) {
          clearTimeout(timer);
          resolve();
        }
      };

      const consume = () => {
        const parsed = decodeServerFrames(rxBuf);
        rxBuf = parsed.rest;
        received.push(...parsed.messages);
        checkDone();
      };

      conn.socket.on('data', (chunk) => {
        rxBuf = Buffer.concat([rxBuf, chunk]);
        consume();
      });
      conn.socket.on('error', reject);
      consume();

      const cmds = [
        { type: 'mode', mode: 'squarelight' },
        { type: 'move', x: 0.42, y: 0.65 },
        { type: 'key', key: 'next' },
        { type: 'timer', seconds: 180, large: true },
        { type: 'blackout', enabled: true },
        { type: 'ping' },
      ];
      for (const cmd of cmds) {
        conn.socket.write(encodeClientFrame(JSON.stringify(cmd)));
      }
    });

    conn.socket.destroy();

    // 驗證 /api/test-command
    const testRes = await fetch(`http://127.0.0.1:${PORT}/api/test-command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'reset_all' }),
    });
    assert.equal(testRes.status, 200);
    const testJson = await testRes.json();
    assert.equal(testJson.ok, true);
    assert.equal(testJson.overlay.blackout, false);
    assert.equal(testJson.overlay.timerRunning, false);

    console.log(`✅ 5/5 WebSocket 指令轉發、狀態同步與 test-command 通過（收到 ${received.length} 則事件）`);
    console.log('🎉 全部冒煙測試通過！');
  } finally {
    server.kill('SIGTERM');
    await wait(300);
  }
}

run().catch((err) => {
  console.error('❌ 冒煙測試失敗：', err);
  process.exit(1);
});
