import { describe, expect, it } from 'vitest';
import {
  SstvDecoder,
  decodeSstvOffline,
  encodeSstv,
  estimateAutoSlant,
  estimateStraightSlant,
  getDefaultPhaseOffsetMs,
  getModeById,
  getRowShiftMs,
  redrawDecodedFrame,
  rollImageRowsCircular,
} from '../src/dsp';
import type { DecodedFrame, ImageBuffer } from '../src/dsp';
import { addAwgn, compareImages, generateTestPattern, resampleLinear } from './helpers';

describe('Real-Time Auto Sync, Dynamic Slant, Flywheel & Lossless Redraw', () => {
  it('tracks +0.1% and -0.1% clock drift in real time without manual adjustment', () => {
    const sampleRate = 48000;
    const mode = getModeById('martin1')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    for (const driftPpm of [1000, -1000]) {
      const ratio = 1 + driftPpm * 1e-6;
      const driftedPcm = resampleLinear(tx.samples, ratio);
      const frame = decodeSstvOffline(driftedPcm, sampleRate);

      expect(frame).not.toBeNull();
      expect(frame!.visDetected).toBe(true);
      expect(frame!.mode.id).toBe('martin1');

      const metrics = compareImages(refImg, frame!.image);
      const bottomMetrics = compareImages(refImg, frame!.image, { startRow: 180, endRow: 256 });

      console.info(
        `[Drift ${driftPpm > 0 ? '+' : ''}${driftPpm}ppm] DetectedSlant=${frame!.slantPpm.toFixed(1)}ppm MAE=${metrics.mae.toFixed(2)} BottomMAE=${bottomMetrics.mae.toFixed(2)}`,
      );

      // Slant tracking should closely converge to the injected +/-1000 ppm drift
      expect(Math.abs(frame!.slantPpm - driftPpm)).toBeLessThan(120);
      expect(metrics.mae).toBeLessThanOrEqual(15);
      expect(bottomMetrics.mae).toBeLessThanOrEqual(15);
    }
  });

  it('auto-locks onto horizontal sync in Manual Mode with no VIS and random silence/noise prefix', () => {
    const sampleRate = 44100;
    for (const modeId of ['robot8bw', 'martin1'] as const) {
      const mode = getModeById(modeId)!;
      const refImg = generateTestPattern(mode.width, mode.height);
      const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: false });

      // Prepend 373 ms of silence + weak background noise (arbitrary non-aligned phase)
      const prefixSamples = Math.round(0.373 * sampleRate);
      const combined = new Float32Array(prefixSamples + tx.samples.length);
      for (let i = 0; i < prefixSamples; i++) {
        // Low-level noise in the prefix
        combined[i] = Math.sin(i * 0.37) * 0.02 + Math.sin(i * 1.13) * 0.02;
      }
      combined.set(tx.samples, prefixSamples);

      const frame = decodeSstvOffline(combined, sampleRate, { manualMode: mode });
      expect(frame).not.toBeNull();
      expect(frame!.visDetected).toBe(false);
      expect(frame!.mode.id).toBe(mode.id);

      const metrics = compareImages(refImg, frame!.image, {
        grayscaleOnly: mode.colorEncoding === 'bw',
      });

      console.info(
        `[Manual No-VIS ${mode.shortName}] MAE=${metrics.mae.toFixed(2)} SyncQ=${(frame!.syncQuality * 100).toFixed(1)}%`,
      );
      expect(metrics.mae).toBeLessThanOrEqual(15);
    }
  });

  it('survives 15 dB SNR AWGN + mid-frame fadeout via Flywheel Sync and re-locks cleanly', () => {
    const sampleRate = 44100;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    // Inject 15 dB SNR AWGN
    const noisy = addAwgn(tx.samples, 15, 2026);

    // Simulate a severe 10-line signal fadeout (lines 90..99 completely zeroed out)
    const fadeStartMs = 910 + 90 * mode.frameMs;
    const fadeEndMs = 910 + 100 * mode.frameMs;
    const i0 = Math.round((fadeStartMs / 1000) * sampleRate);
    const i1 = Math.round((fadeEndMs / 1000) * sampleRate);
    noisy.fill(0, i0, i1);

    const frame = decodeSstvOffline(noisy, sampleRate);
    expect(frame).not.toBeNull();
    expect(frame!.visDetected).toBe(true);
    expect(frame!.mode.id).toBe('robot36');

    // Measure accuracy outside the fadeout region (including lines 110..239 AFTER signal recovery!)
    const preFade = compareImages(refImg, frame!.image, { startRow: 0, endRow: 88 });
    const postFade = compareImages(refImg, frame!.image, { startRow: 104, endRow: 240 });
    const fullCleanRegion = compareImages(refImg, frame!.image, { excludeRows: [88, 104] });

    console.info(
      `[SNR 15dB + 10-line Fadeout R36] PreMAE=${preFade.mae.toFixed(2)} PostFadeMAE=${postFade.mae.toFixed(2)} OverallMAE=${fullCleanRegion.mae.toFixed(2)} SyncQ=${(frame!.syncQuality * 100).toFixed(1)}%`,
    );

    expect(preFade.mae).toBeLessThanOrEqual(25);
    expect(postFade.mae).toBeLessThanOrEqual(25);
    expect(fullCleanRegion.mae).toBeLessThanOrEqual(25);
  });

  it('supports fast (< 50ms) lossless post-decode Slant/Phase redraw and one-click Auto-Slant', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });
    const drifted = resampleLinear(tx.samples, 1.0012); // +1200 ppm

    const frame = decodeSstvOffline(drifted, sampleRate);
    expect(frame).not.toBeNull();

    // Intentionally redraw with wrong slant (0 ppm), verify degraded MAE
    const wrongRedraw = redrawDecodedFrame(frame!, { slantPpm: 0, phaseMs: 0 });
    const wrongMetrics = compareImages(refImg, wrongRedraw, { startRow: 180, endRow: 240 });
    expect(wrongMetrics.mae).toBeGreaterThan(15);

    // Run one-click Auto-Slant + lossless redraw and measure speed
    const t0 = performance.now();
    const autoEst = estimateAutoSlant(frame!);
    const rescued = redrawDecodedFrame(frame!, {
      slantPpm: autoEst.slantPpm,
      phaseMs: autoEst.phaseMs,
    });
    const elapsedMs = performance.now() - t0;

    const rescuedMetrics = compareImages(refImg, rescued);
    console.info(
      `[Auto-Slant Redraw] EstSlant=${autoEst.slantPpm.toFixed(1)}ppm Phase=${autoEst.phaseMs.toFixed(2)}ms WrongBotMAE=${wrongMetrics.mae.toFixed(2)} RescuedMAE=${rescuedMetrics.mae.toFixed(2)} Time=${elapsedMs.toFixed(2)}ms`,
    );

    expect(Math.abs(autoEst.slantPpm - 1200)).toBeLessThan(100);
    expect(rescuedMetrics.mae).toBeLessThanOrEqual(15);
    expect(elapsedMs).toBeLessThan(50);
  });

  it('produces identical artifact-free decode when streamed in 2048-sample AudioWorklet chunks with +/-1000 ppm drift', () => {
    const sampleRate = 48000;
    const mode = getModeById('scottie1')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    for (const driftPpm of [0, 1000, -1000]) {
      const pcm = driftPpm === 0 ? tx.samples : resampleLinear(tx.samples, 1 + driftPpm * 1e-6);
      // Compare full-buffer single-shot vs 2048-sample streaming chunks (matching rxWorklet.ts)
      const fullShot = decodeSstvOffline(pcm, sampleRate, { chunkSize: pcm.length });
      const streamed = decodeSstvOffline(pcm, sampleRate, { chunkSize: 2048 });

      expect(fullShot).not.toBeNull();
      expect(streamed).not.toBeNull();

      const top3 = compareImages(refImg, streamed!.image, { startRow: 0, endRow: 3 });
      const streamedVsRef = compareImages(refImg, streamed!.image);
      const streamedVsFull = compareImages(fullShot!.image, streamed!.image);

      console.info(
        `[2048-Chunk S1 drift=${driftPpm}ppm] RefMAE=${streamedVsRef.mae.toFixed(2)} Top3MAE=${top3.mae.toFixed(2)} ChunkVsFullMAE=${streamedVsFull.mae.toFixed(4)} Slant=${streamed!.slantPpm.toFixed(1)}ppm`,
      );

      expect(streamedVsRef.mae).toBeLessThanOrEqual(15);
      expect(top3.mae).toBeLessThanOrEqual(15);
      // Zero chunk-boundary seam artifacts: streamed output must match full-shot virtually bit-for-bit
      expect(streamedVsFull.mae).toBeLessThan(0.5);
    }
  });

  it('draws immediately in Free-run without triggering capture, then preempts cleanly on VIS and returns to Free-run', () => {
    const sampleRate = 44100;
    const freeRunFallback = getModeById('robot8bw')!; // fast 66.9ms/line so wrap-around occurs rapidly
    const formalMode = getModeById('robot36')!;
    const refImg = generateTestPattern(formalMode.width, formalMode.height);
    const tx = encodeSstv(refImg, formalMode, { sampleRate, includeVis: true });

    let scanEventsDuringFreeRun = 0;
    let sawWrapAround = false;
    let lastFreeRunRow = -1;
    let completedFrames: DecodedFrame[] = [];
    let visPreempted = false;

    const decoder = new SstvDecoder({
      sampleRate,
      autoVis: true,
      freeRunMode: freeRunFallback,
      callbacks: {
        onModeDetected: (m, vis) => {
          if (vis && m.id === formalMode.id) visPreempted = true;
        },
        onScanLine: (row) => {
          if (!visPreempted) {
            scanEventsDuringFreeRun++;
            if (lastFreeRunRow > 100 && row < 20) sawWrapAround = true;
            lastFreeRunRow = row;
          }
        },
        onFrameComplete: (frame) => {
          completedFrames.push(frame);
        },
      },
    });

    expect(decoder.getStatus().state).toBe('freerun');

    // Feed ~9 seconds of ambient 1800 Hz hum (more than one full BW8 8s sweep -> verifies wrap-around!)
    const preSamples = Math.round(sampleRate * 9.0);
    const ambient = new Float32Array(preSamples);
    for (let i = 0; i < preSamples; i++) {
      ambient[i] = 0.2 * Math.sin((2 * Math.PI * 1800 * i) / sampleRate);
    }
    for (let i = 0; i < ambient.length; i += 2048) {
      decoder.processSamples(ambient.subarray(i, Math.min(ambient.length, i + 2048)));
    }

    expect(scanEventsDuringFreeRun).toBeGreaterThan(120);
    expect(sawWrapAround).toBe(true);
    expect(completedFrames.length).toBe(0); // Free-run MUST NEVER trigger capture!
    expect(decoder.getStatus().state).toBe('freerun');

    // Now feed a real Robot 36 VIS transmission immediately after ambient audio
    for (let i = 0; i < tx.samples.length; i += 2048) {
      decoder.processSamples(tx.samples.subarray(i, Math.min(tx.samples.length, i + 2048)));
    }
    // Feed brief tail so final row completes
    const tail = new Float32Array(Math.round(sampleRate * 0.25));
    decoder.processSamples(tail);

    expect(visPreempted).toBe(true);
    expect(completedFrames.length).toBe(1);
    expect(completedFrames[0].mode.id).toBe('robot36');
    expect(completedFrames[0].visDetected).toBe(true);
    expect(decoder.getStatus().state).toBe('freerun'); // Automatically returned to Free-run!

    const metrics = compareImages(refImg, completedFrames[0].image);
    console.info(
      `[Free-run -> VIS R36] PreScanLines=${scanEventsDuringFreeRun} Wrap=${sawWrapAround} FormalMAE=${metrics.mae.toFixed(2)} PostState=${decoder.getStatus().state}`,
    );
    expect(metrics.mae).toBeLessThanOrEqual(15);
  });

  it('cancels an interrupted decode cleanly back to Free-run and detects the next VIS immediately', () => {
    const sampleRate = 44100;
    const r36 = getModeById('robot36')!;
    const m1 = getModeById('martin1')!;
    const refImg = generateTestPattern(r36.width, r36.height);
    const tx1 = encodeSstv(refImg, r36, { sampleRate, includeVis: true });
    const tx2 = encodeSstv(generateTestPattern(m1.width, m1.height), m1, {
      sampleRate,
      includeVis: true,
    });

    const completed: DecodedFrame[] = [];
    const decoder = new SstvDecoder({
      sampleRate,
      autoVis: true,
      freeRunMode: r36,
      callbacks: {
        onFrameComplete: (f) => completed.push(f),
      },
    });

    // Feed only first 2 seconds of tx1 (enters VIS-locked receiving, incomplete frame)
    const partialSamples = Math.round(sampleRate * 2.0);
    for (let i = 0; i < partialSamples; i += 2048) {
      decoder.processSamples(tx1.samples.subarray(i, Math.min(partialSamples, i + 2048)));
    }
    expect(decoder.getStatus().state).toBe('receiving');
    expect(decoder.getStatus().mode?.id).toBe('robot36');

    // User clicks "取消解碼" -> must abort without completing and return to Free-run
    decoder.cancelCurrentFrame();
    expect(completed.length).toBe(0);
    expect(decoder.getStatus().state).toBe('freerun');

    // Next VIS transmission (Martin M1) arrives -> must detect VIS and complete normally
    for (let i = 0; i < tx2.samples.length; i += 2048) {
      decoder.processSamples(tx2.samples.subarray(i, Math.min(tx2.samples.length, i + 2048)));
    }
    decoder.processSamples(new Float32Array(Math.round(sampleRate * 0.3)));

    expect(completed.length).toBe(1);
    expect(completed[0].mode.id).toBe('martin1');
    expect(completed[0].visDetected).toBe(true);

    // Verify default phase offset helper (~1.8% of frame duration)
    expect(getDefaultPhaseOffsetMs(r36)).toBeCloseTo(2.7, 1);
    expect(getDefaultPhaseOffsetMs(m1)).toBeCloseTo(8.0, 1);
  });

  it('preserves straight live alignment on finalization (+2.7ms default phase redraw) even across mid-frame audio buffer drops', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    // Clean reference decoded & redrawn with default +2.7ms phase offset
    const cleanFrame = decodeSstvOffline(tx.samples, sampleRate, { chunkSize: 2048 });
    expect(cleanFrame).not.toBeNull();
    const defaultPhaseMs = getDefaultPhaseOffsetMs(mode);
    const cleanDefaultRedraw = redrawDecodedFrame(cleanFrame!, {
      slantPpm: cleanFrame!.slantPpm,
      phaseMs: defaultPhaseMs,
    });

    // Inject multiple realistic OS audio buffer glitches mid-frame:
    // -4 ms drop at line 55, -4 ms drop at line 120, +5 ms insertion at line 175
    const visSamples = Math.round(0.91 * sampleRate);
    const lineSamples = Math.round((mode.frameMs / 1000) * sampleRate);
    const cut1 = visSamples + 55 * lineSamples + Math.round(0.05 * sampleRate);
    const cut2 = visSamples + 120 * lineSamples + Math.round(0.05 * sampleRate);
    const ins3 = visSamples + 175 * lineSamples + Math.round(0.05 * sampleRate);
    const drop4ms = Math.round(0.004 * sampleRate);
    const ins5ms = Math.round(0.005 * sampleRate);

    const p1 = tx.samples.subarray(0, cut1);
    const p2 = tx.samples.subarray(cut1 + drop4ms, cut2);
    const p3 = tx.samples.subarray(cut2 + drop4ms, ins3);
    const pad = new Float32Array(ins5ms); // 5ms silence/glitch insertion
    const p4 = tx.samples.subarray(ins3);
    const glitched = new Float32Array(p1.length + p2.length + p3.length + pad.length + p4.length);
    let off = 0;
    for (const seg of [p1, p2, p3, pad, p4]) {
      glitched.set(seg, off);
      off += seg.length;
    }

    const frame = decodeSstvOffline(glitched, sampleRate, { chunkSize: 2048 });
    expect(frame).not.toBeNull();
    expect(frame!.visDetected).toBe(true);
    expect(frame!.lineSyncEnds?.length).toBe(mode.height);
    // Segmented slant estimation must not be corrupted by the mid-frame jumps
    expect(Math.abs(frame!.slantPpm)).toBeLessThan(120);

    // 1. Live preview must stay straight on both upper and lower halves
    const liveTop = compareImages(refImg, frame!.image, { startRow: 5, endRow: 50 });
    const liveBottom = compareImages(refImg, frame!.image, { startRow: 185, endRow: 235 });
    expect(liveTop.mae).toBeLessThanOrEqual(15);
    expect(liveBottom.mae).toBeLessThanOrEqual(15);

    // 2. Finalization default +2.7ms phase redraw must NEVER tear or corrupt colors
    const finalizedDefault = redrawDecodedFrame(frame!, {
      slantPpm: frame!.slantPpm,
      phaseMs: defaultPhaseMs,
    });
    const topVsClean = compareImages(cleanDefaultRedraw, finalizedDefault, {
      startRow: 5,
      endRow: 50,
    });
    const midVsClean = compareImages(cleanDefaultRedraw, finalizedDefault, {
      startRow: 125,
      endRow: 170,
    });
    const botVsClean = compareImages(cleanDefaultRedraw, finalizedDefault, {
      startRow: 185,
      endRow: 235,
    });

    console.info(
      `[Audio-Glitch Default Redraw] Slant=${frame!.slantPpm.toFixed(1)}ppm LiveBotMAE=${liveBottom.mae.toFixed(2)} RedrawTop=${topVsClean.mae.toFixed(2)} Mid=${midVsClean.mae.toFixed(2)} Bot=${botVsClean.mae.toFixed(2)}`,
    );

    expect(topVsClean.mae).toBeLessThanOrEqual(15);
    expect(midVsClean.mae).toBeLessThanOrEqual(15);
    expect(botVsClean.mae).toBeLessThanOrEqual(15);

    // 3. Auto Slant on this frame must remain in unified coordinates without +16ms jump or tearing
    const autoEst = estimateAutoSlant(frame!);
    expect(Math.abs(autoEst.phaseMs)).toBeLessThanOrEqual(2.0);
    expect(Math.abs(autoEst.slantPpm)).toBeLessThan(150);
    const autoRedrawn = redrawDecodedFrame(frame!, autoEst);
    const autoBot = compareImages(refImg, autoRedrawn, { startRow: 185, endRow: 235 });
    expect(autoBot.mae).toBeLessThanOrEqual(15);
  });

  it('guards Auto Slant against low sync lock (~14%) and never degrades clean or drifted frames', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    // Case A: Heavy signal blockage leaving only ~14% of lines intact (lines 0..32), rest strong noise
    const visSamples = Math.round(0.91 * sampleRate);
    const lineSamples = Math.round((mode.frameMs / 1000) * sampleRate);
    const blocked = new Float32Array(tx.samples);
    const blockStart = visSamples + 32 * lineSamples;
    let seed = 0x51a7c0de;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let i = blockStart; i < blocked.length; i++) {
      // Strong non-SSTV interference burying the signal
      blocked[i] = nextRand() * 0.9;
    }

    const lowLockFrame = decodeSstvOffline(blocked, sampleRate, { chunkSize: 2048 });
    expect(lowLockFrame).not.toBeNull();
    expect(lowLockFrame!.syncQuality).toBeLessThan(0.22);

    const lowLockEst = estimateAutoSlant(lowLockFrame!);
    console.info(
      `[Low-Lock AutoSlant] SyncQ=${(lowLockFrame!.syncQuality * 100).toFixed(1)}% BaseSlant=${lowLockFrame!.slantPpm.toFixed(1)}ppm AutoSlant=${lowLockEst.slantPpm.toFixed(1)}ppm Phase=${lowLockEst.phaseMs.toFixed(2)}ms`,
    );
    // Must refuse to invent extreme slant or wild phase offset
    expect(Math.abs(lowLockEst.slantPpm - lowLockFrame!.slantPpm)).toBeLessThan(5);
    expect(Math.abs(lowLockEst.slantPpm)).toBeLessThan(120);
    expect(lowLockEst.phaseMs).toBe(0);

    // Case B: Unslanted +1200 ppm drifted frame (simulating missed live slant tracking) must still be rescued
    const drifted = resampleLinear(tx.samples, 1.0012);
    const driftedFrame = decodeSstvOffline(drifted, sampleRate, { chunkSize: 2048 });
    expect(driftedFrame).not.toBeNull();

    const spms = driftedFrame!.internalSampleRate / 1000;
    const nominalLine = mode.frameMs * spms;
    const unslantedLineSyncs = Array.from(
      { length: mode.height },
      (_, f) => driftedFrame!.anchorSample + f * nominalLine,
    );
    const unslantedFrame: DecodedFrame = {
      ...driftedFrame!,
      slantPpm: 0,
      lockedSyncs: [],
      lineSyncEnds: unslantedLineSyncs,
    };

    const rescuedEst = estimateAutoSlant(unslantedFrame);
    const rescuedImg = redrawDecodedFrame(unslantedFrame, rescuedEst);
    const rescuedMetrics = compareImages(refImg, rescuedImg);
    console.info(
      `[Unslanted +1200ppm Rescue] EstSlant=${rescuedEst.slantPpm.toFixed(1)}ppm Phase=${rescuedEst.phaseMs.toFixed(2)}ms MAE=${rescuedMetrics.mae.toFixed(2)}`,
    );
    expect(Math.abs(rescuedEst.slantPpm - 1200)).toBeLessThan(100);
    expect(Math.abs(rescuedEst.phaseMs)).toBeLessThan(5);
    expect(rescuedMetrics.mae).toBeLessThanOrEqual(15);
  });

  it('recovers automatically via 2-line wide re-lock after strong mid-frame interference and +32ms phase shift', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });

    const visSamples = Math.round(0.91 * sampleRate);
    const lineSamples = Math.round((mode.frameMs / 1000) * sampleRate);

    // Inject 12 lines of loud broadband + swept-tone interference (louder than SSTV signal, -3 dB SNR)
    // combined with a +32 ms phase jump right in the middle of the frame (far outside +-8.25ms narrow window!)
    const burstStart = visSamples + 96 * lineSamples;
    const burstEnd = visSamples + 108 * lineSamples;
    const shift32ms = Math.round(0.032 * sampleRate);

    const before = tx.samples.subarray(0, burstStart);
    const burstLen = burstEnd - burstStart + shift32ms;
    const burst = new Float32Array(burstLen);
    let seed = 0x1234abcd;
    const nextRand = () => {
      seed = (seed * 1664525 + 1013904223) >>> 0;
      return (seed / 0xffffffff) * 2 - 1;
    };
    for (let i = 0; i < burstLen; i++) {
      const t = i / sampleRate;
      // Voice-like swept interference + strong white noise
      const sweep = Math.sin(2 * Math.PI * (650 + 700 * Math.sin(2 * Math.PI * 3.5 * t)) * t);
      const orig = burstStart + i < tx.samples.length ? tx.samples[burstStart + i] : 0;
      burst[i] = orig * 0.4 + sweep * 0.65 + nextRand() * 0.55;
    }
    const after = tx.samples.subarray(burstEnd);

    const interfered = new Float32Array(before.length + burst.length + after.length);
    interfered.set(before, 0);
    interfered.set(burst, before.length);
    interfered.set(after, before.length + burst.length);

    const frame = decodeSstvOffline(interfered, sampleRate, { chunkSize: 2048 });
    expect(frame).not.toBeNull();
    expect(frame!.visDetected).toBe(true);

    // Pre-interference region (lines 5..92) must be clean
    const preMetrics = compareImages(refImg, frame!.image, { startRow: 5, endRow: 92 });
    // Post-interference recovery region (lines 118..235) must re-lock cleanly with zero permanent tear!
    const postMetrics = compareImages(refImg, frame!.image, { startRow: 118, endRow: 235 });

    // Verify segmented slant wasn't poisoned by the +32 ms re-lock jump right near midpoint
    expect(Math.abs(frame!.slantPpm)).toBeLessThan(150);

    // Verify post-decode redraw with default phase also preserves post-recovery alignment
    const cleanFrame = decodeSstvOffline(tx.samples, sampleRate, { chunkSize: 2048 })!;
    const defaultPhaseMs = getDefaultPhaseOffsetMs(mode);
    const cleanDefault = redrawDecodedFrame(cleanFrame, {
      slantPpm: cleanFrame.slantPpm,
      phaseMs: defaultPhaseMs,
    });
    const recoveredDefault = redrawDecodedFrame(frame!, {
      slantPpm: frame!.slantPpm,
      phaseMs: defaultPhaseMs,
    });
    const postRedrawMetrics = compareImages(cleanDefault, recoveredDefault, {
      startRow: 118,
      endRow: 235,
    });

    console.info(
      `[Strong Interference +32ms Shift] PreMAE=${preMetrics.mae.toFixed(2)} PostMAE=${postMetrics.mae.toFixed(2)} PostRedrawMAE=${postRedrawMetrics.mae.toFixed(2)} Slant=${frame!.slantPpm.toFixed(1)}ppm SyncQ=${(frame!.syncQuality * 100).toFixed(1)}%`,
    );

    expect(preMetrics.mae).toBeLessThanOrEqual(15);
    expect(postMetrics.mae).toBeLessThanOrEqual(15);
    expect(postRedrawMetrics.mae).toBeLessThanOrEqual(15);
  });

  it('maintains straight horizontal sync (no multi-line false sync blocks or slant wander) under weak -50 dB fading signal', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;

    // Build worst-case anime/portrait-like test image with tall vertical dark-to-bright edges
    // (1500 Hz dark pillars adjacent to 2300 Hz bright areas) that previously baited false 2-line wide locks
    const refImg = generateTestPattern(mode.width, mode.height);
    for (let y = 10; y < mode.height - 10; y++) {
      for (let x = 70; x < 96; x++) {
        const o = (y * mode.width + x) * 4;
        refImg.data[o] = 12;
        refImg.data[o + 1] = 10;
        refImg.data[o + 2] = 18;
      }
      for (let x = 96; x < 140; x++) {
        const o = (y * mode.width + x) * 4;
        refImg.data[o] = 242;
        refImg.data[o + 1] = 236;
        refImg.data[o + 2] = 245;
      }
    }

    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true, amplitude: 0.004 });

    for (const baseSnrDb of [4.5, 0.5]) {
      const weakNoisy = new Float32Array(tx.samples.length);
      const visEndSample = Math.round(0.95 * sampleRate);
      let seed = 0x77ea4519 ^ Math.round(baseSnrDb * 100);
      const gaussian = () => {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const u1 = Math.max(1e-7, seed / 0xffffffff);
        seed = (seed * 1664525 + 1013904223) >>> 0;
        const u2 = seed / 0xffffffff;
        return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
      };

      const sigRms = 0.004 / Math.SQRT2;
      const noiseStd = sigRms / Math.pow(10, baseSnrDb / 20);
      const visNoiseStd = sigRms / Math.pow(10, 7.5 / 20);
      for (let i = 0; i < tx.samples.length; i++) {
        // Deep fading dips (-3 dB below baseSnrDb) force frequent VIS-Lock <-> Flywheel transitions
        const fade =
          i < visEndSample
            ? 1.0
            : 0.78 + 0.35 * Math.cos((2 * Math.PI * (i - visEndSample)) / (sampleRate * 3.6));
        const nScale = i < visEndSample ? visNoiseStd : noiseStd;
        weakNoisy[i] = tx.samples[i] * fade + gaussian() * nScale;
      }

      const frame = decodeSstvOffline(weakNoisy, sampleRate, { chunkSize: 2048 });
      expect(frame).not.toBeNull();
      expect(frame!.visDetected).toBe(true);
      expect(frame!.mode.id).toBe('robot36');
      expect(frame!.lineSyncEnds?.length).toBe(mode.height);

      // 1. Verify NO line ever jumps onto a false sync block (every line stays within +-3.0 ms!)
      const spms = frame!.internalSampleRate / 1000;
      const nominalLineSamples = mode.frameMs * spms;
      const anchor = frame!.lineSyncEnds![0];
      let maxSyncErrMs = 0;
      for (let f = 0; f < mode.height; f++) {
        const expected = anchor + f * nominalLineSamples;
        const errMs = Math.abs(frame!.lineSyncEnds![f] - expected) / spms;
        if (errMs > maxSyncErrMs) maxSyncErrMs = errMs;
      }

      // 2. Verify live slant never wanders off to +600 ppm even when SyncQ drops to ~40-65%
      const metrics = compareImages(refImg, frame!.image);
      console.info(
        `[Weak -50dB SNR=${baseSnrDb}dB R36] MaxSyncErr=${maxSyncErrMs.toFixed(2)}ms Slant=${frame!.slantPpm.toFixed(1)}ppm SyncQ=${(frame!.syncQuality * 100).toFixed(1)}% MAE=${metrics.mae.toFixed(2)}`,
      );

      expect(maxSyncErrMs).toBeLessThanOrEqual(3.0);
      expect(Math.abs(frame!.slantPpm)).toBeLessThan(90);
      if (baseSnrDb >= 4.0) {
        expect(metrics.mae).toBeLessThanOrEqual(32);
      }
    }
  });

  it('captures full rawFrequencies on Free-run Manual Capture (missed VIS) and rescues both Slant and Horizontal Phase', () => {
    const sampleRate = 48000;
    const mode = getModeById('robot36')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    // Encode WITHOUT VIS header and apply +900 ppm clock drift
    const txNoVis = encodeSstv(refImg, mode, { sampleRate, includeVis: false });
    const drifted = resampleLinear(txNoVis.samples, 1.0009);

    // Prepend 4.255s of silence (~28.37 lines -> forces arbitrary horizontal offset AND vertical Free-run wrap!)
    const leadSamples = Math.round(4.255 * sampleRate);
    const tailSamples = Math.round(0.25 * sampleRate);
    const stream = new Float32Array(leadSamples + drifted.length + tailSamples);
    stream.set(drifted, leadSamples);

    const capturedFrames: DecodedFrame[] = [];
    const decoder = new SstvDecoder({
      sampleRate,
      autoVis: true,
      freeRunMode: mode,
      callbacks: {
        onFrameComplete: (f) => capturedFrames.push(f),
      },
    });

    for (let i = 0; i < stream.length; i += 2048) {
      decoder.processSamples(stream.subarray(i, Math.min(stream.length, i + 2048)));
    }
    expect(decoder.getStatus().state).toBe('freerun');
    expect(capturedFrames.length).toBe(0);

    // User clicks "Manual Capture" while monitoring in Free-run
    const captured = decoder.stopAndCapture();
    expect(captured).not.toBeNull();
    expect(capturedFrames.length).toBe(1);
    // Free-run keeps running seamlessly after snapshot
    expect(decoder.getStatus().state).toBe('freerun');
    expect(captured!.visDetected).toBe(false);
    expect(captured!.rawFrequencies.length).toBeGreaterThan(sampleRate * 5);
    expect(captured!.lineSyncEnds?.length).toBe(mode.height);
    expect(captured!.lineChronOrder?.length).toBe(mode.height);

    // Run one-click Auto Slant + lossless redraw on the missed-VIS Free-run capture
    const autoEst = estimateAutoSlant(captured!);
    const rescued = redrawDecodedFrame(captured!, autoEst);

    // Since Free-run wrapped vertically by ~28 rows, find the vertical circular row shift
    // that aligns rescued with refImg and verify horizontal + slant recovery is razor-sharp!
    let bestShift = 0;
    let bestMae = Infinity;
    for (let shift = 0; shift < mode.height; shift++) {
      // Compare 30 sampled rows across full image height for fast shift lookup
      let errSum = 0;
      let count = 0;
      for (let y = 10; y < mode.height - 10; y += 8) {
        const refRow = y;
        const capRow = (y + shift) % mode.height;
        for (let x = 20; x < mode.width - 20; x += 4) {
          const ro = (refRow * mode.width + x) * 4;
          const co = (capRow * mode.width + x) * 4;
          errSum +=
            Math.abs(refImg.data[ro] - rescued.data[co]) +
            Math.abs(refImg.data[ro + 1] - rescued.data[co + 1]) +
            Math.abs(refImg.data[ro + 2] - rescued.data[co + 2]);
          count += 3;
        }
      }
      const mae = errSum / count;
      if (mae < bestMae) {
        bestMae = mae;
        bestShift = shift;
      }
    }

    // Apply Vertical Roll directly via redrawDecodedFrame() and confirm end-to-end unrolling
    // preserves Slant and Robot 36 even/odd chroma fidelity!
    const unrolled = redrawDecodedFrame(captured!, {
      slantPpm: autoEst.slantPpm,
      phaseMs: autoEst.phaseMs,
      verticalShiftRows: bestShift,
    });
    const fullMetrics = compareImages(
      refImg,
      unrolled,
      { startRow: 4, endRow: mode.height - 4 },
    );

    // Negative equivalent shift (bestShift - height) must produce bit-identical pixels
    const unrolledNeg = redrawDecodedFrame(captured!, {
      slantPpm: autoEst.slantPpm,
      phaseMs: autoEst.phaseMs,
      verticalShiftRows: bestShift - mode.height,
    });
    expect(unrolledNeg.data).toEqual(unrolled.data);

    console.info(
      `[Free-run Manual Capture Rescue] EstSlant=${autoEst.slantPpm.toFixed(1)}ppm Phase=${autoEst.phaseMs.toFixed(2)}ms WrapShift=${bestShift} FullMAE=${fullMetrics.mae.toFixed(2)}`,
    );

    expect(Math.abs(autoEst.slantPpm - 900)).toBeLessThan(120);
    expect(fullMetrics.mae).toBeLessThanOrEqual(15);
  });

  it('performs exact circular vertical row roll for positive, negative, and wrap-around shifts without black borders', () => {
    const width = 16;
    const height = 24;
    const srcData = new Uint8ClampedArray(width * height * 4);
    for (let y = 0; y < height; y++) {
      for (let x = 0; x < width; x++) {
        const o = (y * width + x) * 4;
        // Distinct non-zero RGBA fingerprint per (x, y)
        srcData[o] = 10 + y * 9;
        srcData[o + 1] = 20 + x * 11;
        srcData[o + 2] = 30 + ((y * 7 + x * 3) % 200);
        srcData[o + 3] = 255;
      }
    }
    const src: ImageBuffer = { width, height, data: srcData };

    const shifts = [0, 1, -1, 7, -7, 12, -12, height - 1, -(height - 1), height, -height, height + 5, -(height + 5)];
    for (const shift of shifts) {
      const rolled = rollImageRowsCircular(src, shift);
      expect(rolled.width).toBe(width);
      expect(rolled.height).toBe(height);
      expect(rolled.data.length).toBe(srcData.length);

      for (let y = 0; y < height; y++) {
        const srcY = (((y + shift) % height) + height) % height;
        for (let x = 0; x < width; x++) {
          const dstOff = (y * width + x) * 4;
          const srcOff = (srcY * width + x) * 4;
          expect(rolled.data[dstOff]).toBe(srcData[srcOff]);
          expect(rolled.data[dstOff + 1]).toBe(srcData[srcOff + 1]);
          expect(rolled.data[dstOff + 2]).toBe(srcData[srcOff + 2]);
          expect(rolled.data[dstOff + 3]).toBe(255);
        }
      }
    }
  });

  it('repairs tears by hand: row ranges put lost audio back in place, straightening undoes false steps', () => {
    const sampleRate = 48000;
    for (const modeId of ['pd50', 'scottie1', 'robot36'] as const) {
      const mode = getModeById(modeId)!;
      const refImg = generateTestPattern(mode.width, mode.height);
      const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });
      const ppm = 400;
      const frame = decodeSstvOffline(resampleLinear(tx.samples, 1 + ppm * 1e-6), sampleRate)!;
      const spms = frame.internalSampleRate / 1000;
      const lines = frame.lineSyncEnds!.length;
      const mae = (image: ImageBuffer): number => compareImages(refImg, image).mae;
      const clean = mae(redrawDecodedFrame(frame, { slantPpm: frame.slantPpm, phaseMs: 0 }));

      // Two ranges pushed out of place, as false repairs do
      const from = Math.round(lines * 0.3);
      const to = Math.round(lines * 0.6);
      const torn: DecodedFrame = {
        ...frame,
        lineSyncEnds: frame.lineSyncEnds!.map(
          (pos, f) => pos + (f >= to ? -9 : f >= from ? 14 : 0) * spms,
        ),
      };
      const settings = { slantPpm: frame.slantPpm, phaseMs: 0 };
      const rows = (firstLine: number, endLine: number, offsetMs: number) => ({
        startRow: firstLine * mode.linesPerFrame,
        endRow: endLine * mode.linesPerFrame - 1,
        offsetMs,
      });
      expect(mae(redrawDecodedFrame(torn, settings))).toBeGreaterThan(clean + 15);
      const shifted = redrawDecodedFrame(torn, {
        ...settings,
        rowShifts: [rows(from, to, -14), rows(to, lines, 9)],
      });
      expect(mae(shifted)).toBeCloseTo(clean, 1);

      const straight = redrawDecodedFrame(torn, { slantPpm: ppm, phaseMs: 0, straighten: true });
      expect(mae(straight)).toBeLessThan(clean + 1.5);
    }
  });

  it('finds the slant of a straightened picture where noise hides the sync of every single line', () => {
    const sampleRate = 48000;
    const mode = getModeById('pd50')!;
    const refImg = generateTestPattern(mode.width, mode.height);
    const tx = encodeSstv(refImg, mode, { sampleRate, includeVis: true });
    for (const ppm of [800, -300]) {
      const audio = resampleLinear(tx.samples, 1 + ppm * 1e-6);
      const noisy = addAwgn(audio, -5, 77);
      noisy.set(audio.subarray(0, Math.round(1.1 * sampleRate))); // the header gets through
      const frame = decodeSstvOffline(noisy, sampleRate)!;
      const phaseMs = getDefaultPhaseOffsetMs(mode);
      const found = estimateStraightSlant(frame);
      expect(Math.abs(found.slantPpm - ppm)).toBeLessThan(30);
      expect(Math.abs(found.phaseMs - phaseMs)).toBeLessThan(1);

      const mae = (image: ImageBuffer): number => compareImages(refImg, image).mae;
      const received = mae(redrawDecodedFrame(frame, { slantPpm: frame.slantPpm, phaseMs: 0 }));
      const straight = mae(
        redrawDecodedFrame(frame, {
          slantPpm: found.slantPpm,
          phaseMs: found.phaseMs - phaseMs,
          straighten: true,
        }),
      );
      expect(straight).toBeLessThan(received - 10);
    }
  });

  it('adds up overlapping row ranges and lets a range run over the bottom edge', () => {
    const shifts = [
      { startRow: 10, endRow: 20, offsetMs: 3 },
      { startRow: 15, endRow: 30, offsetMs: -1 },
      { startRow: 90, endRow: 5, offsetMs: 2 },
    ];
    expect([0, 5, 6, 10, 15, 20, 21, 30, 31, 90, 99].map((row) => getRowShiftMs(shifts, row))).toEqual([
      2, 2, 0, 3, 2, 2, -1, -1, 0, 2, 2,
    ]);
  });
});
