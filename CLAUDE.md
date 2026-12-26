# CLAUDE.md

請先完整閱讀同目錄的 [AGENTS.md](AGENTS.md) 與 [README.md](README.md)，所有 AI Agent 安裝步驟、編譯指令、測試流程與 macOS 權限說明皆以 `AGENTS.md` 為準。

## 開發者提醒
- 禁止將 `.certs/`、`build/`、`design-concepts/` 或任何 token 提交進 Git。
- 修改 `mac/SpotlightOverlay.swift` 後務必跑 `bash build.sh`。
- 修改 `server.mjs` 或 `public/app.js` 後務必跑 `node --check` 與 `node tests/smoke-test.mjs`。
- 透過 `cloudflared` 啟動隧道時維持隔離設定（`--config /dev/null` 與專案內 `.certs/cf-home`），不要修改使用者既有的 `~/.cloudflared/config.yml`。
