# 🔦 iPhone / Android 簡報聚光燈遙控器（Mac 版）

![macOS 14+](https://img.shields.io/badge/macOS-14%2B-0D0A1A?style=flat-square&logo=apple&logoColor=white)
![Mobile](https://img.shields.io/badge/Mobile-iPhone%20%26%20Android-00D6A3?style=flat-square)
![Dependencies](https://img.shields.io/badge/Dependencies-Zero%20npm-FFB800?style=flat-square)
![License](https://img.shields.io/badge/License-MIT-FF3D5A?style=flat-square)

用你的 **iPhone 或 Android 手機**取代 NT\$3,990 的數位簡報筆（Logitech Spotlight 2 同款效果）！
**零 npm 套件依賴、免 API Key、免 Xcode、免 Apple 開發者年費**——掃 QR Code 就能直接操控大螢幕。

<table>
  <tr>
    <th align="center">介面設計（南美奧美風）</th>
    <th align="center">15 秒實機動態操作（自動循環）</th>
  </tr>
  <tr>
    <td align="center"><img src="docs/preview.jpg" alt="iPhone 簡報聚光燈遙控器介面預覽" width="320" /></td>
    <td align="center"><img src="docs/demo-15s.gif" alt="15 秒實機操作動態展示：聚光燈、暖橘方框、雙色畫筆、實作倒數、一鍵翻頁" width="320" /></td>
  </tr>
</table>

> 🎬 **觀看完整 59 秒有聲實測影片（HD MP4，含繁中字幕）**：
> [⬇️ 下載 / 觀看 59 秒完整實測（spotlight-demo-59s-zh.mp4）](https://github.com/huangchingfeng/iphone-spotlight-presenter/releases/download/v1.0.0/spotlight-demo-59s-zh.mp4) ｜ [📦 前往 Release v1.0.0（含 15s 無聲版與字幕檔）](https://github.com/huangchingfeng/iphone-spotlight-presenter/releases/tag/v1.0.0)

---

## 🤖 給老師的 1 分鐘 AI Agent 安裝法（最推薦）

不用自己研究指令！只要打開你的 AI Coding Agent（Claude Code、Codex、Antigravity、Cursor 等），**把下面整段話複製貼進去**，它就會自動幫你裝好並打開配對 QR Code：

```text
請幫我安裝並啟動這個開源簡報遙控器：
https://github.com/huangchingfeng/iphone-spotlight-presenter

請先閱讀該 repo 的 AGENTS.md（或 README.md），幫我檢查環境（swiftc / node）、執行 bash build.sh 編譯與 smoke test，確認沒問題後啟動伺服器並打開 Mac 配對頁讓我用手機掃 QR Code。如果有缺少 macOS 權限（輔助使用 / 螢幕錄製），請清楚告訴我應該對哪個 App 開啟。
```

---

## 支援裝置

| 端點 | 支援狀態 | 說明 |
|---|---|---|
| **電腦端：Mac** | ✅ 已支援 | macOS 14.0+（自動偵測 Apple Silicon `arm64` / Intel `x86_64`） |
| **電腦端：Windows** | ⏳ 尚未支援 | 目前僅實作 macOS 原生浮層 |
| **手機端：iPhone** | ✅ 已支援 | Safari 開啟即可用；建議「分享 → 加入主畫面」全螢幕操作 |
| **手機端：Android** | ✅ 已支援 | Chrome 開啟即可用（額外支援按鍵短震動回饋） |

---

## 功能特色

- **5 種螢幕指標特效**（遠端 Zoom / Google Meet 分享螢幕也看得到）：
  - **聚光燈**：暗幕＋柔邊圓形亮洞，雙指捏合即時調大小
  - **暖橘方框聚焦**：框選程式碼、表格或 Prompt
  - **放大鏡**：透過 `ScreenCaptureKit` 即時擷取放大 1.5x～3.0x
  - **雷射筆**：白芯光暈＋漸隱拖尾
  - **螢幕畫筆**：四色高對比標註，支援復原與一鍵清除
- **雙指向模式**：
  - **觸控板模式**：單指滑動，講課一整天手不會痠；快點兩下切換「常亮鎖定」
  - **隔空陀螺儀模式**：像實體簡報筆一樣隔空指向螢幕，右上「歸中」一鍵校準（需 HTTPS）
- **講師控場外掛**：
  - 超大不對稱翻頁鍵（支援 Keynote、PowerPoint、Google Slides、HTML 簡報、PDF）
  - 一鍵**黑屏模式**（拉回學員注意力，手機或 Mac 按 `ESC` 解除）
  - **實作倒數計時器**（1 / 3 / 5 / 10 分鐘快選，可切右上小卡或大字置中）
  - 一鍵**切視窗**（`Cmd+Tab`）、**點擊光點位置**、**切換投影螢幕**
- **兩種連線方式**：
  - **同 Wi-Fi 快速版**：零憑證警告、掃碼即用
  - **企業跨網版（Cloudflare Quick Tunnel）**：自動建立合法 HTTPS 臨時網址，免警告開陀螺儀，也能突破公司會議室 Wi-Fi 隔離（手機走 5G 也能連）

---

## 手動安裝與使用（3 步驟）

### 系統需求
- macOS 14.0 以上
- **Node.js**（建議 v20 以上）
- **Xcode Command Line Tools**（終端機執行 `xcode-select --install` 即可，免裝完整 Xcode）
- 選裝（有裝體驗更好）：
  - `brew install qrencode`（終端機印 QR Code；沒裝也會自動改用 Python `qrcode` 備援）
  - `brew install cloudflared`（使用「企業跨網版」必備）

### 1. 下載並編譯
```bash
git clone https://github.com/huangchingfeng/iphone-spotlight-presenter.git
cd iphone-spotlight-presenter
bash build.sh
node tests/smoke-test.mjs
```

### 2. 啟動工具
- **一般同 Wi-Fi 環境**：雙擊 `啟動遙控器.command`（或執行 `node server.mjs --open-pair`）
- **企業會議室 Wi-Fi 隔離／想免警告直接開陀螺儀**：雙擊 `啟動遙控器-企業跨網版.command`（或執行 `node server.mjs --tunnel --open-pair`）

啟動後會自動打開 **Mac 配對儀表板**（`http://127.0.0.1:8765/pair`）。

### 3. 開啟 macOS 權限（只需設定一次）
請到 **系統設定 → 隱私權與安全性**：
1. **輔助使用**：翻頁、點擊、切視窗（`Cmd+Tab`）需要。
2. **螢幕與系統音訊錄製**：放大鏡即時擷取需要。

| 啟動方式 | 應該對哪個 App 開啟權限？ |
|---|---|
| 雙擊 `.command` 啟動檔 | **終端機（Terminal）** |
| 由 AI Agent 背景啟動 | **該 AI Agent 的主程式 App**（例如 Cursor / Antigravity / Claude） |

> 授權完成後記得**重啟一次遙控器**才會生效。找不到設定頁時，可從 Mac 右上選單列 🔦 圖示直接點擊開啟。

---

## 常見問題排解

1. **按了上一頁／下一頁沒反應？**
   - 翻頁會送給 Mac **目前點選中（焦點所在）的視窗**。請先點一下簡報畫面（或用手機「點擊」鍵點簡報）再翻頁。
   - 確認配對頁上的「輔助使用權限」顯示為綠色「已授權」。
2. **隔空陀螺儀無法開啟？**
   - iOS Safari 強制要求 **HTTPS** 才能存取陀螺儀。請在配對頁改掃「**HTTPS 陀螺儀**」或直接使用「**企業跨網版**」。
3. **公司會議室 Wi-Fi 掃碼打不開？**
   - 企業 Wi-Fi 常會開啟 AP 隔離阻擋手機連電腦。改用 `啟動遙控器-企業跨網版.command`（會自動隔離本機既有的 `~/.cloudflared/config.yml`，不影響其他服務），手機走 5G 也能穩穩連回來。
4. **外接投影機看不到聚光燈？**
   - 點手機工具列上的「**換螢幕 / 螢幕 1/2**」即可把浮層切到投影機螢幕。

---

## 專案結構

```text
├── mac/SpotlightOverlay.swift     # Mac 原生透明浮層（AppKit / CoreGraphics / ScreenCaptureKit）
├── server.mjs                     # 零依賴 Node.js 伺服器（HTTP / HTTPS / RFC 6455 WebSocket / Tunnel）
├── public/
│   ├── index.html                 # 手機遙控器 UI（iPhone / Android 通用）
│   ├── app.js                     # 觸控板、雙指縮放、陀螺儀、WebSocket 邏輯
│   ├── pair.html / pair.js        # Mac 本機配對儀表板
│   └── manifest.json              # PWA 設定
├── assets/logo.svg                # SVG 向量圖示正本
├── tests/smoke-test.mjs           # 自動化冒煙測試（含 HTTP / QR / WebSocket 安全性）
├── build.sh                       # 自動偵測 arm64 / x86_64 編譯並執行自我測試
├── 啟動遙控器.command              # 同 Wi-Fi 一鍵啟動
└── 啟動遙控器-企業跨網版.command    # Cloudflare Quick Tunnel 一鍵啟動
```

---

## 授權與作者

由 **AI峰哥（黃敬峰 / [Autolab](https://www.autolab.cloud)）** 開源製作，採用 [MIT License](LICENSE)。
歡迎各位老師免費使用、改裝、分享，也歡迎發 PR 一起加上 Windows 電腦端支援！
