# Avocado SSTV Studio

[English](./README.md) | **繁體中文**

**線上體驗（PWA）**：https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

純前端、可離線安裝使用的 **慢掃描電視（SSTV, Slow-Scan Television）** 編碼與即時解碼 Progressive Web App（PWA），完整支援桌面端與行動裝置（iOS Safari、Android Chrome 與主流桌面瀏覽器）。

採用零 DOM／React 相依的純 TypeScript DSP 核心、低延遲 `AudioWorklet` 麥克風擷取與 Web Worker 非同步運算管線——無需任何後端伺服器與外部 CDN，安裝後即可 100% 離線運作。

---

## 主要特色

- **完整支援 28 種 SSTV 模式**：涵蓋 Robot B&W、Robot Color、Martin、Scottie、PD 與 Wraase SC2 全系列之發射（TX）與接收（RX）。
- **純 TypeScript DSP 核心（`src/dsp/`）**：
  - 複數基頻（I/Q）FM 解調與 Kaiser／Hann 窗 FIR 濾波器。
  - 自動 VIS 碼偵測與偶同位驗證，同時支援指定模式之 Free-run 即時監看。
  - 飛輪水平同步（Flywheel Sync）與動態 Slant 傾斜估計，有效對抗時鐘漂移與訊號衰落。
  - 保留原始解調頻率資料，解碼後可進行無損重繪與即時 **Slant（ppm）**、**水平相位（ms）** 微調。
  - 內建高品質縮圖演算法（**LoHalo**、**Lanczos3**、**Mitchell**、**Area**）與純亮度銳化（Unsharp Mask），提供所見即所得（WYSIWYG）TX 輸出預覽。
- **跨平台音訊引擎（`src/audio/`）**：
  - 以 `AudioWorklet` 進行低延遲收音，自動停用回音消除（EC）、降噪（NS）與自動增益（AGC）。
  - 動態適配硬體取樣率（44.1 kHz、48 kHz 或任意作業系統取樣率）。
  - 以 Web Worker 處理 SSTV 音訊合成與離線 WAV 檔案解碼，避免阻塞介面。
  - 針對 iOS Safari 鎖屏／背景中斷提供 `AudioContext` 自動重建恢復機制，並整合 Screen Wake Lock 防止編解碼過程休眠。
- **多圖層圖片編排器（`src/ui/composer/`）**：
  - 基於 Konva 的 720px 邏輯畫布，支援磁吸對齊參考線、多圖層圖片與文字疊加、行動端雙指縮放平移，以及內建 NTSC 彩條測試圖。
  - 支援即時揚聲器播音、匯出標準 WAV 音檔，以及純軟體內部 Loopback 自測。
- **跨裝置自適應工作區與介面**：
  - **桌面端**：提供「解碼」（預設）、「編碼」、「同時」三種模式；同時模式下自動標記本機發射聲學監聽畫面（TX Monitor），不污染已解碼相簿佇列。
  - **行動端**：提供「解碼」、「編碼」互斥雙模式，切換時自動釋放播音或麥克風硬體資源，避免手機全雙工音訊衝突。
  - **即時頻譜與瀑布圖**：800–2600 Hz 即時頻譜線搭配標準 Dave Green Cubehelix 瀑布圖、VU 表、取樣率顯示與 1200/1500/1900/2300 Hz 基準線。
  - **8 國語言與暗色模式**：支援英文（預設）、繁體中文、簡體中文、日文、德文、西班牙文、韓文、法文，並內建跟隨系統／手動切換之淺色與深色主題。

---

## 支援的 SSTV 模式（共 28 種）

| 系列 | 模式 | 解析度 | 色彩編碼 |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B/W | 160x120 / 320x240 | 灰階 |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160x120 / 320x240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320x256 / 320x128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320x256 / 320x128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320x256 至 800x616 | 雙行 YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320x128 / 320x256 | R-G-B |

---

## 專案結構

```text
src/
├── dsp/       # 純 TypeScript DSP 核心（零 DOM／React 相依）
│              # FM 解調、VIS 與同步追蹤、編碼器、縮圖、銳化與 WAV 讀寫
├── audio/     # AudioWorklet 收音、Web Worker 排程、Wake Lock 與跨裝置音訊策略
├── i18n/      # 強型別 8 國語言目錄與 Provider
├── theme/     # 系統跟隨／手動淺深色主題 Provider
├── hooks/     # React 工作區與音訊會話管理 Hook
└── ui/        # 編排畫布（Composer）、解碼工作區、Cubehelix 頻譜瀑布圖與擷取佇列
tests/         # Vitest 單元測試、迴路測試、抗漂移抗噪測試與外部黃金 WAV 交叉驗證
public/        # PWA 圖示與 favicon
```

---

## 快速開始

### 環境需求

- Node.js 20+ 與 npm

### 安裝相依並啟動開發伺服器

```bash
npm install
npm run dev
```

### 建置與預覽正式版 PWA

```bash
npm run build
npm run preview
```

### 執行型別檢查與自動化測試

```bash
# 同時驗證獨立 DSP 核心（tsconfig.dsp.json）與完整前端型別
npm run typecheck

# 執行完整 Vitest 測試套件（含外部黃金 WAV 交叉驗證、迴路、同步強韌性與縮圖測試）
npm test
```

### 區域網路手機實機測試（HTTPS）

瀏覽器要求於安全環境（`https://` 或 `localhost`）下才開放麥克風（`getUserMedia`）、`AudioWorklet` 與 Service Worker。

當專案根目錄存在 `.certs/key.pem` 與 `.certs/cert.pem` 時，`vite.config.ts` 會自動啟用 HTTPS：

```bash
mkdir -p .certs
openssl req -x509 -newkey rsa:2048 -sha256 -days 7 -nodes \
  -keyout .certs/key.pem -out .certs/cert.pem \
  -subj "/CN=<區網IP>" \
  -addext "subjectAltName=IP:<區網IP>,DNS:localhost"

npm run build
npx vite preview --host <區網IP> --port 4173
```

接著在手機瀏覽器開啟 `https://<區網IP>:4173/` 並略過臨時自簽憑證警告即可測試。`.certs/` 已列於 `.gitignore` 中，不會被納入版本控制。

---

## 致謝與演算法參考

本專案之 SSTV 時序規格、DSP 演算法架構與外部黃金測試音檔驗證，參考自以下開源專案與技術文件：

- **N7CXI (Dayton Paper, 2000)** — *Proposal for SSTV Mode Specifications*
- **[robot36](https://github.com/xdsopl/robot36)** by Ahmet Inan（0BSD）— 複數基頻 FM 解調、FIR 濾波器設計與即時掃描線同步概念
- **[slowrx](https://github.com/windytan/slowrx)** by Oona Räisänen / OH2EIQ（ISC）— 飛輪同步與 Slant 斜率估算概念
- **[pySSTV](https://github.com/dnet/pySSTV)** by Andras Veres-Szentkiralyi（MIT）— 模式時序核對與獨立第三方黃金 WAV 測試基準（`tests/fixtures/`）

本儲存庫內所有 DSP 與前端程式碼皆以 TypeScript 從零獨立實作。

---

## 授權條款

Copyright (C) 2026 SlicedAvocado

本程式為自由軟體：您可以依據自由軟體基金會（Free Software Foundation）所發布之 **GNU Affero 通用公共授權條款（GNU Affero General Public License）** 第 3 版（或您選擇的任何更新版本）之條款重新散布及／或修改本程式。

完整授權條款請見 [LICENSE](./LICENSE)。
