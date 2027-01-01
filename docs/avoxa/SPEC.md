# AVOXA technical description

**English** | [正體中文](./SPEC.zh-TW.md)

This document describes how AVOXA turns a picture into sound and back. It covers the format as implemented in [`src/dsp/avoxa/`](../../src/dsp/avoxa/).

- **Part A** is the format on air. A transmitter has to follow it exactly, or other receivers cannot decode the picture.
- **Part B** is how the receiver in this app works. Another receiver may do this differently.

AVOXA is experimental. It has been tested in simulations and between a loudspeaker and a microphone, but not yet on the HF bands.

**Contents**

- [1. Overview](#1-overview)
- Part A: [2. Modes](#2-modes) · [3. Signal](#3-signal) · [4. Timeline](#4-timeline) · [5. Digital fields](#5-digital-fields) · [6. Picture to coefficients](#6-picture-to-coefficients) · [7. Transmission plan](#7-transmission-plan) · [8. Coefficients to symbols](#8-coefficients-to-symbols)
- Part B: [9. Finding a signal](#9-finding-a-signal) · [10. Timing and equalization](#10-timing-and-equalization) · [11. Symbols to picture](#11-symbols-to-picture) · [12. Live reception](#12-live-reception)
- [13. Known limits](#13-known-limits) · [14. Check values](#14-check-values) · [15. Source files](#15-source-files)

---

## 1. Overview

AVOXA is a hybrid of analog and digital transmission:

- **Analog:** the picture itself. It is split into spatial frequencies (2D DCT), and the size of each coefficient directly sets the amplitude of the signal. More noise on the channel means more noise in the picture, without a sudden point of failure as long as the digital part can be read.
- **Digital:** only the headers (mode, aspect ratio, position) and a short summary of the picture statistics. These are protected by error correction and repeated every 1.6 seconds.

```text
Transmitter
picture -> OKLab planes -> 2D DCT -> transmission plan -> scrambling -> symbols -> 1600 Bd carrier -> audio
                              |              ^
                              +- statistics -+--> beacons (digital)

Receiver
audio -> baseband -> find preamble or beacon -> timing -> equalizer -> symbols + SNR of each symbol
      -> undo scrambling -> combine repeated coefficients -> estimate -> inverse DCT -> picture
```

The transmission plan is not sent. Both sides calculate it from the same statistics.

---

# Part A: Format on air

Conventions: bit fields are sent most significant bit first, `^` between bits is XOR, `mod` is the non-negative remainder, `j` is the imaginary unit, `round` rounds halves up. All indices start at 0.

## 2. Modes

A transmission takes `640 ms + 160 ms × frames`. Every tenth frame (9, 19, 29, …) is a beacon, the others carry the picture.

| Mode | 4:3 size | Time | Frames | Picture frames | Beacons | Mode index | Variant | Cutoff L / color | Coarse priority |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- | --- |
| UQ9 | 320×240 | 9.44 s | 55 | 50 | 5 | 14 | 0 | 0.5 / 0.4 | no |
| UQ13 | 320×240 | 13.28 s | 79 | 72 | 7 | 14 | 1 | 0.6 / 0.5 | no |
| UQ47S (default) | 640×480 | 47.20 s | 291 | 262 | 29 | 14 | 8 | 0.5635 / 0.35 | yes |
| UQ47 | 640×480 | 47.20 s | 291 | 262 | 29 | 12 | 0 | 0.5635 / 0.5635 | no |
| UQ64 | 640×480 | 63.84 s | 395 | 356 | 39 | 13 | 0 | 0.697 / 0.5635 | no |
| UQ96S | 960×720 | 96.00 s | 596 | 537 | 59 | 14 | 5 | 0.45 / 0.3 | yes |
| UQ96 | 960×720 | 96.00 s | 596 | 537 | 59 | 14 | 2 | 0.55 / 0.42 | no |
| UQ144S | 1280×960 | 143.84 s | 895 | 806 | 89 | 14 | 6, 7 | 0.48 / 0.3 | yes |
| UQ144 | 1280×960 | 143.84 s | 895 | 806 | 89 | 14 | 3, 4 | 0.52 / 0.35 | no |
| BW7 | 320×240 | 7.36 s | 42 | 38 | 4 | 14 | 9 | 0.5 / – | no |
| BW28 | 640×480 | 28.64 s | 175 | 158 | 17 | 14 | 10 | 0.5 / – | yes |
| BW60 | 960×720 | 60.64 s | 375 | 338 | 37 | 14 | 11 | 0.45 / – | yes |
| BW90 | 1280×960 | 90.24 s | 560 | 504 | 56 | 14 | 12 | 0.42 / – | yes |

- **Mode index** and **variant** together identify the mode in a header. UQ144S and UQ144 have more than 64 beacons and use a second variant for beacons 64 and up ([5.1](#51-header)).
- **Cutoff** is the highest spatial frequency sent, as a fraction of the resolution ([6.3](#63-frequency-bands)). BW modes send lightness only.
- **Coarse priority** gives large structures more airtime than fine detail ([7.1](#71-demand)).

The aspect ratio is a separate field. The sizes of one group differ by less than 4% in area, so they share the same frame count.

| Code | Ratio | 320 group | 640 group | 960 group | 1280 group |
| ---: | --- | --- | --- | --- | --- |
| 0 | 4:3 | 320×240 | 640×480 | 960×720 | 1280×960 |
| 1 | 3:4 | 240×320 | 480×640 | 720×960 | 960×1280 |
| 2 | 16:9 | 368×208 | 736×416 | 1104×624 | 1472×832 |
| 3 | 1:1 | 272×272 | 544×544 | 832×832 | 1088×1088 |

## 3. Signal

| Property | Value |
| --- | --- |
| Modulation | Single carrier, complex symbols |
| Symbol rate | 1600 Bd |
| Carrier | 1500 Hz |
| Pulse shape | Root-raised cosine, roll-off 0.25 |
| Occupied band | 500–2500 Hz |
| Block | 256 symbols = 160 ms: 220 data symbols + 36-symbol unique word |

### 3.1 Baseband

This document counts time in samples of a complex baseband at 4800 Hz, which is 3 samples per symbol. The transmitter:

1. places each symbol, multiplied by √3, on every third sample;
2. filters with a 37-tap root-raised-cosine filter (12 symbols long, taps normalized to unit energy, centered so that it adds no delay);
3. adds the two chirps ([4.1](#41-preamble)) with amplitude 1.

### 3.2 Audio

```text
audio(t) = Re{ baseband(t) × exp(j 2π 1500 t) }
```

The result is scaled so that its peak is 0.85 of full scale. The reference encoder resamples in three steps: 4800 → 9600 → 19200 Hz with Kaiser filters, then cubic interpolation to the output rate.

Optional VOX tones can precede the signal: 1900, 1500, 1900, 1500, 2300, 1500, 2300, 1500 Hz, 100 ms each. They are not part of the format and receivers ignore them.

### 3.3 Unique word

The unique word (UW) is a known sequence of 36 symbols with constant amplitude. It ends every block.

```text
UW[n] = exp(-j π n² / 36),  n = 0…35
```

It has three uses: it shows where blocks start, it measures the channel, and it makes each block look periodic, so that echoes can be removed with an FFT.

## 4. Timeline

```text
| preamble 640 ms                           | frame 0 | frame 1 | … | frame 8 | beacon 9 | frame 10 | …
| up-chirp | gap | down-chirp | UW + header |  160 ms each
```

### 4.1 Preamble

Positions in samples at 4800 Hz:

| Start | Length | Content |
| ---: | ---: | --- |
| 0 | 72 (15 ms) | Silence |
| 72 | 768 (160 ms) | Up-chirp |
| 840 | 144 (30 ms) | Gap |
| 984 | 768 (160 ms) | Down-chirp |
| 1752 | 228 (47.5 ms) | Gap |
| 1980 | – | Symbol 0; symbol `k` is centered on sample `1980 + 3k` |

After the last symbol follow 216 samples (45 ms) for the filter to ring out. The baseband is `3072 + 768 × frames` samples long.

```text
up(t)   = w(t) × exp(+j π S t²)
down(t) = w(t) × exp(-j π S t²)
t = i / 4800 - 0.08 s,  i = 0…767,  S = 1900 Hz / 0.16 s = 11875 Hz/s
```

The chirps sweep from −950 to +950 Hz and back. `w` fades the first and last 24 samples: `0.5 × (1 − cos(π i / 24))` for `i < 24`, `0.5 × (1 − cos(π (767 − i) / 24))` for `i ≥ 744`, otherwise 1.

### 4.2 Symbols

| Symbols | Count | Content |
| --- | ---: | --- |
| 0–35 | 36 | UW |
| 36–71 | 36 | UW |
| 72–241 | 170 | Header, 5 copies ([5.1](#51-header)) |
| 242–255 | 14 | Pilots `exp(-j π 3 n² / 14)`, `n = 0…13` |
| 256–291 | 36 | UW |
| 292 + 256 `f` … | 256 | Frame `f`: 220 data symbols, then UW |

### 4.3 Frames

A **picture frame** carries 440 real values in its 220 data symbols ([section 8](#8-coefficients-to-symbols)).

A **beacon** (`f mod 10 = 9`) has this content in its 220 data symbols:

| Data symbols | Count | Content |
| --- | ---: | --- |
| 0–35 | 36 | UW. It follows the UW of the previous block directly, so the channel can be measured without interference from data |
| 36–103 | 68 | Header, 2 copies ([5.1](#51-header)) |
| 104–219 | 116 | Picture statistics ([5.2](#52-picture-statistics)) |

## 5. Digital fields

### 5.1 Header

| Bits | Field | Preamble | Beacon `b` (frame `10b + 9`) |
| ---: | --- | --- | --- |
| 4 | Mode index | from the mode table | same |
| 2 | Aspect code | 0–3 | same |
| 6 | Slot | 63 | `b mod 64` |
| 8 | Variant | first variant of the mode | first variant + `floor(b / 64)` |
| 8 | CRC-8 | over the 20 bits above | same |

Slot 63 marks a preamble. Beacon 63 of UQ144S and UQ144 therefore looks like one, and receivers must not use it to join.

A receiver must reject combinations of mode index and variant that it does not know. Mode indices 0–11 and 15 and the variants of index 14 from 13 on are unused.

Encoding: 28 bits → convolutional code → 68 bits → all copies one after the other → interleaver over all copies together → π/4-QPSK. One copy takes 34 symbols.

### 5.2 Picture statistics

94 bits, the same in every beacon. Section 6 explains the values.

| Bits | Field |
| ---: | --- |
| 9 | Mean of plane L |
| 7 × 4 | Band levels of plane L, lowest band first |
| 8 | Mean of plane a |
| 5 × 4 | Band levels of plane a |
| 8 | Mean of plane b |
| 5 × 4 | Band levels of plane b |
| 1 | Strong axes flag |

In BW modes the flag follows the L fields directly, and the remaining 56 bits are 0.

Encoding: 94 bits + CRC-16 → convolutional code → 232 bits → interleaver → π/4-QPSK = 116 symbols.

### 5.3 CRC

| | Polynomial | Initial value |
| --- | --- | --- |
| CRC-8 | `0x07` | `0xFF` |
| CRC-16 | `0x1021` | `0xFFFF` |

Both process the bits in transmission order, without reflection and without a final XOR.

### 5.4 Convolutional code

Rate 1/2, constraint length 7. Six zero bits are appended to the input. For each input bit `u[t]`, with `u = 0` before the start, two bits are sent:

```text
c0[t] = u[t] ^ u[t-3] ^ u[t-4] ^ u[t-5] ^ u[t-6]
c1[t] = u[t] ^ u[t-1] ^ u[t-3] ^ u[t-4] ^ u[t-6]
```

These are the generators 171 and 133 (octal) with the **newest bit as the least significant bit**. Many libraries use the opposite order, which gives a different, incompatible code.

### 5.5 Interleaver

```text
out[(i × stride + 7) mod n] = in[i]
```

| Field | `n` | `stride` |
| --- | ---: | ---: |
| Beacon header (2 copies) | 136 | 19 |
| Preamble header (5 copies) | 340 | 31 |
| Picture statistics | 232 | 25 |

### 5.6 π/4-QPSK

Two bits form a symbol. Bit 1 becomes +1 and bit 0 becomes −1:

```text
s[k] = (b[2k] + j b[2k+1]) / √2            for even k
s[k] = (b[2k] + j b[2k+1]) / √2 × exp(j π/4)  for odd k
```

`k` starts at 0 in every field.

## 6. Picture to coefficients

### 6.1 Color planes

The picture is first resized to the size of the mode. sRGB is converted to linear light and then to [OKLab](https://bottosson.github.io/posts/oklab/), using the matrices in [`oklab.ts`](../../src/dsp/avoxa/oklab.ts):

```text
plane L = (L - 0.5) × 255      full resolution
plane a = a × 290              half resolution in both directions, mean of 2×2 pixels
plane b = b × 290              same
```

BW modes use only plane L.

### 6.2 DCT

Each plane goes through an orthonormal 2D DCT-II as a whole, not in blocks. `C(x, y)` is the coefficient with horizontal frequency `x` and vertical frequency `y`, for a plane of `w × h`.

`C(0,0)` holds the mean of the plane. It is not sent as an analog value but as a code:

```text
mean = C(0,0) / √(w h)
code = clamp(round(mean / step) + 2^(bits-1), 0, 2^bits - 1)
```

| | Bits | Step |
| --- | ---: | ---: |
| L | 9 | 0.5 |
| a, b | 8 | 0.72 |

### 6.3 Frequency bands

The relative frequency of a coefficient is `ρ = √((x/w)² + (y/h)²)`. Coefficients with `ρ` above the cutoff of the plane are not sent.

The others are divided into bands by radius: `B = 7` for L and `B = 5` for a and b. With `m = max(w, h)`:

```text
R² = cutoff × cutoff × m × m
r² = ((x/w)² + (y/h)²) × m × m
band = number of b in 0…B-2 with r² ≥ (R²)^((b+1)/B)      not sent if r² > R²
```

Some coefficients lie exactly on the cutoff, for example `(96, 96)` at 320×240 with a cutoff of 0.5. Calculate in double precision and in the order given here, so that rounding falls the same way.

### 6.4 Strong axes

Frames, bars and columns that cross the whole picture put a lot of energy into the coefficients with `x = 0` or `y = 0`. The flag tells the receiver to expect that.

The transmitter looks at plane L. For each sent coefficient on an axis it divides `C²` by the mean `C²` of the off-axis coefficients in the same band (bands without off-axis energy are left out). If the mean of these ratios is above 6, the flag is 1.

The flag applies to all planes. If it is set, coefficients on the axes have an axis gain `g = 8`. In all other cases `g = 1`.

### 6.5 Band levels

For each band, the transmitter calculates the RMS of `C / g` and encodes it in 4 bits:

```text
level = (log2(RMS / √(w h)) + 6.6) / 0.87
code  = 0                              if the band is empty or level < -1.5
code  = clamp(1 + round(level), 1, 15) otherwise
```

Both sides then use the decoded value, not the original RMS:

```text
σ = √(w h) × 2^(-6.6 + 0.87 × (code - 1))
```

Bands with code 0 are not sent.

## 7. Transmission plan

The plan says which coefficient goes into which position, how often it is sent and with how much power. Both sides calculate it from the mode, the aspect ratio and the picture statistics. **The result has to match exactly**: a single different entry shifts everything after it.

A coefficient has the global index `i`: plane L in raster order (`y × w + x`), then a, then b. `N` is the total number of coefficients, including those not sent. `T = 440 × picture frames` is the number of positions.

### 7.1 Demand

Coefficients are collected in groups. A group is one band of one plane. With coarse priority, each band is also divided into 24 rings:

```text
ring   = min(23, floor(24 × (ρ² / cutoff²)^(1/4)))
detail = cutoff for L, cutoff / 2 for a and b
r      = max(0.03, ((ring + 0.5) / 24)² × detail)
weight = (1 + (0.15 / r)²)^(1/4)
```

Without coarse priority, `weight = 1` and there is one ring. The demand of a group is

```text
demand = σ × weight × (1 for L, 2.2 for a and b)
```

Groups are numbered by plane, then band, then ring.

### 7.2 Golden order

Coefficients are visited in an order that spreads neighbors far apart: `0, s, 2s, 3s, … (mod N)`. The step `s` is the number closest to `round(0.61803398875 × N)` that has no common divisor with `N`. If two are equally close, the larger one is used.

### 7.3 Number of copies

Each coefficient also has a stage, given by its relative frequency:

| Stage | 0 | 1 | 2 | 3 |
| --- | --- | --- | --- | --- |
| `ρ` | ≤ 0.15 | ≤ 0.3 | ≤ 0.45 | > 0.45 |

Coefficients with `g = 8` are always stage 0.

1. Every coefficient of stage 0 that belongs to a sent band gets one copy.
2. As long as positions are left, take the group with the highest value: `demand × 10⁶` if the group has not been chosen yet, otherwise `demand / (times chosen)`. If two are equal, the lower group number wins. Every coefficient in that group gets one more copy, in golden order, until the group or the free positions run out.

So every coefficient is sent at least once if there is enough room, and the important ones several times.

### 7.4 Order on air

- `first`: every coefficient once, sorted by stage, in golden order within a stage.
- `repeats`: in golden order all coefficients with at least 2 copies, then all with at least 3, and so on.

The transmission starts with `first` only. Repeats are mixed evenly into the last 60%:

```text
total = length(first) + length(repeats)
from  = min(length(first), floor(0.4 × total))
sent  = 0
positions 0…from-1: first[0…from-1]
for p = from … total-1:
    due = floor((p + 1 - from) × length(repeats) / (total - from))
    if sent < due: position p = repeats[sent], sent = sent + 1
    else:          position p = first[p - sent]
```

This is why the picture appears complete but blurred at first and then becomes sharper. Someone who joins in the first 40% still receives a copy of every repeated coefficient.

Position `p` is value `p mod 440` of picture frame `floor(p / 440)`. Picture frames are numbered without the beacons: frame `f` on air is picture frame `f - floor(f / 10)`.

The relative power of a position is

```text
P = g × demand / copies
```

Unused positions have `P = 0`.

## 8. Coefficients to symbols

Each picture frame is processed on its own, so a lost frame does not affect any other. The seed is `0x1000 + picture frame number`.

### 8.1 Permutation and signs

The step `q` of the permutation:

```text
c = (floor(seed / 8) mod 439) + 1
if c is even: c = (c + 1) mod 440      (1 if that gives 0)
q = first of ((c + k) mod 439) + 1, k = 0, 1, 2, …, with no common divisor with 440
```

The pseudo-random sign, with 32-bit unsigned arithmetic (`×` keeps the low 32 bits, `xor` works bit by bit):

```text
h = seed xor ((index + 1) × 0x9E3779B1)
h = (h xor (h >> 16)) × 0x85EBCA6B
h = (h xor (h >> 13)) × 0xC2B2AE35
sign(seed, index) = -1 if the top bit of h is set, else +1
```

Position `i` after the permutation takes input value `n(i) = (i × q + (seed mod 256)) mod 440`.

### 8.2 Hadamard blocks

The 440 permuted values are divided into blocks of 256, 128, 32, 16 and 8. `P̄` is the mean of `P` over the block a value falls into (1 if the block is empty).

```text
v[i] = sign(seed, i) × C × √(P / ((g σ)² × P̄))      C, P, g, σ of input value n(i); 0 if unused
v    = Hadamard transform of each block, scaled by 1 / √length
v[i] = v[i] × sign(seed xor 0x5A5A5A5A, i)
```

The Hadamard transform is in natural order: the usual butterflies `(x + y, x − y)` with distances 1, 2, 4, … It mixes all values of a block, so a short disturbance spreads thinly over many coefficients instead of destroying a few. Its output resembles Gaussian noise with a variance of about 1.

### 8.3 Symbol mapping

Two values form a symbol. The amplitude is compressed so that rare peaks do not reduce the average power:

```text
z  = 0.68 × (v[2k] + j v[2k+1])
symbol k = z × 1.42 × tanh(|z| / 1.42) / |z|      (0 if z = 0)
```

---

# Part B: The receiver in this app

## 9. Finding a signal

The audio is mixed down with 1500 Hz, low-pass filtered and resampled to 4800 Hz.

### 9.1 Preamble

1. The baseband is correlated with both chirps. A frequency offset moves the two peaks in opposite directions, a time offset moves them together. Their positions therefore give both values separately, up to about ±180 Hz.
2. The two UWs in a row and the UW 256 symbols later refine the frequency.
3. The header is equalized and decoded. If that fails, a second attempt assumes that the frequency offset comes from a wrong clock.
4. If the header is still not readable, the first beacons are tried at their expected positions. Two of them have to agree, unless the recording is too short for that.

### 9.2 Joining mid-transmission

Without a preamble, the receiver searches for beacons:

1. The UW repeats every 160 ms. The correlation of the signal with itself 160 ms later shows the block boundaries.
2. Beacons have two UWs in a row and stand out in a correlation at 22.5 ms.
3. The phases of both correlations give the frequency offset, up to ±190 Hz.
4. The header is decoded. Another beacon 10 or 20 frames away has to confirm it. A single beacon is only accepted if the buffer is too short for two.
5. In live reception, the picture statistics also have to pass their CRC-16 within 5 seconds.

The beacon number shows the position within the picture. Blocks received before the beacon are used as well.

## 10. Timing and equalization

### 10.1 Timing

The sound cards of both sides never run at exactly the same speed. The receiver looks at all UWs received so far together and searches for the straight line that fits their arrival times best, up to ±1500 ppm. This is why there is no slant to correct.

Three cases do not fit a straight line and are handled separately:

- **Lost or repeated audio:** a lasting jump of up to 75 ms starts a new section.
- **Slowly changing clock:** the deviation from the line is tracked block by block and the signal is resampled. The result is used only if it carries at least 10% more information.
- **Audio devices that are still settling:** if more than 10% of the blocks are unusable, a much freer search follows changes of up to about 15000 ppm. It has to win by at least 20%.

"Information" here is the sum of `log2(1 + SNR)` over all symbols.

A remaining frequency offset of more than 2.5 Hz is measured with the double UWs of the beacons and corrected.

### 10.2 Equalizer

The channel is measured from the UWs. There are two methods. The receiver chooses by how much of the received power arrives late: if more than 10% arrives 6 or more symbols (about 3.75 ms) after the main path, it uses the second one.

- **Short echoes** (cable, radio): a channel with 9 taps from −1.9 to +3.1 ms is estimated at every UW. A Kalman filter with a backward pass (RTS smoother) uses all UWs of the transmission and learns the noise, the strength of the taps and the speed of fading from the signal. Within a block, the channel is interpolated between the UWs on both sides and applied in 5 sections.
- **Long echoes** (loudspeaker in a room): the double UWs of the beacons give a response of −2.5 to +19.4 ms. Similar measurements from up to 3 beacons on each side are averaged. The UWs in between track amplitude and phase.

Both equalize in the frequency domain with a 256-point FFT and an MMSE weight per bin, `conj(H) / (|H|² + noise)`.

Each symbol gets its own SNR estimate. Short bursts such as static crashes are detected by their power and get a low value. All later steps use it as a weight.

## 11. Symbols to picture

### 11.1 Digital fields

Headers and picture statistics are decoded with a soft-decision Viterbi decoder. The soft bits of the picture statistics from all beacons are added first, weighted by SNR. The statistics can therefore be readable even if no single beacon is.

### 11.2 Coefficients

1. **Symbol demapping:** the expected value of the sent amplitude is calculated from the received amplitude and the SNR (a table for −10 to +35 dB). Unlike a plain inversion of `tanh`, this does not amplify noise.
2. **Descrambling:** signs, Hadamard transform and permutation are undone. Each value gets a gain and a noise variance from the reliability of the symbols in its block.
3. **Combining:** all copies of a coefficient are added, weighted by their reliability. The result is a value and its precision (inverse noise variance).

### 11.3 Live picture

Each coefficient is multiplied by `1 − noise / received power`, but by no less than 0. The received power is estimated from the 5×5 neighborhood in the spectrum together with the band level. Coefficients that did not arrive are 0. The inverse DCT and the conversion from OKLab to sRGB (color planes with bilinear interpolation) give the picture.

Without readable picture statistics there is no picture.

### 11.4 Final refinement

The cutoff leaves ripples next to edges, and the channel leaves grain. After the transmission, the receiver searches for the picture with the least total variation that still agrees with the received coefficients within their noise:

- Coefficients with low noise are followed closely, noisy ones more loosely, and missing ones are free.
- Plain areas are smoothed more (factor 6) than areas with texture (factor 0.75). How much texture an area has is estimated from the received signal at two scales.
- Low frequencies up to about 0.06 of the resolution are followed more closely, so that large areas do not blend into each other.
- Lightness is processed alone. Both color planes are processed together, so that their edges coincide.

It is solved with 8 iterations of ADMM. The DCT makes the expensive step a single division per frequency. The noise reduction slider in the app adds to the strength of this smoothing.

The refinement only removes ripples and noise. It does not add detail.

## 12. Live reception

The receiver keeps the whole transmission as baseband (about 38 kB per second) and decodes everything received so far again at every update. Later signals therefore also improve the timing and equalization of earlier frames, and the last update equals the decoding of the finished recording.

- Idle, it searches the last 5 seconds every 0.8 seconds.
- The first picture appears after the first readable beacon, with a preamble no earlier than 2.24 seconds after the start.
- Updates follow at most every 0.8 seconds and take no more than about a quarter of the time. Slow devices update less often.
- A new preamble ends the current picture and starts the next one.
- If a transmission is cut off, the picture is kept if at least 10 frames arrived.
- A frame counts as **received** if its SNR is at least 3 dB, otherwise as **lost**. Lost frames are still used with their low weight, except picture frames below 0 dB that are also more than 9 dB below the upper quartile of all frames: those hold only noise and are left out.

## 13. Known limits

- Fine detail above the cutoff is never sent. Contours are therefore slightly soft compared with the original.
- At low SNR, noise appears as grain and color blotches, and the refinement can leave smeared areas.
- Colors have half the resolution of lightness and a lower cutoff in most modes. Small colored text loses some color.
- One CRC-8 protects a header. The checks in [9.2](#92-joining-mid-transmission) are needed to reject false alarms.
- Very loud disturbances much shorter than a second can be missing from the count of lost frames.
- Performance on the HF bands has only been simulated.

## 14. Check values

For testing another implementation.

**Preamble header of UQ47S, 4:3** (mode index 14, aspect 0, slot 63, variant 8):

```text
20 bits   11100011111100001000
CRC-8     0x7D
68 bits   11101010001001110101100000010110101000111101011001101110001010001011
symbols   (-0.7071, 0.7071) (1, 0) (-0.7071, 0.7071) (-1, 0) (-0.7071, -0.7071) (0, -1) …
```

**Header of beacon 0 of UQ47S, 4:3** (slot 0):

```text
20 bits   11100000000000001000
CRC-8     0x47
68 bits   11101010001010011100000000000000110100111101100011000001100010100111
symbols   (0.7071, -0.7071) (-1, 0) (-0.7071, -0.7071) (-1, 0) (0.7071, -0.7071) (0, -1) …
```

**Golden step** at 4:3:

| Size | Color: `N` | `s` | BW: `N` | `s` |
| --- | ---: | ---: | ---: | ---: |
| 320×240 | 115200 | 71197 | 76800 | 47467 |
| 640×480 | 460800 | 284791 | 307200 | 189859 |
| 960×720 | 1036800 | 640777 | 691200 | 427187 |
| 1280×960 | 1843200 | 1139161 | 1228800 | 759439 |

**Scrambler** ([8.1](#81-permutation-and-signs) and [8.2](#82-hadamard-blocks) without the power factor), input values 0, 1, 2, …, 439:

| Picture frame | `q` | First four values | Last two values |
| ---: | ---: | --- | --- |
| 0 | 79 | −620.875, −459.625, 337.625, 320.125 | 107.480, 243.245 |
| 1 | 79 | −33.000, 270.000, −17.500, −268.500 | −132.229, −219.910 |

**Number of coefficients** within the cutoff at 4:3, if no band has code 0, and positions `T`:

| Mode | Coefficients | `T` | | Mode | Coefficients | `T` |
| --- | ---: | ---: | --- | --- | ---: | ---: |
| UQ9 | 20132 | 22000 | | UQ144S | 266624 | 354640 |
| UQ13 | 29534 | 31680 | | UQ144 | 321010 | 354640 |
| UQ47S | 91881 | 115280 | | BW7 | 15208 | 16720 |
| UQ47 | 115557 | 115280 | | BW28 | 60579 | 69520 |
| UQ64 | 156242 | 156640 | | BW60 | 110282 | 148720 |
| UQ96S | 134938 | 236280 | | BW90 | 170716 | 221760 |
| UQ96 | 212889 | 236280 | | | | |

Stage 0 is normally sent at least twice. In UQ47 and UQ64, and in other modes without coarse priority if the strong axes flag is set, there may not be enough room for every coefficient. The groups with the lowest demand then lose some.

**Reference recording:** [`tests/fixtures/avoxa_uq9.wav`](../../tests/fixtures/avoxa_uq9.wav) is a complete UQ9 transmission at 12 kHz. [`tests/avoxa_golden.test.ts`](../../tests/avoxa_golden.test.ts) contains the picture it was made from and checks that the format does not change.

## 15. Source files

| File | Content |
| --- | --- |
| [`modes.ts`](../../src/dsp/avoxa/modes.ts) | Mode table, sizes, header numbering, golden step |
| [`codec.ts`](../../src/dsp/avoxa/codec.ts) | Complete encoder and decoder, beacon layout |
| [`oklab.ts`](../../src/dsp/avoxa/oklab.ts) | Color conversion |
| [`dct.ts`](../../src/dsp/avoxa/dct.ts) | 2D DCT |
| [`baseLayer.ts`](../../src/dsp/avoxa/baseLayer.ts) | Bands, picture statistics, transmission plan, estimation |
| [`fft.ts`](../../src/dsp/avoxa/fft.ts) | FFT, Hadamard transform, scrambler |
| [`fec.ts`](../../src/dsp/avoxa/fec.ts) | CRC, convolutional code, interleaver, π/4-QPSK, analog symbol mapping |
| [`modem.ts`](../../src/dsp/avoxa/modem.ts) | Preamble, modulation, signal search, timing, equalizer |
| [`channelTracker.ts`](../../src/dsp/avoxa/channelTracker.ts) | Channel estimation for short echoes |
| [`restore.ts`](../../src/dsp/avoxa/restore.ts) | Final refinement |
| [`liveDecoder.ts`](../../src/dsp/avoxa/liveDecoder.ts) | Live reception |
| [`channelSim.ts`](../../src/dsp/avoxa/channelSim.ts) | Channel simulator for tests |
