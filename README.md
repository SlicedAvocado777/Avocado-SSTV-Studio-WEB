# Avocado SSTV Studio

**English** | [繁體中文](./README.zh-TW.md)

**Send and receive pictures as sound, right in your browser.** SSTV, HF weather fax, and **AVOXA**, a new picture protocol that is faster and sharper than classic SSTV.

### [▶ Open the app](https://slicedavocado777.github.io/Avocado-SSTV-Studio-WEB/)

Nothing to install, no account, no server. Hold a phone to a radio or a speaker and the picture appears. The app works on desktop and mobile browsers, can be added to the home screen, and then runs offline. Pictures and audio never leave your device.

![Adjust page with a 1280×960 AVOXA picture](./docs/screenshots/en-desktop-adjust.webp)

*The project's test card, received with AVOXA UQ144S: 1280×960 in 144 seconds, through simulated noise (20 dB SNR).*

| | Modes | For |
| --- | --- | --- |
| **AVOXA** | 13 | Fast, detailed pictures between two users of this app |
| **SSTV** | 28 | Contacts with every other SSTV station: Robot, Martin, Scottie, PD, Wraase |
| **WEFAX** | 4 | HF weather charts, in black and white or color |

---

## AVOXA: the same picture in a fraction of the time

Classic SSTV draws one line after the other, so every fade or crackle leaves a scar across the picture. AVOXA was designed from scratch for the same voice channel, and it shows. Here is the same test card over the same simulated fading HF channel:

![Robot 36 and PD120 compared with AVOXA UQ9 and UQ47S on a fading channel](./docs/avoxa/fading.webp)

**A 640×480 picture in 47 seconds instead of about two minutes. A 320×240 picture in 9 seconds instead of 37.** No torn lines, no slant, nothing to align.

| Compared modes | Time | Resolution | Good signal (20 dB) | Weak signal (10 dB) | Fading (15 dB) |
| --- | --- | --- | --- | --- | --- |
| Robot 36 | 37 s | 320×240 | 0.61 | 0.41 | 0.35 |
| **AVOXA UQ9** | **9 s** | 320×240 | **0.65** | **0.54** | **0.53** |
| PD120 | 127 s | 640×496 | 0.69 | 0.47 | 0.36 |
| **AVOXA UQ47S** | **47 s** | 640×480 | **0.84** | **0.68** | **0.69** |
| PD290 | 290 s | 800×616 | 0.82 | 0.61 | 0.49 |
| **AVOXA UQ144S** | **144 s** | **1280×960** | **0.92** | **0.76** | **0.77** |

Similarity to the original (SSIM, 1.00 = identical), averaged over four random channels.

<details>
<summary>How this was measured</summary>

- Every mode sent the test card above through this app's own encoder, channel simulator and decoder. All received pictures were compared with the original at 640×480.
- All signals had the same **peak** power, the limit of a real SSB transmitter. This is the stricter choice for AVOXA, whose signal has higher peaks than SSTV.
- SNR refers to 3 kHz of noise bandwidth. The fading channel has two paths 1 ms apart and 0.35 Hz Doppler spread. In some fading runs the start of an SSTV signal was missed; those runs are left out of the SSTV averages.
- This is one picture and one metric, in a simulation. By PSNR, a pixel-by-pixel measure, the gaps are smaller, and at 20 dB PD290 is ahead of UQ47S (20.4 to 18.4 dB).
- `tests/avoxa_benchmark.test.ts` checks AVOXA against Robot 36 and PD120 with a different picture.

</details>

### The whole picture within seconds

You do not wait for the last line. After a few seconds the whole picture is there, blurred, and it becomes sharper until the end:

![The same AVOXA UQ47S reception after 5, 12, 24 and 47 seconds](./docs/avoxa/progress.webp)

### Why it works

- **Coarse to fine.** The picture is sent as analog frequency components, the large shapes first. Noise adds a little grain instead of blocks or a sudden loss of the picture.
- **Uses the whole voice channel.** The signal fills about 500–2500 Hz, and an equalizer compensates for echoes and fading in every 0.16 s block.
- **No manual alignment.** Mode, size, tuning error and sound card clock are detected and corrected. Late listeners can join mid-transmission.
- **Refined after reception.** The app then removes remaining ripples and grain, right on your device.

### What to know first

- AVOXA is **experimental**, and both sides need this app. For everyone else, use SSTV.
- It has been tested in simulations and from speaker to microphone, but not yet on the HF bands. [Reports are welcome](https://github.com/SlicedAvocado777/Avocado-SSTV-Studio-WEB/issues).
- Contours are slightly soft, and small text in strong colors loses some of its color. In the 320×240 modes small text may be unreadable.

### AVOXA modes

| Resolution at 4:3 | Color | Color, more fine detail | Black & white |
| --- | --- | --- | --- |
| 320×240 | **UQ9** (9 s), **UQ13** (13 s) | – | **BW7** (7 s) |
| 640×480 | **UQ47S** (47 s, default) | **UQ47** (47 s), **UQ64** (64 s) | **BW28** (29 s) |
| 960×720 | **UQ96S** (96 s) | **UQ96** (96 s) | **BW60** (61 s) |
| 1280×960 | **UQ144S** (144 s) | **UQ144** (144 s) | **BW90** (90 s) |

Every mode is also available in 3:4, 16:9 and 1:1. The S modes give up a little fine detail for cleaner skies and backgrounds. The BW modes send lightness only and save about 40% of the time; colors of similar lightness look alike in them.

---

## Take a look

### Receive
Live picture, spectrum and Cubehelix waterfall. The mode is detected automatically.

![Live AVOXA reception](./docs/screenshots/en-desktop-decoder.webp)

### Compose and send
Combine pictures and text in layers, then play the sound or export a WAV file.

![Composer](./docs/screenshots/en-desktop-composer.webp)

### On the phone
<p align="center">
  <img src="./docs/screenshots/en-mobile-decoder.webp" alt="Receiving Robot 36 on a phone in dark mode" width="340" />
</p>

---

## Quick start

- **Receive:** open **Decode**, choose SSTV, WEFAX or AVOXA, and press **Start Live RX**. Hold the device to the speaker, or choose a virtual audio device. Recordings can be opened with **Load Audio File**.
- **Send:** open **Encode**, add a picture, choose a mode, and press **Transmit Audio** or **Export WAV**.
- **Finish:** received pictures open in **Adjust**, where you can correct, enlarge, watermark, save or answer them.

---

## Features

**Receiving**
- Automatic VIS detection, sync that survives weak signals and interference, and automatic slant correction
- Manual mode and capture for transmissions whose start was missed
- Lossless redraw after reception: slant, phase and vertical position can be corrected without a new recording
- The microphone is used without echo cancellation, noise suppression or automatic gain

**Weather fax**
- Automatic start, phasing and stop; charts of up to 2400 lines
- Tap to align the left edge, repair a single tear, fix the RGB line order, and correct slant with one click
- Own composer format with adjustable height, chart contrast enhancement and inversion

**Composing**
- Layers for pictures and text, snap guides, pinch zoom, undo and an NTSC test pattern
- High-quality downscaling (LoHalo, Lanczos3, Mitchell, Area) and sharpening, with a preview of the exact pixels that are sent

**Saving**
- PNG, JPG, copy and share, with optional 2×/3×/4× enlargement
- Watermark bar outside the picture with mode, time, callsign and note, in crisp pixel fonts (Cubic 11, VGA 8×16, Galmuri9) or smooth text

**Everywhere**
- 9 languages: English, 繁體中文, 简体中文, 日本語, Deutsch, Español, 한국어, Français, Русский
- Light and dark theme, screen kept awake while receiving, recovery after interruptions on iOS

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
├── theme/     # Light and dark theme
├── hooks/     # Session and workspace state
└── ui/        # Encode, Decode and Adjust pages
tests/         # Unit, loopback, noise and sync tests, golden WAV files from other software
```

---

## Run it yourself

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

Cubic 11 and Galmuri9 are bundled unmodified. The VGA font was only converted from WOFF to WOFF2; its glyphs are unchanged. The license texts are included in every build and linked in the app under **Settings → Pixel font licenses**.

IBM is a trademark of International Business Machines Corporation. The name only describes where the letter shapes come from; this project is not affiliated with or endorsed by IBM.
