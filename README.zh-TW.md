# Avocado SSTV Studio

[English](./README.md) | **繁體中文**

使用須知：本專案是一個超級外行靠著內行指點vibe出來的神奇小項目，本來也是出於娛樂目的，聯合了兩個世界前三大super smart智慧體做出來的，不過後面功能越加越多，投入的時間也越來越多，Token也越燒越多就想說乾脆丟上來部署著玩，所以如果你用了有什麼意見可以提出來，別害羞

**線上體驗（PWA）**：https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

在瀏覽器中用聲音收發圖片的 App，支援 **SSTV**、**WEFAX**（短波天氣傳真），以及本專案自製的實驗性圖傳格式 **AVOXA**。

電腦和手機瀏覽器都能使用，不需要伺服器；加到主畫面後可以離線執行。

內建可選的 **AvocadoSSTV 95** 主題（可從主題選單切換），採用 Windows 95 風格並提供經典灰與深色兩種配色。超級好看，快去玩玩，桌面端和移動端都有做適配

![AvocadoSSTV 95 — 編碼頁](./docs/screenshots/zh-tw-desktop-win95-encode.webp)

![AvocadoSSTV 95 — 即時解碼頁](./docs/screenshots/zh-tw-desktop-win95-decode.webp)

<p align="center">
  <img src="./docs/screenshots/zh-tw-mobile-win95-decode.webp" alt="手機版 AvocadoSSTV 95 即時解碼" width="320" />
</p>

| | 模式數 | |
| --- | --- | --- |
| **SSTV** | 28 | Robot、Martin、Scottie、PD、Wraase SC2 |
| **WEFAX** | 4 | IOC 576 與 IOC 288，黑白或彩色 |
| **AVOXA** | 13 | 本專案自製的格式，7 到 144 秒 |

---

## AVOXA（實驗性）

AVOXA 是本專案自製的圖傳格式，和 SSTV 使用同樣的語音頻道。在差不多的時間內，可以傳送解析度更高的圖片：

| SSTV | AVOXA |
| --- | --- |
| PD50：320×256，51 秒 | UQ47S：640×480，47 秒 |
| PD160：512×400，162 秒 | UQ144S：1280×960，144 秒 |

同一張測試卡，分別以完全乾淨的 WAV，以及平均 SNR 10 dB、0 dB 的模擬雜訊環境接收：

**PD50 與 UQ47S**

![PD50 與 AVOXA UQ47S：乾淨、10 dB、0 dB](./docs/avoxa/uq47s-pd50.webp)

**PD160 與 UQ144S**

![PD160 與 AVOXA UQ144S：乾淨、10 dB、0 dB](./docs/avoxa/uq144s-pd160.webp)

同一張測試卡，但有一半的信號收不到：上排丟掉整個前半段，下排的斷訊平均分成 8 段。有信號的地方平均 SNR 15 dB：

![PD50、UQ47S、PD160、UQ144S：上排丟掉前半段，下排平均丟掉一半](./docs/avoxa/half-lost.webp)

*示意圖的雜訊並非平均分布。*

**優點**
- 同樣的時間能傳更多細節，小字比較容易辨識
- 不需要校正傾斜或位置
- 很快就能看到整張圖，再逐漸變清晰；也可以中途加入接收
- 信號強時文字邊緣能明顯較銳利
- 丟了一半的信號還是能在品質降低的情況下看個大概

**缺點**
- 收發雙方都要使用本 App
- 相比純類比的雜訊，Avoxa模式取而代之的是會有較多噪點、色斑和塗抹痕跡
- 尚未在短波頻段上實測

| 4:3 解析度 | 彩色 | 彩色，細節較多 | 黑白 |
| --- | --- | --- | --- |
| 320×240 | UQ9（9 秒）、UQ13（13 秒） | – | BW7（7 秒） |
| 640×480 | UQ47S（47 秒，預設） | UQ47（47 秒）、UQ64（64 秒） | BW28（29 秒） |
| 960×720 | UQ96S（96 秒） | UQ96（96 秒） | BW60（61 秒） |
| 1280×960 | UQ144S（144 秒） | UQ144（144 秒） | BW90（90 秒） |

所有模式另有 3:4、16:9 與 1:1 比例。S 模式少傳一點細節，換取更乾淨的天空與底色。

完整的編碼與解碼技術細節請見 [AVOXA 技術說明](./docs/avoxa/SPEC.zh-TW.md)。

---

## 介面截圖

### 接收
即時畫面、頻譜與 Cubehelix 瀑布圖，模式自動偵測。

![AVOXA 即時接收](./docs/screenshots/zh-tw-desktop-decoder.webp)

### 排版與發射
用圖層組合圖片和文字，再直接播放聲音或匯出 WAV。

![編碼頁](./docs/screenshots/zh-tw-desktop-composer.webp)

### 調整
收完圖後校正傾斜、相位或垂直位置，並進行放大、加浮水印與匯出。簡單的斷層也可以直接在軟體內修復。圖片可以存成保留原始資料的 AvoRAW 檔，之後再匯入做二次調整。

![調整頁](./docs/screenshots/zh-tw-desktop-adjust.webp)

### 手機
<p align="center">
  <img src="./docs/screenshots/zh-tw-mobile-decoder.webp" alt="手機淺色模式下接收 Robot 36" width="340" />
</p>

---

## 快速上手

- **接收：** 開啟「解碼」，選擇 SSTV、WEFAX 或 AVOXA，按「開始即時收音」。把裝置靠近喇叭，或選擇虛擬音源；也可以直接載入錄音檔。
- **發射：** 開啟「編碼」，加入圖片並選擇模式，再播放聲音或匯出 WAV。
- **完成：** 收到的圖片會在「調整」頁開啟，可以校正、放大、加浮水印、儲存或回覆。按「RAW」可連同原始訊號一起儲存，之後匯入就能繼續校正。

---

## 功能

**接收**
- 自動偵測 VIS，在微弱訊號和干擾下仍能維持同步，並自動校正傾斜
- 錯過開頭時，可手動指定模式並擷取畫面
- 收完後可無損重繪，不必重新錄音就能調整傾斜、相位和垂直位置，或手動修復斷層
- 麥克風收音不經過回音消除、降噪或自動增益

**天氣傳真**
- 自動偵測開始、相位與停止，圖長最多 2400 列
- 點選即可對齊左邊界、修復斷層、修正 RGB 行序，以及一鍵校正傾斜
- 專用的排版畫布，可調整高度、加強天氣圖對比與黑白反相

**排版**
- 圖片與文字圖層、對齊參考線、雙指縮放、復原，以及 NTSC 測試圖
- 高品質縮圖（LoHalo、Lanczos3、Mitchell、Area）與銳化，預覽就是實際發射的像素

**儲存**
- PNG、JPG、複製與分享，可選 2×／3×／4× 放大
- 浮水印加在圖片外側，可顯示模式、時間、呼號與備註，提供點陣字型（Cubic 11、VGA 8×16、Galmuri9）或平滑字型

**介面**
- 9 種語言：English、繁體中文、简体中文、日本語、Deutsch、Español、한국어、Français、Русский
- 淺色、深色與 AvocadoSSTV 95 主題、接收時保持螢幕開啟、iOS 中斷後自動恢復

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
├── theme/     # 淺色、深色與 AvocadoSSTV 95 主題
├── hooks/     # 工作階段與工作區狀態
└── ui/        # 編碼、解碼與調整頁
tests/         # 單元、迴路、雜訊與同步測試，以及其他軟體產生的黃金 WAV
```

---

## 自行建置

### 環境需求

- Node.js 22.12+ 與 npm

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
| [Pixelated MS Sans Serif (98.css)](https://github.com/jdan/98.css) | © 2020 Jordan Scales | [MIT](./src/assets/fonts/LICENSE-98css-MS-Sans-Serif.txt) |

Cubic 11 與 Galmuri9 未經修改直接收錄；VGA 字型僅由 WOFF 轉換為 WOFF2，字形未變更。授權全文會隨每次建置一併發布，並可由程式內的 **設定 → 點陣字型授權** 開啟。

IBM 為 International Business Machines Corporation 之商標，此處僅用於說明字形來源；本專案與 IBM 無任何關聯，亦未獲其背書。
