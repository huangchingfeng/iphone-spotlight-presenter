(() => {
  'use strict';

  // MARK: - Token 與 WebSocket 連線
  const params = new URLSearchParams(window.location.search);
  let token = params.get('token') || localStorage.getItem('spotlight_token') || '';
  if (params.get('token')) {
    localStorage.setItem('spotlight_token', token);
  }

  let ws = null;
  let reconnectTimer = null;
  let wakeLock = null;

  // MARK: - 狀態
  const state = {
    connected: false,
    pointerType: 'touch', // 'touch' | 'gyro'
    mode: 'spotlight',
    active: false,
    locked: false,
    blackout: false,
    x: 0.5,
    y: 0.5,
    radius: 140,
    zoom: 2.0,
    drawColor: '#F97316',
    screenCount: 1,
    currentScreen: 0,
    timerRemaining: 0,
    timerRunning: false,
    timerLarge: false,
    gyroReady: false,
    gyroSens: 'mid', // low | mid | high
    gyroBase: null,
    gyroSmoothX: 0.5,
    gyroSmoothY: 0.5,
    gyroHolding: false,
  };

  const SENS_RANGE = {
    low: { yaw: 34, pitch: 24 },
    mid: { yaw: 24, pitch: 17 },
    high: { yaw: 16, pitch: 12 },
  };

  const MODE_LABELS = {
    spotlight: '聚光燈',
    squarelight: '方框',
    magnify: '放大鏡',
    laser: '雷射筆',
    annotate: '螢幕畫筆',
  };

  // MARK: - DOM 元件
  const el = {
    connPill: document.getElementById('connPill'),
    connText: document.getElementById('connText'),
    btnTouchMode: document.getElementById('btnTouchMode'),
    btnGyroMode: document.getElementById('btnGyroMode'),
    btnRecenter: document.getElementById('btnRecenter'),
    btnSettings: document.getElementById('btnSettings'),
    modePills: Array.from(document.querySelectorAll('.mode-pill')),
    drawBar: document.getElementById('drawBar'),
    swatches: Array.from(document.querySelectorAll('.swatch')),
    btnDrawUndo: document.getElementById('btnDrawUndo'),
    btnDrawClear: document.getElementById('btnDrawClear'),
    touchPad: document.getElementById('touchPad'),
    padCursor: document.getElementById('padCursor'),
    padHintTitle: document.getElementById('padHintTitle'),
    padHintSub: document.getElementById('padHintSub'),
    btnLock: document.getElementById('btnLock'),
    sizeBadge: document.getElementById('sizeBadge'),
    btnBlackout: document.getElementById('btnBlackout'),
    btnTimer: document.getElementById('btnTimer'),
    btnSwitchApp: document.getElementById('btnSwitchApp'),
    btnClick: document.getElementById('btnClick'),
    btnScreen: document.getElementById('btnScreen'),
    screenLabel: document.getElementById('screenLabel'),
    btnPrev: document.getElementById('btnPrev'),
    btnNext: document.getElementById('btnNext'),
    toast: document.getElementById('toast'),
    timerSheet: document.getElementById('timerSheet'),
    btnCloseTimerSheet: document.getElementById('btnCloseTimerSheet'),
    btnTimerCenterToggle: document.getElementById('btnTimerCenterToggle'),
    timerBanner: document.getElementById('timerBanner'),
    timerBannerText: document.getElementById('timerBannerText'),
    btnTimerToggleLarge: document.getElementById('btnTimerToggleLarge'),
    btnTimerStopQuick: document.getElementById('btnTimerStopQuick'),
    settingsSheet: document.getElementById('settingsSheet'),
    btnCloseSettingsSheet: document.getElementById('btnCloseSettingsSheet'),
    radiusSlider: document.getElementById('radiusSlider'),
    radiusValue: document.getElementById('radiusValue'),
    zoomSlider: document.getElementById('zoomSlider'),
    zoomValue: document.getElementById('zoomValue'),
    gyroSensValue: document.getElementById('gyroSensValue'),
    sensButtons: Array.from(document.querySelectorAll('[data-sens]')),
    btnResetAll: document.getElementById('btnResetAll'),
  };

  let toastTimeout = null;
  function showToast(msg, ms = 2200) {
    el.toast.textContent = msg;
    el.toast.classList.add('show');
    clearTimeout(toastTimeout);
    toastTimeout = setTimeout(() => el.toast.classList.remove('show'), ms);
  }

  function clamp(v, min, max) {
    return Math.max(min, Math.min(max, v));
  }

  function send(payload) {
    if (!ws || ws.readyState !== WebSocket.OPEN) return false;
    ws.send(JSON.stringify(payload));
    return true;
  }

  // Android Chrome 支援短震動回饋；iOS Safari 會自動忽略
  function haptic(ms = 12) {
    try {
      if (navigator.vibrate) navigator.vibrate(ms);
    } catch {
      // ignore
    }
  }

  function formatTime(sec) {
    const s = Math.max(0, Math.floor(sec));
    const m = Math.floor(s / 60);
    const r = s % 60;
    return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
  }

  // MARK: - 防止簡報中熄屏
  async function requestWakeLock() {
    if (!('wakeLock' in navigator)) return;
    try {
      wakeLock = await navigator.wakeLock.request('screen');
    } catch {
      // iOS 舊版或低電量模式可能忽略
    }
  }
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      requestWakeLock();
      if (!ws || ws.readyState === WebSocket.CLOSED) connectWs();
    }
  });

  // MARK: - 連線邏輯
  function connectWs() {
    if (reconnectTimer) {
      clearTimeout(reconnectTimer);
      reconnectTimer = null;
    }
    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const url = `${proto}//${window.location.host}/ws?role=phone&token=${encodeURIComponent(token)}`;
    ws = new WebSocket(url);

    ws.addEventListener('open', () => {
      state.connected = true;
      updateConnUI();
      requestWakeLock();
      send({ type: 'ping' });
    });

    ws.addEventListener('message', (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.overlay) {
          syncOverlayState(msg.overlay);
        }
      } catch {
        // ignore
      }
    });

    ws.addEventListener('close', () => {
      state.connected = false;
      updateConnUI();
      reconnectTimer = setTimeout(connectWs, 1500);
    });

    ws.addEventListener('error', () => {
      state.connected = false;
      updateConnUI();
    });
  }

  function updateConnUI() {
    el.connPill.classList.toggle('connected', state.connected);
    el.connText.textContent = state.connected ? 'ON STAGE' : (token ? '重連中' : '請掃碼');
  }

  function syncOverlayState(ov) {
    if (typeof ov.blackout === 'boolean') {
      state.blackout = ov.blackout;
      el.btnBlackout.classList.toggle('on', state.blackout);
    }
    if (typeof ov.screenCount === 'number') state.screenCount = ov.screenCount;
    if (typeof ov.currentScreen === 'number') state.currentScreen = ov.currentScreen;
    if (state.screenCount > 1) {
      el.screenLabel.textContent = `螢幕 ${state.currentScreen + 1}/${state.screenCount}`;
    } else {
      el.screenLabel.textContent = '換螢幕';
    }
    if (typeof ov.timerRunning === 'boolean') state.timerRunning = ov.timerRunning;
    if (typeof ov.timerRemaining === 'number') state.timerRemaining = ov.timerRemaining;
    if (typeof ov.timerLarge === 'boolean') state.timerLarge = ov.timerLarge;

    const showTimer = state.timerRunning || state.timerRemaining > 0;
    el.timerBanner.classList.toggle('show', showTimer);
    el.btnTimer.classList.toggle('on', showTimer);
    if (showTimer) {
      el.timerBannerText.textContent = state.timerRemaining > 0
        ? formatTime(state.timerRemaining)
        : '時間到';
    }
  }

  // MARK: - UI 同步
  function updateModeUI() {
    el.modePills.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.mode === state.mode);
    });
    el.drawBar.classList.toggle('show', state.mode === 'annotate');
    updatePadHints();
    updateSizeBadge();
  }

  function updateSizeBadge() {
    if (state.mode === 'magnify') {
      el.sizeBadge.textContent = `倍率 ${state.zoom.toFixed(1)}x`;
    } else if (state.mode === 'laser') {
      el.sizeBadge.textContent = '雷射光暈';
    } else if (state.mode === 'annotate') {
      el.sizeBadge.textContent = '螢幕畫筆';
    } else {
      el.sizeBadge.textContent = `光圈 ${Math.round(state.radius)}pt`;
    }
  }

  function updatePadHints() {
    const label = MODE_LABELS[state.mode] || '聚光燈';
    if (state.mode === 'annotate') {
      el.padHintTitle.textContent = '按住直接在大螢幕上畫線';
      el.padHintSub.innerHTML = '放開即結束這一筆<br />可用上方「復原」或「清除」整理畫面';
    } else if (state.pointerType === 'gyro') {
      el.padHintTitle.textContent = `按住指向螢幕，移動手機控制${label}`;
      el.padHintSub.innerHTML = '放開自動熄滅｜偏移時按右上「歸中」重新校準<br />可隨時切換回「觸控板」手不會痠';
    } else {
      el.padHintTitle.textContent = `按住滑動，即時控制${label}`;
      el.padHintSub.innerHTML = '放開自動熄滅｜快點兩下切換常亮鎖定<br />雙指捏合／展開可調整大小與倍率';
    }
  }

  function updateCursorVisual() {
    el.padCursor.style.left = `${(state.x * 100).toFixed(2)}%`;
    el.padCursor.style.top = `${(state.y * 100).toFixed(2)}%`;
  }

  // MARK: - 模式與設定按鈕
  el.modePills.forEach((btn) => {
    btn.addEventListener('click', () => {
      const m = btn.dataset.mode;
      if (!m) return;
      state.mode = m;
      updateModeUI();
      haptic(10);
      send({ type: 'mode', mode: m });
      if (state.locked && m !== 'annotate') {
        send({ type: 'active', active: true });
      }
    });
  });

  el.swatches.forEach((sw) => {
    sw.addEventListener('click', () => {
      el.swatches.forEach((s) => s.classList.remove('active'));
      sw.classList.add('active');
      state.drawColor = sw.dataset.color || '#F97316';
    });
  });

  el.btnDrawUndo.addEventListener('click', () => {
    send({ type: 'draw_undo' });
    showToast('已復原上一筆', 1200);
  });

  el.btnDrawClear.addEventListener('click', () => {
    send({ type: 'draw_clear' });
    showToast('已清除所有筆畫', 1200);
  });

  function toggleLock(forceVal) {
    state.locked = typeof forceVal === 'boolean' ? forceVal : !state.locked;
    el.btnLock.classList.toggle('on', state.locked);
    el.btnLock.textContent = state.locked ? '常亮鎖定：開' : '常亮鎖定：關';
    el.touchPad.classList.toggle('locked', state.locked);
    if (state.mode !== 'annotate') {
      state.active = state.locked;
      send({ type: 'active', active: state.locked });
      if (state.locked) send({ type: 'move', x: state.x, y: state.y });
    }
    showToast(state.locked ? '已開啟常亮鎖定' : '已關閉常亮鎖定', 1300);
    haptic(18);
  }

  el.btnLock.addEventListener('click', (e) => {
    e.stopPropagation();
    toggleLock();
  });

  // MARK: - 隔空陀螺儀支援
  function shortestAngleDelta(current, base) {
    let diff = current - base;
    while (diff > 180) diff -= 360;
    while (diff < -180) diff += 360;
    return diff;
  }

  let lastGyroEvent = null;
  let lastGyroSendAt = 0;

  function onDeviceOrientation(e) {
    if (e.alpha === null && e.beta === null) return;
    lastGyroEvent = {
      alpha: typeof e.alpha === 'number' ? e.alpha : 0,
      beta: typeof e.beta === 'number' ? e.beta : 0,
    };

    if (state.pointerType !== 'gyro' || !state.gyroHolding) return;
    if (!state.gyroBase) {
      state.gyroBase = { ...lastGyroEvent };
      state.gyroSmoothX = state.x;
      state.gyroSmoothY = state.y;
    }

    const sens = SENS_RANGE[state.gyroSens] || SENS_RANGE.mid;
    const dYaw = shortestAngleDelta(lastGyroEvent.alpha, state.gyroBase.alpha);
    const dPitch = lastGyroEvent.beta - state.gyroBase.beta;

    // 向左轉手機時 alpha 增加，因此用負號對應螢幕 X 向左
    const targetX = clamp(0.5 - (dYaw / sens.yaw) * 0.5, 0.0, 1.0);
    const targetY = clamp(0.5 - (dPitch / sens.pitch) * 0.5, 0.0, 1.0);

    // EMA 平滑濾波減少手抖
    const alphaSmooth = 0.28;
    state.gyroSmoothX += (targetX - state.gyroSmoothX) * alphaSmooth;
    state.gyroSmoothY += (targetY - state.gyroSmoothY) * alphaSmooth;

    const now = performance.now();
    if (now - lastGyroSendAt < 16) return; // ~60Hz 節流
    lastGyroSendAt = now;

    state.x = state.gyroSmoothX;
    state.y = state.gyroSmoothY;
    updateCursorVisual();

    if (state.mode === 'annotate') {
      send({ type: 'draw_move', x: state.x, y: state.y });
    } else {
      send({ type: 'move', x: state.x, y: state.y });
    }
  }

  async function enableGyroMode() {
    if (!window.isSecureContext) {
      showToast('陀螺儀需要 HTTPS！請改掃「HTTPS」或「企業跨網版」QR Code', 3800);
      return;
    }
    if (typeof DeviceOrientationEvent === 'undefined') {
      showToast('此瀏覽器不支援陀螺儀感測器', 2600);
      return;
    }
    if (typeof DeviceOrientationEvent.requestPermission === 'function' && !state.gyroReady) {
      try {
        const res = await DeviceOrientationEvent.requestPermission();
        if (res !== 'granted') {
          showToast('未允許動作與方向權限，請改用觸控板', 2800);
          return;
        }
      } catch {
        showToast('陀螺儀授權失敗，請改用觸控板或確認為 HTTPS', 3000);
        return;
      }
    }
    if (!state.gyroReady) {
      window.addEventListener('deviceorientation', onDeviceOrientation, true);
      state.gyroReady = true;
    }
    state.pointerType = 'gyro';
    state.gyroBase = null;
    el.btnTouchMode.classList.remove('active');
    el.btnGyroMode.classList.add('active');
    updatePadHints();
    showToast('已切換為隔空陀螺儀，按住中央區指向螢幕即可', 2400);
  }

  el.btnTouchMode.addEventListener('click', () => {
    state.pointerType = 'touch';
    state.gyroHolding = false;
    el.btnTouchMode.classList.add('active');
    el.btnGyroMode.classList.remove('active');
    updatePadHints();
  });

  el.btnGyroMode.addEventListener('click', enableGyroMode);

  el.btnRecenter.addEventListener('click', () => {
    state.x = 0.5;
    state.y = 0.5;
    state.gyroSmoothX = 0.5;
    state.gyroSmoothY = 0.5;
    if (lastGyroEvent) state.gyroBase = { ...lastGyroEvent };
    else state.gyroBase = null;
    updateCursorVisual();
    send({ type: 'move', x: 0.5, y: 0.5 });
    showToast('已重新歸中', 1100);
  });

  // MARK: - 中央觸控板手勢（單指滑動 / 雙擊鎖定 / 雙指捏合縮放）
  const activeTouches = new Map();
  let lastMoveSendAt = 0;
  let lastTapAt = 0;
  let pinchStartDist = 0;
  let pinchStartRadius = 140;
  let pinchStartZoom = 2.0;
  let isPinching = false;
  let touchMoved = false;

  function pointDistance(p1, p2) {
    return Math.hypot(p1.clientX - p2.clientX, p1.clientY - p2.clientY);
  }

  function updateCoordsFromTouch(touch) {
    const rect = el.touchPad.getBoundingClientRect();
    state.x = clamp((touch.clientX - rect.left) / rect.width, 0.0, 1.0);
    state.y = clamp((touch.clientY - rect.top) / rect.height, 0.0, 1.0);
    updateCursorVisual();
  }

  el.touchPad.addEventListener('touchstart', (e) => {
    if (e.target.closest('#btnLock')) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      activeTouches.set(t.identifier, t);
    }

    if (activeTouches.size >= 2) {
      isPinching = true;
      const pts = Array.from(activeTouches.values());
      pinchStartDist = Math.max(10, pointDistance(pts[0], pts[1]));
      pinchStartRadius = state.radius;
      pinchStartZoom = state.zoom;
      return;
    }

    isPinching = false;
    touchMoved = false;
    const t = e.changedTouches[0];
    el.touchPad.classList.add('active');

    if (state.pointerType === 'gyro') {
      state.gyroHolding = true;
      state.gyroBase = lastGyroEvent ? { ...lastGyroEvent } : null;
      state.gyroSmoothX = state.x;
      state.gyroSmoothY = state.y;
      if (state.mode === 'annotate') {
        send({ type: 'draw_start', x: state.x, y: state.y, color: state.drawColor });
      } else {
        state.active = true;
        send({ type: 'active', active: true });
        send({ type: 'move', x: state.x, y: state.y });
      }
    } else {
      updateCoordsFromTouch(t);
      if (state.mode === 'annotate') {
        send({ type: 'draw_start', x: state.x, y: state.y, color: state.drawColor });
      } else {
        state.active = true;
        send({ type: 'active', active: true });
        send({ type: 'move', x: state.x, y: state.y });
      }
    }
  }, { passive: false });

  el.touchPad.addEventListener('touchmove', (e) => {
    if (e.target.closest('#btnLock')) return;
    e.preventDefault();
    for (const t of e.changedTouches) {
      activeTouches.set(t.identifier, t);
    }

    if (activeTouches.size >= 2) {
      isPinching = true;
      const pts = Array.from(activeTouches.values());
      const dist = pointDistance(pts[0], pts[1]);
      const ratio = dist / pinchStartDist;
      const now = performance.now();
      if (now - lastMoveSendAt < 20) return;
      lastMoveSendAt = now;

      if (state.mode === 'magnify') {
        state.zoom = clamp(Math.round(pinchStartZoom * ratio * 10) / 10, 1.5, 3.0);
        el.zoomSlider.value = String(state.zoom);
        el.zoomValue.textContent = `${state.zoom.toFixed(1)}x`;
        updateSizeBadge();
        send({ type: 'zoom', zoom: state.zoom });
      } else {
        state.radius = clamp(Math.round((pinchStartRadius * ratio) / 5) * 5, 60, 320);
        el.radiusSlider.value = String(state.radius);
        el.radiusValue.textContent = `${Math.round(state.radius)} pt`;
        updateSizeBadge();
        send({ type: 'size', size: state.radius });
      }
      return;
    }

    if (isPinching || state.pointerType === 'gyro') return;

    touchMoved = true;
    const t = e.changedTouches[0];
    updateCoordsFromTouch(t);

    const now = performance.now();
    if (now - lastMoveSendAt < 16) return;
    lastMoveSendAt = now;

    if (state.mode === 'annotate') {
      send({ type: 'draw_move', x: state.x, y: state.y });
    } else {
      send({ type: 'move', x: state.x, y: state.y });
    }
  }, { passive: false });

  function handleTouchEnd(e) {
    if (e.target.closest('#btnLock')) return;
    for (const t of e.changedTouches) {
      activeTouches.delete(t.identifier);
    }

    if (activeTouches.size > 0) return;

    el.touchPad.classList.remove('active');
    state.gyroHolding = false;

    if (state.mode === 'annotate') {
      send({ type: 'draw_end' });
    } else {
      if (!isPinching && !touchMoved && state.pointerType === 'touch') {
        const now = Date.now();
        if (now - lastTapAt < 290) {
          toggleLock();
          lastTapAt = 0;
          return;
        }
        lastTapAt = now;
      }
      if (!state.locked) {
        state.active = false;
        send({ type: 'active', active: false });
      }
    }
    isPinching = false;
  }

  el.touchPad.addEventListener('touchend', handleTouchEnd, { passive: false });
  el.touchPad.addEventListener('touchcancel', handleTouchEnd, { passive: false });

  // 滑鼠備援（方便在 Mac 瀏覽器直接預覽操控）
  let mouseDown = false;
  el.touchPad.addEventListener('mousedown', (e) => {
    if (e.target.closest('#btnLock')) return;
    mouseDown = true;
    el.touchPad.classList.add('active');
    const rect = el.touchPad.getBoundingClientRect();
    state.x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    state.y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    updateCursorVisual();
    if (state.mode === 'annotate') {
      send({ type: 'draw_start', x: state.x, y: state.y, color: state.drawColor });
    } else {
      state.active = true;
      send({ type: 'active', active: true });
      send({ type: 'move', x: state.x, y: state.y });
    }
  });
  window.addEventListener('mousemove', (e) => {
    if (!mouseDown) return;
    const rect = el.touchPad.getBoundingClientRect();
    state.x = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    state.y = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    updateCursorVisual();
    if (state.mode === 'annotate') send({ type: 'draw_move', x: state.x, y: state.y });
    else send({ type: 'move', x: state.x, y: state.y });
  });
  window.addEventListener('mouseup', () => {
    if (!mouseDown) return;
    mouseDown = false;
    el.touchPad.classList.remove('active');
    if (state.mode === 'annotate') send({ type: 'draw_end' });
    else if (!state.locked) {
      state.active = false;
      send({ type: 'active', active: false });
    }
  });

  // MARK: - 教學外掛按鈕
  el.btnBlackout.addEventListener('click', () => {
    state.blackout = !state.blackout;
    el.btnBlackout.classList.toggle('on', state.blackout);
    haptic(20);
    send({ type: 'blackout', enabled: state.blackout });
  });

  el.btnTimer.addEventListener('click', () => {
    el.timerSheet.classList.add('show');
  });
  el.btnCloseTimerSheet.addEventListener('click', () => {
    el.timerSheet.classList.remove('show');
  });
  el.timerSheet.addEventListener('click', (e) => {
    if (e.target === el.timerSheet) el.timerSheet.classList.remove('show');
  });
  el.timerSheet.querySelectorAll('[data-seconds]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const secs = Number(btn.dataset.seconds || 0);
      if (secs === 0) {
        send({ type: 'timer', action: 'stop', seconds: 0 });
        showToast('已清除倒數計時', 1200);
      } else {
        send({ type: 'timer', seconds: secs, large: state.timerLarge });
        showToast(`開始倒數 ${Math.round(secs / 60)} 分鐘`, 1400);
      }
      el.timerSheet.classList.remove('show');
    });
  });

  el.btnTimerCenterToggle.addEventListener('click', () => {
    state.timerLarge = !state.timerLarge;
    send({ type: 'timer', action: 'toggle_large' });
    showToast(state.timerLarge ? '已切換：大字置中' : '已切換：右上角小卡', 1300);
  });
  el.btnTimerToggleLarge.addEventListener('click', () => {
    state.timerLarge = !state.timerLarge;
    send({ type: 'timer', action: 'toggle_large' });
  });
  el.btnTimerStopQuick.addEventListener('click', () => {
    send({ type: 'timer', action: 'stop', seconds: 0 });
  });

  el.btnSwitchApp.addEventListener('click', () => {
    send({ type: 'key', key: 'switch_app' });
  });

  el.btnClick.addEventListener('click', () => {
    send({ type: 'click', x: state.x, y: state.y });
    showToast('已點擊目前光點位置', 1100);
  });

  el.btnScreen.addEventListener('click', () => {
    send({ type: 'next_screen' });
  });

  // MARK: - 翻頁按鈕
  el.btnPrev.addEventListener('click', () => {
    if (!send({ type: 'key', key: 'prev' })) {
      showToast('尚未連線到 Mac', 1600);
      return;
    }
    haptic(14);
    showToast('◀ 上一頁', 700);
  });
  el.btnNext.addEventListener('click', () => {
    if (!send({ type: 'key', key: 'next' })) {
      showToast('尚未連線到 Mac', 1600);
      return;
    }
    haptic(16);
    showToast('下一頁 ▶', 700);
  });

  // MARK: - 設定抽屜
  el.btnSettings.addEventListener('click', () => {
    el.settingsSheet.classList.add('show');
  });
  el.btnCloseSettingsSheet.addEventListener('click', () => {
    el.settingsSheet.classList.remove('show');
  });
  el.settingsSheet.addEventListener('click', (e) => {
    if (e.target === el.settingsSheet) el.settingsSheet.classList.remove('show');
  });

  el.radiusSlider.addEventListener('input', () => {
    state.radius = Number(el.radiusSlider.value);
    el.radiusValue.textContent = `${state.radius} pt`;
    updateSizeBadge();
    send({ type: 'size', size: state.radius });
  });

  el.zoomSlider.addEventListener('input', () => {
    state.zoom = Number(el.zoomSlider.value);
    el.zoomValue.textContent = `${state.zoom.toFixed(1)}x`;
    updateSizeBadge();
    send({ type: 'zoom', zoom: state.zoom });
  });

  el.sensButtons.forEach((btn) => {
    btn.addEventListener('click', () => {
      state.gyroSens = btn.dataset.sens || 'mid';
      el.sensButtons.forEach((b) => b.classList.toggle('active', b === btn));
      el.gyroSensValue.textContent = state.gyroSens === 'low' ? '低' : (state.gyroSens === 'high' ? '高' : '中');
    });
  });

  el.btnResetAll.addEventListener('click', () => {
    state.locked = false;
    state.active = false;
    state.blackout = false;
    el.btnLock.classList.remove('on');
    el.btnLock.textContent = '常亮鎖定：關';
    el.touchPad.classList.remove('locked');
    el.btnBlackout.classList.remove('on');
    send({ type: 'reset_all' });
    el.settingsSheet.classList.remove('show');
    showToast('已清除 Mac 所有特效與畫筆', 1400);
  });

  // 啟動
  updateModeUI();
  updateCursorVisual();
  updateConnUI();
  connectWs();
})();
