# Avocado SSTV Studio

**English** | [繁體中文](./README.zh-TW.md)

**Live Demo (PWA)**: https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

An offline-capable, pure client-side Progressive Web App (PWA) for **Slow-Scan Television (SSTV)** and **WEFAX (HF Radiofax, Monochrome & Color)** encoding and real-time decoding across desktop and mobile browsers (iOS Safari, Android Chrome, and desktop Chromium/Firefox/Safari).

Built with a zero-dependency TypeScript DSP core, `AudioWorklet` microphone capture, and Web Worker audio processing — no backend server, no external CDN requests, and full offline functionality once installed.

---

## Screenshots

### Desktop Decoder (Real-Time Auto VIS + Cubehelix Waterfall)
![Desktop Decoder](./docs/screenshots/en-desktop-decoder.png)

### Desktop Composer (Multi-Layer Canvas + LoHalo WYSIWYG Sharpen Preview)
![Desktop Composer](./docs/screenshots/en-desktop-composer.png)

### Mobile PWA (Responsive Sumi Dark Mode)
<p align="center">
  <img src="./docs/screenshots/en-mobile-decoder.png" alt="Mobile Decoder (Dark Mode)" width="340" />
</p>

---

## Key Features

- **28 SSTV Modes**: Full transmit (TX) and receive (RX) support across Robot B&W, Robot Color, Martin, Scottie, PD, and Wraase SC2 families.
- **WEFAX / HF Radiofax (Monochrome & Color)**:
  - Supports **IOC 576** (`1809 px`), **IOC 576 Color**, **IOC 288** (`905 px`), and **IOC 288 Color** at **60 / 90 / 120 / 240 LPM** (HamFax / Fldigi-compatible line-sequential R→G→B color transmission).
  - Automatic APT tone detection (`300 Hz` IOC 576, `675 Hz` IOC 288, `200 Hz` Color Start, `450 Hz` Stop), auto-polarity Phasing lock, and compact `Int16Array` raw frequency storage for long charts up to 2400 lines.
  - Interactive **Tap-to-Align Left Edge**, **Single-Tear Split Phase Rescue**, **RGB Line Order (`0 / +1 / +2`)** recovery, and image-based **One-Click Auto Slant** with 2× interactive preview LOD and lossless 1:1 export.
  - Semi-decoupled `1809 px` WEFAX Composer artboard with customizable output line height, high-contrast weather chart enhancement, B/W inversion, and gapless 60-second segmented TX playback.
- **AVOXA (Experimental)**: The project's own fast image protocol with 13 modes from 7 to 144 seconds. The received picture appears blurred at first and becomes sharper as more data arrives.
- **Pure TypeScript DSP Engine (`src/dsp/`)**:
  - Complex baseband (I/Q) FM demodulation with Kaiser/Hann-windowed FIR filtering.
  - Automatic VIS code detection with even-parity validation, plus free-run manual mode monitoring with lossless Manual Capture rescue.
  - Flywheel horizontal sync tracking, weak-signal lock hardening, interference re-lock, and dynamic slant estimation.
  - Lossless post-decode redraw from raw demodulated frequencies with real-time **Slant (ppm)**, **Horizontal Phase (ms)**, and **Vertical Roll (circular row shift)** fine-tuning.
  - High-quality downscaling (**LoHalo**, **Lanczos3**, **Mitchell**, **Area**) and luminance-only unsharp-mask sharpening with 100% WYSIWYG TX preview.
- **Cross-Platform Audio Pipeline (`src/audio/`)**:
  - `AudioWorklet`-based low-latency microphone capture with echo cancellation, noise suppression, and AGC disabled, plus sliding-interval audio dropout detection.
  - Dynamic runtime sample rate adaptation (44.1 kHz, 48 kHz, or any OS hardware rate).
  - Web Worker isolation for SSTV/WEFAX/AVOXA encoding, real-time decoding, and fast offline WAV decoding.
  - iOS Safari lock-screen / background interruption recovery (`AudioContext` recreation) and Screen Wake Lock support.
- **Multi-Layer Image Composer (`src/ui/composer/`)**:
  - Konva-based logical canvas with magnetic snap guides, multi-layer images/text, two-finger pinch-zoom & pan on mobile, and built-in NTSC color bar test pattern generator.
  - Direct speaker playback, WAV file export, and pure-software internal Loopback test.
- **Adaptive Workspace & Visuals**:
  - Decode (default), Encode, and Adjust pages on desktop and mobile; switching between Decode and Encode automatically releases the microphone or stops playback.
  - **Spectrum & Waterfall**: Live 800–2600 Hz spectrum line (300–2700 Hz for AVOXA) with Dave Green Cubehelix waterfall spectrogram, VU meter, sample rate, and 1200/1500/1900/2300 Hz reference markers.
  - **9 UI Languages & Dark Mode**: English (default), 繁體中文, 简体中文, 日本語, Deutsch, Español, 한국어, Français, and Русский; system-aware Light/Dark theme with manual override.

---

## Supported Modes

### SSTV (28 Modes)

| Family | Modes | Resolution | Color Encoding |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B&W | 160×120 / 320×240 | Grayscale |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160×120 / 320×240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320×256 / 320×128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320×256 / 320×128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320×256 up to 800×616 | Dual-line YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320×128 / 320×256 | R-G-B |

### WEFAX / HF Radiofax (4 Modes)

| Mode | Width | Height (Lines) | Speeds (LPM) | Color / APT Start |
| --- | --- | --- | --- | --- |
| **IOC 576** | 1809 px | Variable (up to 2400) | 60, 90, 120, 240 | Grayscale (`300 Hz` Start / `450 Hz` Stop) |
| **IOC 576 Color** | 1809 px | Variable (up to 2400) | 60, 90, 120, 240 | Line-sequential R-G-B (`300 Hz` TX; `300/200 Hz` RX) |
| **IOC 288** | 905 px | Variable (up to 2400) | 60, 90, 120, 240 | Grayscale (`675 Hz` Start / `450 Hz` Stop) |
| **IOC 288 Color** | 905 px | Variable (up to 2400) | 60, 90, 120, 240 | Line-sequential R-G-B (`675 Hz` TX; `675/200 Hz` RX) |

### AVOXA (13 Modes, Experimental)

AVOXA is this project's own image protocol: both sides need this app. It fills about 500–2500 Hz, needs no slant or phase adjustment, and can be joined mid-transmission.

| Mode | Transmission Time | Resolution at 4:3 |
| --- | --- | --- |
| **UQ47S** (default) | 47 s | 640×480 |
| **UQ96S** | 96 s | 960×720 |
| **UQ144S** | 144 s | 1280×960 |
| **UQ9** | 9 s | 320×240 |
| **UQ13** | 13 s | 320×240 |
| **UQ47** | 47 s | 640×480 |
| **UQ64** | 64 s | 640×480 |
| **UQ96** | 96 s | 960×720 |
| **UQ144** | 144 s | 1280×960 |
| **BW7** (black & white) | 7 s | 320×240 |
| **BW28** (black & white) | 29 s | 640×480 |
| **BW60** (black & white) | 61 s | 960×720 |
| **BW90** (black & white) | 90 s | 1280×960 |

The UQ modes are in color. Every mode is also available in 3:4, 16:9 and 1:1. Small text may be unreadable in the 320×240 modes.

The picture is sent as analog frequencies: contours are slightly soft but even, without compression blocks. Shortly after the reception, the app replaces the picture with a refined version free of ripples and grain. The S modes give up a little fine detail for cleaner skies and backgrounds. The BW modes send lightness only, which saves about 40% of the time of an S mode of the same size; colors of similar lightness look alike in them.

---

## Project Structure

```text
src/
├── dsp/       # Pure TypeScript DSP core (zero DOM/React dependencies)
│   ├── avoxa/ # AVOXA analog picture codec, modem, header error correction & live decoder
│   └── wefax/ # Independent WEFAX encoder, APT/Phasing/Color decoder, Auto Slant & redraw
├── audio/     # AudioWorklet capture, Web Worker orchestration, Wake Lock & session policy
├── i18n/      # Type-safe 8-language catalog and provider
├── theme/     # System-aware Light/Dark theme provider
├── hooks/     # React session & responsive workspace hooks
└── ui/        # Composer canvas, Decoder view, Cubehelix waterfall & capture rescue modal
tests/         # Vitest unit, loopback, sync resilience, WEFAX, AVOXA, and external golden WAV tests
docs/          # Documentation assets & screenshots
public/        # PWA icons and favicon
```

---

## Getting Started

### Prerequisites

- Node.js 20+ and npm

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

# Run full Vitest suite (golden WAV cross-validation, loopback, sync resilience, WEFAX, resampling)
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

Cubic 11 and Galmuri9 are bundled unmodified. The VGA font was only converted from WOFF to WOFF2; its glyphs are unchanged. The license texts are included in every build and linked in the app under **Settings → Pixel font licenses**.

IBM is a trademark of International Business Machines Corporation. The name only describes where the letter shapes come from; this project is not affiliated with or endorsed by IBM.
