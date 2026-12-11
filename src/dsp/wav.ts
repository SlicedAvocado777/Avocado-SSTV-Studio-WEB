export interface DecodedWav {
  readonly samples: Float32Array;
  readonly sampleRate: number;
  readonly channels: number;
  readonly bitDepth: number;
}

/**
 * Encodes mono Float32 PCM [-1, 1] into a standard 16-bit PCM RIFF/WAVE Uint8Array.
 */
export function encodeWav(samples: Float32Array, sampleRate: number): Uint8Array {
  const numChannels = 1;
  const bitsPerSample = 16;
  const bytesPerSample = bitsPerSample / 8;
  const dataSize = samples.length * bytesPerSample;
  const buffer = new ArrayBuffer(44 + dataSize);
  const view = new DataView(buffer);

  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, 36 + dataSize, true);
  writeAscii(view, 8, 'WAVE');

  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true); // PCM fmt chunk size
  view.setUint16(20, 1, true); // PCM format
  view.setUint16(22, numChannels, true);
  view.setUint32(24, Math.round(sampleRate), true);
  view.setUint32(28, Math.round(sampleRate) * numChannels * bytesPerSample, true);
  view.setUint16(32, numChannels * bytesPerSample, true);
  view.setUint16(34, bitsPerSample, true);

  writeAscii(view, 36, 'data');
  view.setUint32(40, dataSize, true);

  let offset = 44;
  for (let i = 0; i < samples.length; i++) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    const int16 = clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
    view.setInt16(offset, Math.max(-32768, Math.min(32767, int16)), true);
    offset += 2;
  }

  return new Uint8Array(buffer);
}

/**
 * Decodes a RIFF/WAVE file (8/16/24-bit integer PCM or 32-bit IEEE float PCM)
 * into mono Float32Array samples in [-1, 1].
 */
export function decodeWav(bytes: Uint8Array): DecodedWav {
  if (bytes.byteLength < 44) {
    throw new Error('Invalid WAV: file too small');
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (readAscii(view, 0, 4) !== 'RIFF' || readAscii(view, 8, 4) !== 'WAVE') {
    throw new Error('Invalid WAV: missing RIFF/WAVE header');
  }

  let audioFormat = 0;
  let channels = 0;
  let sampleRate = 0;
  let bitDepth = 0;
  let dataOffset = -1;
  let dataSize = 0;

  let pos = 12;
  while (pos + 8 <= bytes.byteLength) {
    const chunkId = readAscii(view, pos, 4);
    const chunkSize = view.getUint32(pos + 4, true);
    const chunkBody = pos + 8;

    if (chunkId === 'fmt ') {
      if (chunkSize < 16) throw new Error('Invalid WAV: truncated fmt chunk');
      audioFormat = view.getUint16(chunkBody, true);
      channels = view.getUint16(chunkBody + 2, true);
      sampleRate = view.getUint32(chunkBody + 4, true);
      bitDepth = view.getUint16(chunkBody + 14, true);
    } else if (chunkId === 'data') {
      dataOffset = chunkBody;
      dataSize = Math.min(chunkSize, bytes.byteLength - chunkBody);
      break;
    }

    // Chunks are word-aligned (padded to even byte boundary)
    pos = chunkBody + chunkSize + (chunkSize & 1);
  }

  if (dataOffset < 0 || channels === 0 || sampleRate === 0) {
    throw new Error('Invalid WAV: missing fmt or data chunk');
  }
  if (audioFormat !== 1 && audioFormat !== 3) {
    throw new Error(`Unsupported WAV audio format: ${audioFormat}`);
  }

  const bytesPerSample = bitDepth / 8;
  const frameSize = bytesPerSample * channels;
  const frameCount = Math.floor(dataSize / frameSize);
  const samples = new Float32Array(frameCount);

  for (let i = 0; i < frameCount; i++) {
    let acc = 0;
    const frameStart = dataOffset + i * frameSize;
    for (let ch = 0; ch < channels; ch++) {
      const samplePos = frameStart + ch * bytesPerSample;
      let val = 0;
      if (audioFormat === 3 && bitDepth === 32) {
        val = view.getFloat32(samplePos, true);
      } else if (bitDepth === 16) {
        val = view.getInt16(samplePos, true) / 32768;
      } else if (bitDepth === 8) {
        val = (view.getUint8(samplePos) - 128) / 128;
      } else if (bitDepth === 24) {
        const b0 = view.getUint8(samplePos);
        const b1 = view.getUint8(samplePos + 1);
        const b2 = view.getUint8(samplePos + 2);
        let s = b0 | (b1 << 8) | (b2 << 16);
        if (s & 0x800000) s |= ~0xffffff;
        val = s / 8388608;
      } else {
        throw new Error(`Unsupported WAV bit depth: ${bitDepth}`);
      }
      acc += val;
    }
    samples[i] = acc / channels;
  }

  return { samples, sampleRate, channels, bitDepth };
}

function writeAscii(view: DataView, offset: number, str: string): void {
  for (let i = 0; i < str.length; i++) {
    view.setUint8(offset + i, str.charCodeAt(i));
  }
}

function readAscii(view: DataView, offset: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    s += String.fromCharCode(view.getUint8(offset + i));
  }
  return s;
}
