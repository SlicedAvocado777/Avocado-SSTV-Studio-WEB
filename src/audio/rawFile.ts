/**
 * RAW files keep the received signal of a picture together with its settings, so that it can be corrected again
 * after the page was closed.
 *
 * Layout: "AVORAW", format version, protocol, then (gzip) the length of a JSON header, the header, and the arrays
 * it lists. Files come from anywhere: everything read from them is checked.
 */

import {
  AVOXA_MODES,
  WEFAX_MAX_LINES,
  getBaseLayerSpec,
  getFrameCount,
  getModeById,
  getWefaxWidth,
  redrawDecodedFrame,
  withRedrawnPixels,
} from '../dsp';
import type {
  AvoxaModeSpec,
  BaseLayerState,
  DecodedFrame,
  RowShift,
  WefaxColorLineShift,
  WefaxDecodedFrame,
  WefaxIoc,
  WefaxLpm,
} from '../dsp';
import type { RadioProtocol } from './protocol';

export const RAW_FILE_EXTENSION = 'avoraw';
/** For file pickers that take pictures and RAW files. Phones only know the extension as plain data. */
export const PICTURE_FILE_ACCEPT = `image/*,.${RAW_FILE_EXTENSION},application/octet-stream`;

const MAGIC = [0x41, 0x56, 0x4f, 0x52, 0x41, 0x57];
const FORMAT_VERSION = 1;
const PREFIX_BYTES = MAGIC.length + 2;
/** The position in this list is stored in the file: only ever append. */
const PROTOCOL_CODES: readonly RadioProtocol[] = ['sstv', 'wefax', 'avoxa'];
/** Above the largest picture of any protocol; stops files that unpack without end. */
const MAX_UNPACKED_BYTES = 128e6;
/** SSTV frequencies are kept in steps of 0.1 Hz. */
const FREQUENCY_SCALE = 10;

/** Settings of the picture, as shown on the adjust page. */
export interface RawPictureSettings {
  readonly timestamp: number;
  readonly rotationDeg: 0 | 90 | 180 | 270;
  readonly slantPpm: number;
  readonly phaseMs: number;
  readonly verticalShiftRows: number;
  readonly rowShifts: readonly RowShift[];
  readonly straighten: boolean;
  readonly colorLineShift: WefaxColorLineShift;
  readonly denoiseStrength?: number;
  readonly restore: boolean;
}

/** AVOXA reception figures, which the received data itself does not contain. */
export interface RawAvoxaInfo {
  readonly modeId: string;
  readonly width: number;
  readonly height: number;
  readonly receivedFrames: number;
  readonly totalFrames: number;
  readonly estimatedSnrDb: number;
  readonly frequencyOffsetHz: number;
  readonly clockDriftPpm: number;
  readonly lateJoin: boolean;
}

type RawArray = Float32Array | Int16Array;
type Fields = Readonly<Record<string, unknown>>;

interface RawContent {
  readonly frame: Fields;
  readonly settings: unknown;
  readonly arrays: Readonly<Record<string, RawArray>>;
}

// ---- Container ----

/** Low and high bytes apart, and 16-bit values as differences: packs to less than half the size. */
function encodeArray(values: RawArray): Uint8Array {
  const n = values.length;
  if (values instanceof Int16Array) {
    const out = new Uint8Array(n * 2);
    let previous = 0;
    for (let i = 0; i < n; i++) {
      const delta = values[i] - previous;
      previous = values[i];
      out[i] = delta;
      out[n + i] = delta >> 8;
    }
    return out;
  }
  const bytes = new Uint8Array(values.buffer, values.byteOffset, values.byteLength);
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let b = 0; b < 4; b++) out[b * n + i] = bytes[i * 4 + b];
  }
  return out;
}

function decodeArray(type: 'i16' | 'f32', bytes: Uint8Array, n: number): RawArray {
  if (type === 'i16') {
    const out = new Int16Array(n);
    let previous = 0;
    for (let i = 0; i < n; i++) {
      previous += bytes[i] | (bytes[n + i] << 8);
      out[i] = previous;
    }
    return out;
  }
  const out = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    for (let b = 0; b < 4; b++) out[i * 4 + b] = bytes[b * n + i];
  }
  return new Float32Array(out.buffer);
}

async function pipeBytes(
  bytes: Uint8Array<ArrayBuffer>,
  stream: CompressionStream | DecompressionStream,
  maxBytes: number,
): Promise<Uint8Array> {
  const reader = new Blob([bytes]).stream().pipeThrough(stream).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > maxBytes) {
      await reader.cancel();
      throw new Error('RAW file too large');
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

async function packRawFile(protocol: RadioProtocol, content: RawContent): Promise<Uint8Array> {
  const entries = Object.entries(content.arrays);
  const header = new TextEncoder().encode(
    JSON.stringify({
      frame: content.frame,
      settings: content.settings,
      arrays: entries.map(([name, values]) => ({
        name,
        type: values instanceof Int16Array ? 'i16' : 'f32',
        length: values.length,
      })),
    }),
  );
  const parts = [header, ...entries.map(([, values]) => encodeArray(values))];
  const body = new Uint8Array(4 + parts.reduce((sum, part) => sum + part.length, 0));
  new DataView(body.buffer).setUint32(0, header.length, true);
  let at = 4;
  for (const part of parts) {
    body.set(part, at);
    at += part.length;
  }
  const packed = await pipeBytes(body, new CompressionStream('gzip'), Infinity);
  const file = new Uint8Array(PREFIX_BYTES + packed.length);
  file.set([...MAGIC, FORMAT_VERSION, PROTOCOL_CODES.indexOf(protocol)]);
  file.set(packed, PREFIX_BYTES);
  return file;
}

export function isRawFile(bytes: Uint8Array): boolean {
  return bytes.length > PREFIX_BYTES && MAGIC.every((value, i) => bytes[i] === value);
}

export function getRawFileProtocol(bytes: Uint8Array): RadioProtocol {
  const protocol = PROTOCOL_CODES[bytes[MAGIC.length + 1]];
  if (!isRawFile(bytes) || bytes[MAGIC.length] !== FORMAT_VERSION || !protocol) {
    throw new Error('Not a RAW file of this version');
  }
  return protocol;
}

async function unpackRawFile(protocol: RadioProtocol, bytes: Uint8Array): Promise<RawContent> {
  if (getRawFileProtocol(bytes) !== protocol) throw new Error('RAW file of another protocol');
  const body = await pipeBytes(
    bytes.slice(PREFIX_BYTES),
    new DecompressionStream('gzip'),
    MAX_UNPACKED_BYTES,
  );
  const headerLength = new DataView(body.buffer).getUint32(0, true);
  const header = fieldsOf(JSON.parse(new TextDecoder().decode(body.subarray(4, 4 + headerLength))));
  const arrays: Record<string, RawArray> = {};
  let at = 4 + headerLength;
  for (const entry of listOf(header.arrays)) {
    const { name, type, length } = fieldsOf(entry);
    if (typeof name !== 'string' || (type !== 'i16' && type !== 'f32')) throw new Error('Bad RAW array');
    const n = integer(length, 0, MAX_UNPACKED_BYTES);
    const end = at + n * (type === 'i16' ? 2 : 4);
    if (end > body.length) throw new Error('RAW file is incomplete');
    arrays[name] = decodeArray(type, body.subarray(at, end), n);
    at = end;
  }
  return { frame: fieldsOf(header.frame), settings: header.settings, arrays };
}

// ---- Checks ----

function fieldsOf(value: unknown): Fields {
  if (typeof value !== 'object' || value === null) throw new Error('Bad RAW header');
  return value as Fields;
}

function listOf(value: unknown): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error('Bad RAW header');
  return value;
}

function number(value: unknown, min: number, max: number): number {
  if (typeof value !== 'number' || !(value >= min && value <= max)) throw new Error('Bad RAW value');
  return value;
}

function integer(value: unknown, min: number, max: number): number {
  return Math.round(number(value, min, max));
}

function oneOf<T>(value: unknown, allowed: readonly T[]): T {
  const found = allowed.find((option) => option === value);
  if (found === undefined) throw new Error('Bad RAW value');
  return found;
}

function readSettings(value: unknown): RawPictureSettings {
  const s = fieldsOf(value);
  return {
    timestamp: number(s.timestamp, 0, 8.64e15),
    rotationDeg: oneOf(s.rotationDeg, [0, 90, 180, 270] as const),
    slantPpm: number(s.slantPpm, -10_000, 10_000),
    phaseMs: number(s.phaseMs, -10_000, 10_000),
    verticalShiftRows: integer(s.verticalShiftRows, -10_000, 10_000),
    rowShifts: listOf(s.rowShifts)
      .slice(0, 1000)
      .map(fieldsOf)
      .map((shift) => ({
        startRow: integer(shift.startRow, 0, WEFAX_MAX_LINES),
        endRow: integer(shift.endRow, 0, WEFAX_MAX_LINES),
        offsetMs: number(shift.offsetMs, -10_000, 10_000),
      })),
    straighten: s.straighten === true,
    colorLineShift: oneOf(s.colorLineShift, [0, 1, 2] as const),
    ...(s.denoiseStrength !== undefined && { denoiseStrength: number(s.denoiseStrength, 0, 1) }),
    restore: s.restore === true,
  };
}

function signal<T extends RawArray>(content: RawContent, name: string, type: new () => T): T {
  const values = content.arrays[name];
  if (!(values instanceof type)) throw new Error(`RAW file without ${name}`);
  return values;
}

// ---- SSTV ----

export function packSstvFrame(frame: DecodedFrame, settings: RawPictureSettings): Promise<Uint8Array> {
  const round = (value: number): number => Math.round(value * 1000) / 1000;
  const frequencies = Int16Array.from(frame.rawFrequencies, (hz) =>
    Math.max(-32768, Math.min(32767, Math.round(hz * FREQUENCY_SCALE))),
  );
  return packRawFile('sstv', {
    settings,
    arrays: { frequencies },
    frame: {
      modeId: frame.mode.id,
      sampleRate: frame.internalSampleRate,
      anchorSample: frame.anchorSample,
      visDetected: frame.visDetected,
      visParityOk: frame.visParityOk,
      slantPpm: frame.slantPpm,
      frequencyOffsetHz: frame.frequencyOffsetHz,
      syncQuality: frame.syncQuality,
      decodedLines: frame.decodedLines,
      lockedSyncs: frame.lockedSyncs.map(([line, position]) => [line, round(position)]),
      lineSyncEnds: frame.lineSyncEnds?.map(round),
      lineChronOrder: frame.lineChronOrder,
    },
  });
}

/** The frame comes with the picture as it was adjusted. */
export async function unpackSstvFrame(
  bytes: Uint8Array,
): Promise<{ readonly frame: DecodedFrame; readonly settings: RawPictureSettings }> {
  const content = await unpackRawFile('sstv', bytes);
  const { frame: f } = content;
  const mode = getModeById(String(f.modeId));
  if (!mode) throw new Error('Unknown SSTV mode');
  const lines = getFrameCount(mode);
  const rawFrequencies = Float32Array.from(
    signal(content, 'frequencies', Int16Array),
    (value) => value / FREQUENCY_SCALE,
  );
  const position = (value: unknown): number => number(value, -1e7, 1e8);
  /** JSON has no NaN: a line without a position is stored as `null`. */
  const linePosition = (value: unknown): number => (value === null ? NaN : position(value));
  const perLine = (values: unknown): number[] | undefined => {
    if (values === undefined) return undefined;
    if (listOf(values).length !== lines) throw new Error('Bad RAW line count');
    return listOf(values).map(linePosition);
  };
  const received: Omit<DecodedFrame, 'image'> = {
    mode,
    visDetected: f.visDetected === true,
    visParityOk: typeof f.visParityOk === 'boolean' ? f.visParityOk : null,
    slantPpm: number(f.slantPpm, -10_000, 10_000),
    phaseMs: 0,
    frequencyOffsetHz: number(f.frequencyOffsetHz, -1000, 1000),
    syncQuality: number(f.syncQuality, 0, 1),
    decodedLines: integer(f.decodedLines, 0, mode.height),
    rawFrequencies,
    internalSampleRate: number(f.sampleRate, 4000, 200_000),
    anchorSample: position(f.anchorSample ?? 0),
    lockedSyncs: listOf(f.lockedSyncs).map((pair) => {
      const [line, sample] = listOf(pair);
      return [integer(line, 0, lines), position(sample)] as const;
    }),
    lineSyncEnds: perLine(f.lineSyncEnds),
    lineChronOrder: perLine(f.lineChronOrder),
  };
  const settings = readSettings(content.settings);
  const blank = { width: mode.width, height: mode.height, data: new Uint8ClampedArray() };
  const image = redrawDecodedFrame({ ...received, image: blank }, settings);
  return { frame: { ...received, image }, settings };
}

// ---- WEFAX ----

export function packWefaxFrame(
  frame: WefaxDecodedFrame,
  settings: RawPictureSettings,
): Promise<Uint8Array> {
  return packRawFile('wefax', {
    settings,
    arrays: { frequencies: frame.rawFreqDeciHz },
    frame: {
      ioc: frame.ioc,
      lpm: frame.lpm,
      color: frame.color,
      height: frame.height,
      sampleRate: frame.storeSampleRate,
      anchorSample: frame.anchorSample,
      slantPpm: frame.slantPpm,
      aptStartDetected: frame.aptStartDetected,
      aptStopDetected: frame.aptStopDetected,
      phasingLocked: frame.phasingLocked,
      phasingInverted: frame.phasingInverted,
    },
  });
}

export async function unpackWefaxFrame(
  bytes: Uint8Array,
): Promise<{ readonly frame: WefaxDecodedFrame; readonly settings: RawPictureSettings }> {
  const content = await unpackRawFile('wefax', bytes);
  const { frame: f } = content;
  const ioc = oneOf<WefaxIoc>(f.ioc, [576, 288]);
  const frame = withRedrawnPixels({
    ioc,
    lpm: oneOf<WefaxLpm>(f.lpm, [60, 90, 120, 240]),
    color: f.color === true,
    width: getWefaxWidth(ioc),
    height: integer(f.height, 1, WEFAX_MAX_LINES),
    colorLineShift: 0,
    aptStartDetected: f.aptStartDetected === true,
    aptStopDetected: f.aptStopDetected === true,
    phasingLocked: f.phasingLocked === true,
    phasingInverted: f.phasingInverted === true,
    slantPpm: number(f.slantPpm, -10_000, 10_000),
    phaseMs: 0,
    rawFreqDeciHz: signal(content, 'frequencies', Int16Array),
    storeSampleRate: number(f.sampleRate, 1000, 200_000),
    anchorSample: number(f.anchorSample, -1e7, 1e8),
  });
  return { frame, settings: readSettings(content.settings) };
}

// ---- AVOXA ----

export function packAvoxaFrame(
  { means, variance, observed, precision }: BaseLayerState,
  info: RawAvoxaInfo,
  settings: RawPictureSettings,
): Promise<Uint8Array> {
  return packRawFile('avoxa', {
    settings,
    arrays: { variance, observed, precision },
    frame: {
      ...info,
      estimatedSnrDb: Number.isFinite(info.estimatedSnrDb) ? info.estimatedSnrDb : 0,
      means,
    },
  });
}

export async function unpackAvoxaFrame(bytes: Uint8Array): Promise<{
  readonly state: BaseLayerState;
  readonly mode: AvoxaModeSpec;
  readonly info: RawAvoxaInfo;
  readonly settings: RawPictureSettings;
}> {
  const content = await unpackRawFile('avoxa', bytes);
  const { frame: f } = content;
  const mode = AVOXA_MODES.find(({ id }) => id === f.modeId);
  if (!mode) throw new Error('Unknown AVOXA mode');
  const width = integer(f.width, 16, 4096);
  const height = integer(f.height, 16, 4096);
  const spec = getBaseLayerSpec(width, height, mode);
  const size = spec.planes.reduce((sum, plane) => sum + plane.width * plane.height, 0);
  const coefficients = (name: string): Float32Array => {
    const values = signal(content, name, Float32Array);
    if (values.length !== size) throw new Error('Bad RAW picture size');
    return values;
  };
  const means = listOf(f.means).map((mean) => number(mean, -1e6, 1e6));
  if (means.length !== spec.planes.length) throw new Error('Bad RAW header');
  const totalFrames = integer(f.totalFrames, 1, 1e5);
  return {
    mode,
    state: {
      spec,
      means,
      variance: coefficients('variance'),
      observed: coefficients('observed'),
      precision: coefficients('precision'),
    },
    info: {
      modeId: mode.id,
      width,
      height,
      receivedFrames: integer(f.receivedFrames, 0, totalFrames),
      totalFrames,
      estimatedSnrDb: number(f.estimatedSnrDb, -200, 200),
      frequencyOffsetHz: number(f.frequencyOffsetHz, -5000, 5000),
      clockDriftPpm: number(f.clockDriftPpm, -1e5, 1e5),
      lateJoin: f.lateJoin === true,
    },
    settings: readSettings(content.settings),
  };
}
