# Avocado SSTV Studio

**English** | [繁體中文](./README.zh-TW.md)

**Live Demo (PWA)**: https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/

An offline-capable, pure client-side Progressive Web App (PWA) for **Slow-Scan Television (SSTV)** encoding and real-time decoding across desktop and mobile browsers (iOS Safari, Android Chrome, and desktop Chromium/Firefox/Safari).

Built with a zero-dependency TypeScript DSP core, `AudioWorklet` microphone capture, and Web Worker audio processing — no backend server, no external CDN requests, and full offline functionality once installed.

---

## Key Features

- **28 SSTV Modes**: Full transmit (TX) and receive (RX) support across Robot B&W, Robot Color, Martin, Scottie, PD, and Wraase SC2 families.
- **Pure TypeScript DSP Engine (`src/dsp/`)**:
  - Complex baseband (I/Q) FM demodulation with Kaiser/Hann-windowed FIR filtering.
  - Automatic VIS code detection with even-parity validation, plus free-run manual mode monitoring.
  - Flywheel horizontal sync tracking and dynamic slant estimation to handle clock drift and signal fading.
  - Lossless post-decode redraw from raw demodulated frequencies with real-time **Slant (ppm)** and **Horizontal Phase (ms)** fine-tuning.
  - High-quality downscaling (**LoHalo**, **Lanczos3**, **Mitchell**, **Area**) and luminance-only unsharp-mask sharpening with 100% WYSIWYG TX preview.
- **Cross-Platform Audio Pipeline (`src/audio/`)**:
  - `AudioWorklet`-based low-latency microphone capture with echo cancellation, noise suppression, and AGC disabled.
  - Dynamic runtime sample rate adaptation (44.1 kHz, 48 kHz, or any OS hardware rate).
  - Web Worker isolation for SSTV encoding and offline WAV decoding.
  - iOS Safari lock-screen / background interruption recovery (`AudioContext` recreation) and Screen Wake Lock support.
- **Multi-Layer Image Composer (`src/ui/composer/`)**:
  - Konva-based 720px logical canvas with magnetic snap guides, multi-layer images/text, two-finger pinch-zoom & pan on mobile, and built-in NTSC color bar test pattern generator.
  - Direct speaker playback, WAV file export, and pure-software internal Loopback test.
- **Adaptive Workspace & Visuals**:
  - **Desktop**: Three modes — Decode (default), Encode, and Simultaneous (with acoustic TX monitor tagging so self-transmitted frames never pollute your capture gallery).
  - **Mobile**: Two mutually exclusive modes — Decode and Encode — automatically releasing audio hardware when switching to avoid mobile duplex conflicts.
  - **Spectrum & Waterfall**: Live 800–2600 Hz spectrum line with Dave Green Cubehelix waterfall spectrogram, VU meter, sample rate, and 1200/1500/1900/2300 Hz reference markers.
  - **8 UI Languages & Dark Mode**: English (default), 繁體中文, 简体中文, 日本語, Deutsch, Español, 한국어, and Français; system-aware Light/Dark theme with manual override.

---

## Supported SSTV Modes (28)

| Family | Modes | Resolution | Color Encoding |
| --- | --- | --- | --- |
| **Robot B&W** | Robot 8, 12, 24, 36 B/W | 160x120 / 320x240 | Grayscale |
| **Robot Color** | Robot 12, 24, 36, 72 Color | 160x120 / 320x240 | YUV 4:2:0 / 4:2:2 |
| **Martin** | Martin M1, M2, M3, M4 | 320x256 / 320x128 | G-B-R |
| **Scottie** | Scottie S1, S2, S3, S4, DX | 320x256 / 320x128 | G-B-R |
| **PD** | PD50, PD90, PD120, PD160, PD180, PD240, PD290 | 320x256 up to 800x616 | Dual-line YCrCb |
| **Wraase SC2** | SC2-30, SC2-60, SC2-120, SC2-180 | 320x128 / 320x256 | R-G-B |

---

## Project Structure

```text
src/
├── dsp/       # Pure TypeScript DSP core (zero DOM/React dependencies)
│              # FM demodulator, VIS & sync tracker, encoder, resampler, sharpener, WAV I/O
├── audio/     # AudioWorklet capture, Web Worker orchestration, Wake Lock & session policy
├── i18n/      # Type-safe 8-language catalog and provider
├── theme/     # System-aware Light/Dark theme provider
├── hooks/     # React session & responsive workspace hooks
└── ui/        # Composer canvas, Decoder view, Cubehelix waterfall & capture queue
tests/         # Vitest unit, loopback, sync resilience, and external golden WAV tests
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

# Run full Vitest suite (golden WAV cross-validation, loopback, sync resilience, resampling)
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
- **[robot36](https://github.com/xdsopl/robot36)** by Ahmet Inan (0BSD) — Complex baseband FM demodulation, FIR filter design, and live scanline sync concepts
- **[slowrx](https://github.com/windytan/slowrx)** by Oona Räisänen / OH2EIQ (ISC) — Flywheel sync and slant estimation concepts
- **[pySSTV](https://github.com/dnet/pySSTV)** by Andras Veres-Szentkiralyi (MIT) — Mode timing cross-checks and independent golden WAV test fixtures (`tests/fixtures/`)

All DSP and frontend code in this repository is written from scratch in TypeScript.

---

## License

Copyright (C) 2026 SlicedAvocado

This program is free software: you can redistribute it and/or modify it under the terms of the **GNU Affero General Public License** as published by the Free Software Foundation, either version 3 of the License, or (at your option) any later version.

See [LICENSE](./LICENSE) for the full license text.
