# Avocado SSTV Studio

**English** | [繁體中文](./README.zh-TW.md)

Heads-up: this is a little project vibe-coded by a total outsider with some pointers from people who actually know their stuff. It started out purely for fun with two of the world's super smart AI models—Gemini handled the initial UI, functionality, and the AvocadoSSTV 95 theme, and Claude built Avoxa mode. As the features kept piling up, I sank more time and burned more tokens than planned, so I figured I might as well deploy it and share it around. If you try it and have feedback, don't be shy.

**Live demo (PWA)**: https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

A browser app for sending and receiving pictures as sound. It supports **SSTV**, **WEFAX** (HF weather fax) and **AVOXA**, an experimental picture format made for this project.

It runs on desktop and mobile browsers, without a server. It can be added to the home screen and then works offline.

Includes an optional **AvocadoSSTV 95** theme (switchable from the theme menu) styled after Windows 95, it looks super great, and it also supports both desktop and mobile UI, just go try it.

![AvocadoSSTV 95 — Encode](./docs/screenshots/en-desktop-win95-encode.webp)

![AvocadoSSTV 95 — Live Decode](./docs/screenshots/en-desktop-win95-decode.webp)

<p align="center">
  <img src="./docs/screenshots/en-mobile-win95-decode.webp" alt="AvocadoSSTV 95 on mobile" width="320" />
</p>

| | Modes | |
| --- | --- | --- |
| **SSTV** | 28 | Robot, Martin, Scottie, PD, Wraase SC2 |
| **WEFAX** | 4 | IOC 576 and IOC 288, in black and white or color |
| **AVOXA** | 13 | This project's own format, 7 to 144 seconds |

---

## AVOXA (experimental)

AVOXA is a picture format of our own for the same voice channel that SSTV uses. In about the same time as an SSTV mode it sends a picture with a higher resolution:

| SSTV | AVOXA |
| --- | --- |
| PD50: 320×256, 51 s | UQ47S: 640×480, 47 s |
| PD160: 512×400, 162 s | UQ144S: 1280×960, 144 s |

The same test card, received from a clean WAV file and in a simulation with noise at an average SNR of 10 dB and 0 dB:

**PD50 and UQ47S**

![PD50 and AVOXA UQ47S: clean, 10 dB and 0 dB](./docs/avoxa/uq47s-pd50.webp)

**PD160 and UQ144S**

![PD160 and AVOXA UQ144S: clean, 10 dB and 0 dB](./docs/avoxa/uq144s-pd160.webp)

The same test card with half of the signal missing: in the top row the whole first half is lost, in the bottom row the loss is spread over 8 even gaps. Where there is signal, the SNR is 15 dB on average:

![PD50, UQ47S, PD160 and UQ144S: first half lost in the top row, half lost in even gaps in the bottom row](./docs/avoxa/half-lost.webp)

*The noise in these examples is not evenly distributed.*

**Pros**
- More detail in the same time, so small text is easier to read
- No slant or position to correct
- The whole picture is visible early and becomes sharper; you can also join mid-transmission
- With a strong signal, text edges are clearly sharper
- With half of the signal lost, you can still roughly make out the whole picture, at lower quality

**Cons**
- Both sides need this app
- Instead of plain analog noise, AVOXA shows more grain, color blotches and smeared areas
- Not yet tested on the HF bands

| Resolution at 4:3 | Color | Color, more fine detail | Black & white |
| --- | --- | --- | --- |
| 320×240 | UQ9 (9 s), UQ13 (13 s) | – | BW7 (7 s) |
| 640×480 | UQ47S (47 s, default) | UQ47 (47 s), UQ64 (64 s) | BW28 (29 s) |
| 960×720 | UQ96S (96 s) | UQ96 (96 s) | BW60 (61 s) |
| 1280×960 | UQ144S (144 s) | UQ144 (144 s) | BW90 (90 s) |

Every mode is also available in 3:4, 16:9 and 1:1. The S modes send a little less fine detail for cleaner skies and backgrounds.

How encoding and decoding work in detail: [AVOXA technical description](./docs/avoxa/SPEC.md)

---

## Screenshots

### Receive
Live picture, spectrum and Cubehelix waterfall. The mode is detected automatically.

![Live AVOXA reception](./docs/screenshots/en-desktop-decoder.webp)

### Compose and send
Combine pictures and text in layers, then play the sound or export a WAV file.

![Composer](./docs/screenshots/en-desktop-composer.webp)

### Adjust
Correct slant, phase, or vertical roll after reception, enlarge, add a watermark, and export. Simple tears can be repaired in the app as well. A picture can also be saved as an AvoRAW file, which keeps the original data, and imported later to adjust it again.

![Adjust page](./docs/screenshots/en-desktop-adjust.webp)

### On the phone
<p align="center">
  <img src="./docs/screenshots/en-mobile-decoder.webp" alt="Receiving Robot 36 on a phone in light mode" width="340" />
</p>

---

## Quick start

- **Receive:** open **Decode**, choose SSTV, WEFAX or AVOXA, and press **Start Live RX**. Hold the device to the speaker, or choose a virtual audio device. Recordings can be opened with **Load Audio File**.
- **Send:** open **Encode**, add a picture, choose a mode, and press **Transmit Audio** or **Export WAV**.
- **Finish:** received pictures open in **Adjust**, where you can correct, enlarge, watermark, save or answer them. **RAW** saves the received signal as well, so the picture can be imported and corrected again later.

---

## Features

**Receiving**
- Automatic VIS detection, sync that survives weak signals and interference, and automatic slant correction
- Manual mode and capture for transmissions whose start was missed
- Lossless redraw after reception: slant, phase and vertical position can be corrected and tears repaired without a new recording
- The microphone is used without echo cancellation, noise suppression or automatic gain

**Weather fax**
- Automatic start, phasing and stop; charts of up to 2400 lines
- Tap to align the left edge, repair tears, fix the RGB line order, and correct slant with one click
- Own composer format with adjustable height, chart contrast enhancement and inversion

**Composing**
- Layers for pictures and text, snap guides, pinch zoom, undo and an NTSC test pattern
- High-quality downscaling (LoHalo, Lanczos3, Mitchell, Area) and sharpening, with a preview of the exact pixels that are sent

**Saving**
- PNG, JPG, copy and share, with optional 2×/3×/4× enlargement
- Watermark bar outside the picture with mode, time, callsign and note, in pixel fonts (Cubic 11, VGA 8×16, Galmuri9) or smooth text

**Everywhere**
- 9 languages: English, 繁體中文, 简体中文, 日本語, Deutsch, Español, 한국어, Français, Русский
- Light, dark, and AvocadoSSTV 95 themes, screen kept awake while receiving, recovery after interruptions on iOS

---

## SSTV and WEFAX modes

### SSTV (28 modes)

| Family | Modes | Resolution | Color encoding |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B&W | 160×120 / 320×240 | Grayscale |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160×120 / 320×240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320×256 / 320×128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320×256 / 320×128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320×256 up to 800×616 | Dual-line YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320×128 / 320×256 | R-G-B |

### WEFAX / HF radiofax (4 modes)

All modes run at 60, 90, 120 or 240 LPM with up to 2400 lines and stop at `450 Hz`. The color modes send R, G and B lines in turn, compatible with HamFax and Fldigi.

| Mode | Width | APT start |
| --- | --- | --- |
| **IOC 576** | 1809 px | `300 Hz` |
| **IOC 576 Color** | 1809 px | TX `300 Hz`; RX `300/200 Hz` |
| **IOC 288** | 905 px | `675 Hz` |
| **IOC 288 Color** | 905 px | TX `675 Hz`; RX `675/200 Hz` |

---

## Under the hood

The signal processing is written from scratch in TypeScript, without any DSP library. It has no browser dependencies, so all of it is tested in Node. Capture runs in an `AudioWorklet`, encoding and decoding in Web Workers, and the interface is built with React and Konva.

```text
src/
├── dsp/       # Signal processing: SSTV, resampling, sharpening (no DOM or React)
│   ├── avoxa/ # AVOXA picture codec, modem, live decoder and refinement
│   └── wefax/ # WEFAX encoder, decoder, automatic slant and redraw
├── audio/     # Microphone capture, workers, wake lock and iOS recovery
├── settings/  # App settings and watermark
├── i18n/      # Type-safe catalogs for 9 languages
├── theme/     # Light, dark and AvocadoSSTV 95 themes
├── hooks/     # Session and workspace state
└── ui/        # Encode, Decode and Adjust pages
tests/         # Unit, loopback, noise and sync tests, golden WAV files from other software
```

---

## Run it yourself

### Prerequisites

- Node.js 22.12+ and npm

### Install & Run Locally

```bash
npm install
npm run dev
```

### Build & Preview Production PWA

```bash
npm run build
npm run preview
```

### Verification Commands

```bash
# Type-check both standalone DSP (tsconfig.dsp.json) and full app
npm run typecheck

# Run full Vitest suite (golden WAV cross-validation, loopback, sync resilience, WEFAX, AVOXA, resampling)
npm test
```

### Testing on Mobile Devices over LAN (HTTPS)

Browsers require a Secure Context (`https://` or `localhost`) to access the microphone (`getUserMedia`), `AudioWorklet`, and Service Workers.

`vite.config.ts` automatically enables HTTPS when `.certs/key.pem` and `.certs/cert.pem` exist:

```bash
mkdir -p .certs
openssl req -x509 -newkey rsa:2048 -sha256 -days 7 -nodes \
  -keyout .certs/key.pem -out .certs/cert.pem \
  -subj "/CN=<YOUR_LAN_IP>" \
  -addext "subjectAltName=IP:<YOUR_LAN_IP>,DNS:localhost"

npm run build
npx vite preview --host <YOUR_LAN_IP> --port 4173
```

Then open `https://<YOUR_LAN_IP>:4173/` on your phone and accept the temporary self-signed certificate warning. `.certs/` is excluded by `.gitignore`.

---

## Acknowledgments

DSP timing specifications, demodulation architecture, and cross-validation test vectors were developed with reference to the following open-source projects and standards:

- **N7CXI (Dayton Paper, 2000)** — *Proposal for SSTV Mode Specifications*
- **WMO-No. 386** — *Manual on the Global Telecommunication System (Radiofacsimile / WEFAX standard)*
- **[robot36](https://github.com/xdsopl/robot36)** by Ahmet Inan (0BSD) — Complex baseband FM demodulation, FIR filter design, and live scanline sync concepts
- **[slowrx](https://github.com/windytan/slowrx)** by Oona Räisänen / OH2EIQ (ISC) — Flywheel sync and slant estimation concepts
- **[pySSTV](https://github.com/dnet/pySSTV)** by Andras Veres-Szentkiralyi (MIT) — Mode timing cross-checks and independent golden WAV test fixtures (`tests/fixtures/`)
- **[Fldigi](https://sourceforge.net/projects/fldigi/)** & **[HamFax](https://sourceforge.net/projects/hamfax/)** — WEFAX APT/Phasing workflow and line-sequential R-G-B color radiofax conventions

All DSP and frontend code in this repository is written from scratch in TypeScript.

---

## License

Copyright (C) 2026 SlicedAvocado

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU Affero General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

See [LICENSE](./LICENSE) for the full license text.

### Third-party fonts

The pixel fonts for the watermark in `src/assets/fonts/` are separate works. They are **not** covered by the AGPL and keep their own licenses:

| Font | Copyright | License |
|---|---|---|
| [Cubic 11](https://github.com/ACh-K/Cubic-11) | © 2022–2025 ACh, © 2022 Cubic 11 Project Authors | [SIL OFL 1.1](./src/assets/fonts/LICENSE-Cubic-11.txt) |
| [Galmuri9](https://github.com/quiple/galmuri) | © 2019–2025 Lee Minseo (quiple) | [SIL OFL 1.1](./src/assets/fonts/LICENSE-Galmuri9.txt) |
| [WebPlus IBM VGA 8x16](https://int10h.org/oldschool-pc-fonts/) | © 2020 VileR (The Ultimate Oldschool PC Font Pack v2.2) | [CC BY-SA 4.0](./src/assets/fonts/LICENSE-WebPlus-IBM-VGA-8x16.txt) |
| [Pixelated MS Sans Serif (98.css)](https://github.com/jdan/98.css) | © 2020 Jordan Scales | [MIT](./src/assets/fonts/LICENSE-98css-MS-Sans-Serif.txt) |

Cubic 11 and Galmuri9 are bundled unmodified. The VGA font was only converted from WOFF to WOFF2; its glyphs are unchanged. The license texts are included in every build and linked in the app under **Settings → Pixel font licenses**.

IBM is a trademark of International Business Machines Corporation. The name only describes where the letter shapes come from; this project is not affiliated with or endorsed by IBM.
