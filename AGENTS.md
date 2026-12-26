# AGENTS.md — AI Agent 自動安裝與維護指南

本專案是 **iPhone / Android 簡報聚光燈遙控器（Mac 版）**，讓講師免費使用手機操控 Mac 簡報浮層（聚光燈、方框、放大鏡、雷射、畫筆、黑屏、實作倒數、翻頁、點擊、多螢幕切換）。

## 專案資訊
- **名稱**：`iphone-spotlight-presenter`
- **描述**：零 npm 依賴、免 API Key、免 Xcode 的 Mac 簡報聚光燈浮層＋手機 PWA 遙控器（iPhone Safari / Android Chrome 皆可用）。
- **技術棧**：
  - Mac 原生浮層：Swift（macOS 14.0+，自動偵測 `arm64` / `x86_64`，使用 AppKit / CoreGraphics / ApplicationServices / ScreenCaptureKit）。
  - 本機伺服器：Node.js 內建模組（`http` / `https` / `crypto` / `child_process`），純 Node 實作 RFC 6455 WebSocket，搭配 `openssl` 自簽憑證、`qrencode` SVG QR Code（附 Python `qrcode` 備援）與選用 `cloudflared` Quick Tunnel。
  - 手機端與配對頁：純 HTML / CSS / JS ＋ `assets/logo.svg`。

## AI Agent 一鍵安裝 SOP（給協助老師安裝的 Agent）

當使用者要求「安裝／啟動這個簡報遙控器」時，請依序執行：

1. **檢查環境**：
   - `sw_vers`（確認 macOS >= 14.0；若為 Windows，明確告知目前僅支援 macOS 電腦端）
   - `which swiftc node openssl qrencode cloudflared`
   - 缺少 `swiftc` → 提示執行 `xcode-select --install`（完成後再繼續）。
   - 缺少 `node` → 提示安裝 Node.js 20+（例如 `brew install node`）。
   - 缺少 `qrencode` 或 `cloudflared` 為選裝：無 `cloudflared` 時改用同 Wi-Fi 模式 `node server.mjs --open-pair`。
2. **編譯與自我測試**：
   ```bash
   bash build.sh
   node --check server.mjs public/app.js public/pair.js
   node tests/smoke-test.mjs
   ```
   確認 `build/SpotlightOverlay --self-test` 回傳 `"event":"self_test_ok"` 且冒煙測試 5/5 通過。
3. **啟動伺服器**：
   - 有安裝 `cloudflared` 且需要跨網／免憑證警告開陀螺儀：`node server.mjs --tunnel --open-pair`
   - 否則使用同 Wi-Fi 模式：`node server.mjs --open-pair`
   - 啟動後檢查 `http://127.0.0.1:8765/api/status`（**回覆使用者時請勿印出 `token` 或含 token 的公開網址**，請使用者直接掃 Mac 配對頁 `http://127.0.0.1:8765/pair` 上的 QR Code）。
4. **引導使用者開啟 macOS 權限（關鍵）**：
   - 檢查 `/api/status` 中的 `overlay.accessibility`（翻頁／點擊／切視窗）與 `overlay.screenRecording`（放大鏡）。
   - 因 `build/SpotlightOverlay` 為獨立執行檔，macOS TCC 會向上追溯啟動它的上層 App：
     - 由 AI Agent 直接啟動 → 請使用者在「系統設定 → 隱私權與安全性」對**該 AI Agent 的主程式 App** 開啟權限。
     - 由 Finder 雙擊 `.command` 啟動 → 請使用者對**終端機（Terminal）**開啟權限。
   - 開啟權限後，必須**重啟一次遙控器**才會生效。
5. **安全與隔離原則**：
   - 本專案的 `--tunnel` 模式會透過 `HOME=.certs/cf-home` 與 `--config /dev/null` 隔離 `cloudflared`，**絕不修改或干擾使用者既有的 `~/.cloudflared/config.yml`**。
   - 請勿將 `.certs/`、`build/` 或任何含個人 token 的日誌提交至 Git。

## 開發指令
```bash
bash build.sh                  # 編譯 Mac 浮層並執行 --self-test（原子置換執行檔）
node --check server.mjs public/app.js public/pair.js
node tests/smoke-test.mjs      # HTTP / SVG QR / WebSocket Token 驗證與指令轉發測試
```

## 部署與使用方式
- 本工具為本機教學工具，不需部署到雲端主機；在授課用 Mac 直接雙擊 `啟動遙控器.command` 或 `啟動遙控器-企業跨網版.command` 即可使用。
