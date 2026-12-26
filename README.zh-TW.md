# Avocado SSTV Studio

[English](./README.md) | **繁體中文**

**在瀏覽器裡，用聲音收發圖片。** 支援 SSTV、短波天氣傳真，以及比傳統 SSTV 更快、更清晰的全新圖傳協定 **AVOXA**。

### [▶ 立即使用](https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/)

免安裝、免註冊，也沒有伺服器。把手機靠近無線電或喇叭，畫面就會出現。電腦和手機瀏覽器都能用，加到主畫面後可離線執行；圖片和聲音都不會離開你的裝置。

![調整頁中 1280×960 的 AVOXA 圖片](./docs/screenshots/zh-tw-desktop-adjust.webp)

*以 AVOXA UQ144S 接收的本專案測試卡：1280×960，傳送 144 秒，經過模擬雜訊（SNR 20 dB）。*

| | 模式數 | 適合用途 |
| --- | --- | --- |
| **AVOXA** | 13 | 雙方都用本 App 時，快速傳送高細節圖片 |
| **SSTV** | 28 | 與其他 SSTV 電台通聯：Robot、Martin、Scottie、PD、Wraase |
| **WEFAX** | 4 | 短波天氣圖，黑白或彩色 |

---

## AVOXA：同一張圖，只要幾分之一的時間

傳統 SSTV 一行一行地畫，每次訊號衰落或爆音都會在畫面上留下一道疤。AVOXA 針對同樣的語音頻道從零設計，差別一眼就看得出來。下面是同一張測試卡，走同一個模擬的短波衰落通道：

![在衰落通道下比較 Robot 36、PD120 與 AVOXA UQ9、UQ47S](./docs/avoxa/fading.webp)

**640×480 的圖只要 47 秒，不必等上兩分鐘；320×240 的圖只要 9 秒，而不是 37 秒。** 沒有撕裂的橫線，沒有傾斜，也不需要手動對齊。

| 比較的模式 | 時間 | 解析度 | 訊號良好（20 dB） | 訊號微弱（10 dB） | 訊號衰落（15 dB） |
| --- | --- | --- | --- | --- | --- |
| Robot 36 | 37 秒 | 320×240 | 0.61 | 0.41 | 0.35 |
| **AVOXA UQ9** | **9 秒** | 320×240 | **0.65** | **0.54** | **0.53** |
| PD120 | 127 秒 | 640×496 | 0.69 | 0.47 | 0.36 |
| **AVOXA UQ47S** | **47 秒** | 640×480 | **0.84** | **0.68** | **0.69** |
| PD290 | 290 秒 | 800×616 | 0.82 | 0.61 | 0.49 |
| **AVOXA UQ144S** | **144 秒** | **1280×960** | **0.92** | **0.76** | **0.77** |

數字為與原圖的相似度（SSIM，1.00 代表完全相同），取四組隨機通道的平均。

<details>
<summary>測量方式</summary>

- 每種模式都用上面的測試卡，經過本 App 的編碼器、通道模擬器和解碼器，再把收到的圖片以 640×480 與原圖比較。
- 所有訊號的**峰值**功率相同，也就是實際 SSB 發射機的限制。AVOXA 訊號的峰值比 SSTV 高，所以這個條件對它比較嚴格。
- SNR 以 3 kHz 雜訊頻寬計算。衰落通道有兩條相差 1 ms 的路徑，都卜勒擴展為 0.35 Hz。部分衰落測試沒有偵測到 SSTV 訊號的開頭，這幾次不計入 SSTV 的平均。
- 這是模擬環境中，用一張圖、一種指標得到的結果。改用逐像素的 PSNR 時差距較小，而且在 20 dB 下 PD290 高於 UQ47S（20.4 比 18.4 dB）。
- `tests/avoxa_benchmark.test.ts` 另外用不同的圖片，檢查 AVOXA 與 Robot 36、PD120 的差距。

</details>

### 幾秒內就看到整張圖

不必等到最後一行。幾秒後就能看到整張模糊的畫面，接著一路變清晰：

![同一次 AVOXA UQ47S 接收在 5、12、24、47 秒時的畫面](./docs/avoxa/progress.webp)

### 為什麼做得到

- **由粗到細：** 圖片以類比頻率成分傳送，先傳大輪廓。雜訊只會多一點顆粒，不會出現方塊，也不會突然整張消失。
- **用滿語音頻道：** 訊號約佔 500–2500 Hz，等化器會針對每個 0.16 秒的區塊補償回音與衰落。
- **不必手動對齊：** 自動偵測模式和尺寸，並校正頻率偏差與音效卡時脈誤差。晚到的人也能中途加入接收。
- **收完再精修：** App 會接著去除殘留的波紋與顆粒，全程在你的裝置上完成。

### 使用前須知

- AVOXA 仍是**實驗性**協定，收發雙方都要使用本 App。與其他電台通聯請用 SSTV。
- 目前已通過模擬測試，以及喇叭對麥克風的實際收音測試，但還沒在短波頻段上實測。[歡迎回報結果](https://github.com/SlicedAvocado777/Avocado-SSTV-Studio-WEB/issues)。
- 輪廓會略為柔和，顏色鮮豔的小字會褪色一些。320×240 模式中的小字可能無法辨識。

### AVOXA 模式

| 4:3 解析度 | 彩色 | 彩色，細節較多 | 黑白 |
| --- | --- | --- | --- |
| 320×240 | **UQ9**（9 秒）、**UQ13**（13 秒） | – | **BW7**（7 秒） |
| 640×480 | **UQ47S**（47 秒，預設） | **UQ47**（47 秒）、**UQ64**（64 秒） | **BW28**（29 秒） |
| 960×720 | **UQ96S**（96 秒） | **UQ96**（96 秒） | **BW60**（61 秒） |
| 1280×960 | **UQ144S**（144 秒） | **UQ144**（144 秒） | **BW90**（90 秒） |

所有模式另有 3:4、16:9 與 1:1 比例。S 模式少傳一點細節，換取更乾淨的天空與底色。BW 模式只傳亮度，約省四成時間；亮度相近的不同顏色會難以分辨。

---

## 介面一覽

### 接收
即時畫面、頻譜與 Cubehelix 瀑布圖，模式自動偵測。

![AVOXA 即時接收](./docs/screenshots/zh-tw-desktop-decoder.webp)

### 排版與發射
用圖層組合圖片和文字，再直接播放聲音或匯出 WAV。

![編碼頁](./docs/screenshots/zh-tw-desktop-composer.webp)

### 手機
<p align="center">
  <img src="./docs/screenshots/zh-tw-mobile-decoder.webp" alt="手機深色模式下接收 Robot 36" width="340" />
</p>

---

## 快速上手

- **接收：** 開啟「解碼」，選擇 SSTV、WEFAX 或 AVOXA，按「開始即時收音」。把裝置靠近喇叭，或選擇虛擬音源；也可以直接載入錄音檔。
- **發射：** 開啟「編碼」，加入圖片並選擇模式，再播放聲音或匯出 WAV。
- **完成：** 收到的圖片會在「調整」頁開啟，可以校正、放大、加浮水印、儲存或回覆。

---

## 功能

**接收**
- 自動偵測 VIS，在微弱訊號和干擾下仍能維持同步，並自動校正傾斜
- 錯過開頭時，可手動指定模式並擷取畫面
- 收完後可無損重繪，不必重新錄音就能調整傾斜、相位和垂直位置
- 麥克風收音不經過回音消除、降噪或自動增益

**天氣傳真**
- 自動偵測開始、相位與停止，圖長最多 2400 列
- 點選即可對齊左邊界、修復單一斷層、修正 RGB 行序，以及一鍵校正傾斜
- 專用的排版畫布，可調整高度、加強天氣圖對比與黑白反相

**排版**
- 圖片與文字圖層、對齊參考線、雙指縮放、復原，以及 NTSC 測試圖
- 高品質縮圖（LoHalo、Lanczos3、Mitchell、Area）與銳化，預覽就是實際發射的像素

**儲存**
- PNG、JPG、複製與分享，可選 2×／3×／4× 放大
- 浮水印加在圖片外側，可顯示模式、時間、呼號與備註，提供清晰的點陣字型（Cubic 11、VGA 8×16、Galmuri9）或平滑字型

**介面**
- 9 種語言：English、繁體中文、简体中文、日本語、Deutsch、Español、한국어、Français、Русский
- 淺色與深色主題、接收時保持螢幕開啟、iOS 中斷後自動恢復

---

## SSTV 與 WEFAX 模式

### SSTV（28 種）

| 系列 | 模式 | 解析度 | 色彩編碼 |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B&W | 160×120 / 320×240 | 灰階 |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160×120 / 320×240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320×256 / 320×128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320×256 / 320×128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320×256 至 800×616 | 雙行 YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320×128 / 320×256 | R-G-B |

### WEFAX / HF Radiofax（4 種）

所有模式都支援 60、90、120、240 LPM，最多 2400 列，停止音為 `450 Hz`。彩色模式依序逐行傳送 R、G、B，與 HamFax、Fldigi 相容。

| 模式 | 寬度 | APT 開始音 |
| --- | --- | --- |
| **IOC 576** | 1809 px | `300 Hz` |
| **IOC 576 彩色** | 1809 px | 發射 `300 Hz`；接收 `300/200 Hz` |
| **IOC 288** | 905 px | `675 Hz` |
| **IOC 288 彩色** | 905 px | 發射 `675 Hz`；接收 `675/200 Hz` |

---

## 技術架構

訊號處理全部以 TypeScript 從零撰寫，沒有使用任何 DSP 函式庫，也不依賴瀏覽器，因此可以完整在 Node 中測試。收音使用 `AudioWorklet`，編碼與解碼在 Web Worker 中執行，介面則以 React 與 Konva 製作。

```text
src/
├── dsp/       # 訊號處理：SSTV、縮圖、銳化（不依賴 DOM 或 React）
│   ├── avoxa/ # AVOXA 影像編解碼、數據機、即時解碼與精修
│   └── wefax/ # WEFAX 編碼、解碼、自動傾斜校正與重繪
├── audio/     # 麥克風收音、Worker、螢幕喚醒與 iOS 恢復
├── settings/  # App 設定與浮水印
├── i18n/      # 9 種語言的強型別文字目錄
├── theme/     # 淺色與深色主題
├── hooks/     # 工作階段與工作區狀態
└── ui/        # 編碼、解碼與調整頁
tests/         # 單元、迴路、雜訊與同步測試，以及其他軟體產生的黃金 WAV
```

---

## 自行建置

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

# 執行完整 Vitest 測試套件（含外部黃金 WAV 交叉驗證、迴路、同步強韌性、WEFAX、AVOXA 與縮圖測試）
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
