# Avocado SSTV Studio

[English](./README.md) | **繁體中文**

**線上體驗（PWA）**：https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

純前端、可離線安裝使用的 **慢掃描電視（SSTV）** 與 **天氣傳真（WEFAX / HF Radiofax，支援黑白與彩色）** 編碼與即時解碼 Progressive Web App（PWA），完整支援桌面端與行動裝置（iOS Safari、Android Chrome 與主流桌面瀏覽器）。

採用零 DOM／React 相依的純 TypeScript DSP 核心、低延遲 `AudioWorklet` 麥克風擷取與 Web Worker 非同步運算管線——無需任何後端伺服器與外部 CDN，安裝後即可 100% 離線運作。

---

## 介面截圖

### 桌面端解碼器（即時自動 VIS 同步＋Cubehelix 頻譜瀑布圖）
![桌面端解碼器](./docs/screenshots/zh-tw-desktop-decoder.png)

### 桌面端編碼器（多圖層編排畫布＋LoHalo 所見即所得銳化預覽）
![桌面端編碼器](./docs/screenshots/zh-tw-desktop-composer.png)

### 行動端 PWA（自適應暗色模式）
<p align="center">
  <img src="./docs/screenshots/zh-tw-mobile-decoder.png" alt="行動端解碼器（暗色模式）" width="340" />
</p>

---

## 主要特色

- **完整支援 28 種 SSTV 模式**：涵蓋 Robot B&W、Robot Color、Martin、Scottie、PD 與 Wraase SC2 全系列之發射（TX）與接收（RX）。
- **完整支援 WEFAX / HF Radiofax（黑白與彩色）**：
  - 支援 **IOC 576**（`1809 px`）、**IOC 576 彩色**、**IOC 288**（`905 px`）與 **IOC 288 彩色**，涵蓋 **60 / 90 / 120 / 240 LPM**（相容 HamFax / Fldigi 逐行循序 R→G→B 彩色傳真規格）。
  - 支援自動 APT 音偵測（`300 Hz` IOC 576、`675 Hz` IOC 288、`200 Hz` 彩色 Start、`450 Hz` Stop）、自動正反極性 Phasing 鎖定，並以緊湊 `Int16Array` 保存原始解調頻率（支援最長 2400 列長圖接收）。
  - 內建「**點選畫布對齊左邊界**」、「**單一斷層下半段偏移救援**」、「**RGB 行偏移（`0 / +1 / +2`）**」與基於影像邊緣自相關的「**一鍵自動 Slant 校正**」，高解析度拖曳時採用 `<canvas>` 直繪＋2× 快速預覽 LOD 並於放開／存檔前自動無損收斂。
  - 提供 `1809 px` 基準半解耦 WEFAX 編排畫布，支援自訂輸出行數（Canvas Size 不拉伸圖層）、高對比氣象圖增強、黑白反相，以及 60 秒無縫分段長音檔播音。
- **AVOXA（實驗性）**：本專案自訂的快速圖傳協定，13 種模式，傳送時間 7 至 144 秒。接收時先顯示模糊畫面，再隨資料到達逐漸變清晰。
- **純 TypeScript DSP 核心（`src/dsp/`）**：
  - 複數基頻（I/Q）FM 解調與 Kaiser／Hann 窗 FIR 濾波器。
  - 自動 VIS 碼偵測與偶同位驗證，同時支援指定模式之 Free-run 即時監看與無損手動擷取救援。
  - 飛輪水平同步（Flywheel Sync）、弱訊號保護與強干擾自動重鎖，有效對抗時鐘漂移與訊號衰落。
  - 保留原始解調頻率資料，解碼後可進行無損重繪與即時 **Slant（ppm）**、**水平相位（ms）**、**垂直捲動對齊（Vertical Roll）** 微調。
  - 內建高品質縮圖演算法（**LoHalo**、**Lanczos3**、**Mitchell**、**Area**）與純亮度銳化（Unsharp Mask），提供 100% 所見即所得（WYSIWYG）TX 輸出預覽。
- **跨平台音訊引擎（`src/audio/`）**：
  - 以 `AudioWorklet` 進行低延遲收音，自動停用回音消除（EC）、降噪（NS）與自動增益（AGC），並具備滑動區間音訊瞬斷偵測。
  - 動態適配硬體取樣率（44.1 kHz、48 kHz 或任意作業系統取樣率）。
  - 以 Web Worker 處理 SSTV / WEFAX / AVOXA 音訊合成、即時解碼與高速離線 WAV 檔案解碼，避免阻塞介面。
  - 針對 iOS Safari 鎖屏／背景中斷提供 `AudioContext` 自動重建恢復機制，並整合 Screen Wake Lock 防止編解碼過程休眠。
- **多圖層圖片編排器（`src/ui/composer/`）**：
  - 基於 Konva 的解析度解耦邏輯畫布，支援磁吸對齊參考線、多圖層圖片與文字疊加、行動端雙指縮放平移，以及內建 NTSC 彩條測試圖。
  - 支援即時揚聲器播音、匯出標準 WAV 音檔，以及純軟體內部 Loopback 自測。
- **跨裝置自適應工作區與介面**：
  - 電腦與行動裝置皆提供「解碼」（預設）、「編碼」、「調整」三個頁面；切換解碼與編碼時自動釋放麥克風或停止播音。
  - **即時頻譜與瀑布圖**：800–2600 Hz 即時頻譜線搭配標準 Dave Green Cubehelix 瀑布圖、VU 表、取樣率顯示與 1200/1500/1900/2300 Hz 基準線。
  - **9 國語言與暗色模式**：支援英文（預設）、繁體中文、簡體中文、日文、德文、西班牙文、韓文、法文、俄文，並內建跟隨系統／手動切換之淺色與深色主題。

---

## 支援模式一覽

### SSTV（共 28 種）

| 系列 | 模式 | 解析度 | 色彩編碼 |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B&W | 160×120 / 320×240 | 灰階 |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160×120 / 320×240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320×256 / 320×128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320×256 / 320×128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320×256 至 800×616 | 雙行 YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320×128 / 320×256 | R-G-B |

### WEFAX / HF Radiofax（共 4 種）

| 模式 | 寬度 | 高度（列數） | 掃描速度（LPM） | 色彩與 APT 前導規格 |
| --- | --- | --- | --- | --- |
| **IOC 576** | 1809 px | 可變（上限 2400） | 60, 90, 120, 240 | 灰階（`300 Hz` Start / `450 Hz` Stop） |
| **IOC 576 彩色** | 1809 px | 可變（上限 2400） | 60, 90, 120, 240 | 逐行循序 R-G-B（TX `300 Hz`；RX 相容 `300/200 Hz`） |
| **IOC 288** | 905 px | 可變（上限 2400） | 60, 90, 120, 240 | 灰階（`675 Hz` Start / `450 Hz` Stop） |
| **IOC 288 彩色** | 905 px | 可變（上限 2400） | 60, 90, 120, 240 | 逐行循序 R-G-B（TX `675 Hz`；RX 相容 `675/200 Hz`） |

### AVOXA（共 13 種，實驗性）

AVOXA 是本專案自訂的圖傳協定，收發雙方都需要使用本 App。訊號約佔 500–2500 Hz，不需調整傾斜或相位，也能在傳送途中加入接收。

| 模式 | 傳送時間 | 4:3 解析度 |
| --- | --- | --- |
| **UQ47S**（預設） | 47 秒 | 640×480 |
| **UQ96S** | 96 秒 | 960×720 |
| **UQ144S** | 144 秒 | 1280×960 |
| **UQ9** | 9 秒 | 320×240 |
| **UQ13** | 13 秒 | 320×240 |
| **UQ47** | 47 秒 | 640×480 |
| **UQ64** | 64 秒 | 640×480 |
| **UQ96** | 96 秒 | 960×720 |
| **UQ144** | 144 秒 | 1280×960 |
| **BW7**（黑白） | 7 秒 | 320×240 |
| **BW28**（黑白） | 29 秒 | 640×480 |
| **BW60**（黑白） | 61 秒 | 960×720 |
| **BW90**（黑白） | 90 秒 | 1280×960 |

UQ 模式為彩色。所有模式另有 3:4、16:9 與 1:1 比例。320×240 模式中的小字可能無法辨識。

畫面以類比頻率傳送：輪廓略為柔和但全圖一致，沒有壓縮方塊。收完後不久，App 會自動換上去除波紋與顆粒的精修版本。S 模式少傳一點細節，換取更乾淨的天空與底色。BW 模式只傳亮度，比同尺寸的 S 模式省約四成時間；亮度相近的不同顏色在畫面上會難以分辨。

---

## 專案結構

```text
src/
├── dsp/       # 純 TypeScript DSP 核心（零 DOM／React 相依）
│   ├── avoxa/ # AVOXA 類比影像編解碼、數據機、標頭錯誤更正與即時解碼器
│   └── wefax/ # 獨立 WEFAX 編碼器、APT／Phasing／彩色解碼器、Auto Slant 與重繪引擎
├── audio/     # AudioWorklet 收音、Web Worker 排程、Wake Lock 與跨裝置音訊策略
├── i18n/      # 強型別 9 國語言目錄與 Provider
├── theme/     # 系統跟隨／手動淺深色主題 Provider
├── hooks/     # React 工作區與音訊會話管理 Hook
└── ui/        # 編排畫布（Composer）、解碼工作區、Cubehelix 頻譜瀑布圖與校正彈窗
tests/         # Vitest 單元測試、迴路測試、抗漂移抗噪、WEFAX、AVOXA 與外部黃金 WAV 交叉驗證
docs/          # 說明文件資源與介面截圖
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

# 執行完整 Vitest 測試套件（含外部黃金 WAV 交叉驗證、迴路、同步強韌性、WEFAX 與縮圖測試）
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

本專案之 SSTV／WEFAX 時序規格、DSP 演算法架構與外部黃金測試音檔驗證，參考自以下開源專案與技術標準：

- **N7CXI (Dayton Paper, 2000)** — *Proposal for SSTV Mode Specifications*
- **WMO-No. 386** — *Manual on the Global Telecommunication System（氣象無線電傳真 / WEFAX 標準）*
- **[robot36](https://github.com/xdsopl/robot36)** by Ahmet Inan（0BSD）— 複數基頻 FM 解調、FIR 濾波器設計與即時掃描線同步概念
- **[slowrx](https://github.com/windytan/slowrx)** by Oona Räisänen / OH2EIQ（ISC）— 飛輪同步與 Slant 斜率估算概念
- **[pySSTV](https://github.com/dnet/pySSTV)** by Andras Veres-Szentkiralyi（MIT）— 模式時序核對與獨立第三方黃金 WAV 測試基準（`tests/fixtures/`）
- **[Fldigi](https://sourceforge.net/projects/fldigi/)** 與 **[HamFax](https://sourceforge.net/projects/hamfax/)** — WEFAX APT／Phasing 流程與逐行循序 R-G-B 彩色傳真規格參考

本儲存庫內所有 DSP 與前端程式碼皆以 TypeScript 從零獨立實作。

---

## 授權條款

Copyright (C) 2026 SlicedAvocado

本程式為自由軟體：您可以依據自由軟體基金會（Free Software Foundation）所發布之 **GNU Affero 通用公共授權條款（GNU Affero General Public License）** 第 3 版（或您選擇的任何更新版本）之條款重新散布及／或修改本程式。

完整授權條款請見 [LICENSE](./LICENSE)。

### 第三方字型

`src/assets/fonts/` 內的浮水印點陣字型為獨立著作，**不屬於** AGPL 授權範圍，各自保留原本的授權：

| 字型 | 著作權 | 授權 |
|---|---|---|
| [Cubic 11](https://github.com/ACh-K/Cubic-11) | © 2022–2025 ACh, © 2022 Cubic 11 Project Authors | [SIL OFL 1.1](./src/assets/fonts/LICENSE-Cubic-11.txt) |
| [Galmuri9](https://github.com/quiple/galmuri) | © 2019–2025 Lee Minseo (quiple) | [SIL OFL 1.1](./src/assets/fonts/LICENSE-Galmuri9.txt) |
| [WebPlus IBM VGA 8x16](https://int10h.org/oldschool-pc-fonts/) | © 2020 VileR (The Ultimate Oldschool PC Font Pack v2.2) | [CC BY-SA 4.0](./src/assets/fonts/LICENSE-WebPlus-IBM-VGA-8x16.txt) |

Cubic 11 與 Galmuri9 未經修改直接收錄；VGA 字型僅由 WOFF 轉換為 WOFF2，字形未變更。授權全文會隨每次建置一併發布，並可由程式內的 **設定 → 點陣字型授權** 開啟。

IBM 為 International Business Machines Corporation 之商標，此處僅用於說明字形來源；本專案與 IBM 無任何關聯，亦未獲其背書。
