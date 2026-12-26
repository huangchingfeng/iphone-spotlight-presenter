(() => {
  'use strict';

  let currentTarget = 'lan';
  let latestStatus = null;

  const el = {
    tabs: Array.from(document.querySelectorAll('.tab')),
    tabHttps: document.getElementById('tabHttps'),
    tabTunnel: document.getElementById('tabTunnel'),
    qrImg: document.getElementById('qrImg'),
    pairUrl: document.getElementById('pairUrl'),
    targetNote: document.getElementById('targetNote'),
    phoneDot: document.getElementById('phoneDot'),
    phoneCount: document.getElementById('phoneCount'),
    overlayPill: document.getElementById('overlayPill'),
    overlayDesc: document.getElementById('overlayDesc'),
    accPill: document.getElementById('accPill'),
    scrPill: document.getElementById('scrPill'),
    screenDesc: document.getElementById('screenDesc'),
    btnCopyUrl: document.getElementById('btnCopyUrl'),
    btnOpenSelf: document.getElementById('btnOpenSelf'),
    btnTestSpot: document.getElementById('btnTestSpot'),
    btnTestClear: document.getElementById('btnTestClear'),
    btnNextScreen: document.getElementById('btnNextScreen'),
  };

  const TARGET_NOTES = {
    lan: '<strong>同 Wi-Fi 快速版 (HTTP)</strong>：零憑證警告、掃碼即用觸控板／翻頁／黑屏／倒數；若要使用隔空陀螺儀，請切換到「HTTPS 陀螺儀」或「企業跨網版」。',
    https: '<strong>同 Wi-Fi 陀螺儀版 (HTTPS)</strong>：自簽憑證，首次用 iPhone 打開會提示「不安全」，點「顯示詳細內容 → 參訪此網站」即可啟用隔空陀螺儀。',
    tunnel: '<strong>企業跨網版 (Cloudflare Tunnel)</strong>：合法受信任 HTTPS，免警告直接開陀螺儀，也能突破公司會議室 Wi-Fi AP 隔離（iPhone 走 5G 也能連）。',
  };

  function getActiveUrl() {
    if (!latestStatus || !latestStatus.urls) return '';
    if (currentTarget === 'https' && latestStatus.urls.lanHttps) return latestStatus.urls.lanHttps;
    if (currentTarget === 'tunnel' && latestStatus.urls.tunnel) return latestStatus.urls.tunnel;
    return latestStatus.urls.lanHttp;
  }

  function updateQrView() {
    el.tabs.forEach((t) => t.classList.toggle('active', t.dataset.target === currentTarget));
    el.qrImg.src = `/api/qr.svg?target=${encodeURIComponent(currentTarget)}&t=${Date.now()}`;
    el.targetNote.innerHTML = TARGET_NOTES[currentTarget] || TARGET_NOTES.lan;
    el.pairUrl.textContent = getActiveUrl() || '尚未就緒';
  }

  function setPill(node, ok, okText, warnText) {
    node.classList.toggle('ok', ok);
    node.classList.toggle('warn', !ok);
    node.textContent = ok ? okText : warnText;
  }

  async function refreshStatus() {
    try {
      const res = await fetch('/api/status', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      const prevTunnel = latestStatus?.urls?.tunnel || null;
      latestStatus = data;

      el.phoneCount.textContent = `已連線手機：${data.connectedPhones}`;
      el.phoneDot.classList.toggle('ok', data.connectedPhones > 0);
      el.phoneDot.classList.toggle('warn', data.connectedPhones === 0);

      setPill(el.overlayPill, data.overlayReady, '運行中', '未啟動');
      el.overlayDesc.textContent = data.overlayReady
        ? 'SpotlightOverlay 已就緒，可浮在全螢幕簡報上'
        : '請確認已執行 bash build.sh 並透過啟動檔開啟';

      setPill(el.accPill, Boolean(data.overlay?.accessibility), '已授權', '未授權');
      setPill(el.scrPill, Boolean(data.overlay?.screenRecording), '已授權', '未授權');

      const sc = data.overlay?.screenCount || 1;
      const cur = (data.overlay?.currentScreen || 0) + 1;
      el.screenDesc.textContent = sc > 1 ? `螢幕 ${cur} / ${sc}（外接投影機模式）` : '單螢幕模式 (1/1)';

      el.tabHttps.disabled = !data.urls?.lanHttps;
      el.tabTunnel.disabled = !data.urls?.tunnel;

      if (data.urls?.tunnel && !prevTunnel) {
        currentTarget = 'tunnel';
        updateQrView();
      } else {
        el.pairUrl.textContent = getActiveUrl() || '尚未就緒';
      }
    } catch {
      // ignore transient error
    }
  }

  async function sendTest(cmd) {
    try {
      await fetch('/api/test-command', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cmd),
      });
    } catch {
      // ignore
    }
  }

  el.tabs.forEach((tab) => {
    tab.addEventListener('click', () => {
      if (tab.disabled) return;
      currentTarget = tab.dataset.target || 'lan';
      updateQrView();
    });
  });

  el.btnCopyUrl.addEventListener('click', async () => {
    const url = getActiveUrl();
    if (!url) return;
    try {
      await navigator.clipboard.writeText(url);
      el.btnCopyUrl.textContent = '已複製網址 ✓';
      setTimeout(() => { el.btnCopyUrl.textContent = '複製配對網址'; }, 1600);
    } catch {
      el.pairUrl.textContent = url;
    }
  });

  el.btnOpenSelf.addEventListener('click', () => {
    if (!latestStatus?.token) return;
    window.open(`/?token=${encodeURIComponent(latestStatus.token)}`, '_blank', 'width=420,height=840');
  });

  el.btnTestSpot.addEventListener('click', async () => {
    await sendTest({ type: 'mode', mode: 'spotlight' });
    await sendTest({ type: 'size', size: 160 });
    await sendTest({ type: 'move', x: 0.5, y: 0.5 });
    await sendTest({ type: 'active', active: true });
    setTimeout(() => {
      sendTest({ type: 'active', active: false });
    }, 2000);
  });

  el.btnTestClear.addEventListener('click', () => {
    sendTest({ type: 'reset_all' });
  });

  el.btnNextScreen.addEventListener('click', () => {
    sendTest({ type: 'next_screen' });
    setTimeout(refreshStatus, 250);
  });

  // 即時 WebSocket 更新
  const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  function connectMonitor() {
    const ws = new WebSocket(`${wsProto}//${window.location.host}/ws?role=pair&token=local`);
    ws.addEventListener('message', () => refreshStatus());
    ws.addEventListener('close', () => setTimeout(connectMonitor, 2000));
  }

  refreshStatus().then(() => {
    updateQrView();
    connectMonitor();
  });
  setInterval(refreshStatus, 4000);
})();
