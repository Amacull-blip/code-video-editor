// 効果音・BGM の再生
// すべての音は master を通り、スピーカーと「書き出し用の音声トラック」の両方へ流れる

let ac: AudioContext | null = null;
let master: GainNode;
let streamDest: MediaStreamAudioDestinationNode;
const buffers = new Map<string, AudioBuffer>();
const pending = new Map<string, Blob>(); // まだデコードしていない素材
const levels = new Map<string, Float32Array>(); // 口パク用の音量（1/60秒ごと）
let onDecoded: () => void = () => {};
export function setOnDecoded(cb: () => void) {
  onDecoded = cb;
}

const LEVEL_RATE = 60;
function analyse(name: string, buf: AudioBuffer) {
  const d = buf.getChannelData(0);
  const step = Math.floor(buf.sampleRate / LEVEL_RATE);
  const out = new Float32Array(Math.ceil(d.length / step));
  let peak = 1e-6;
  for (let i = 0; i < out.length; i++) {
    let sum = 0;
    const end = Math.min(d.length, (i + 1) * step);
    for (let j = i * step; j < end; j++) sum += d[j] * d[j];
    out[i] = Math.sqrt(sum / Math.max(1, end - i * step));
    peak = Math.max(peak, out[i]);
  }
  for (let i = 0; i < out.length; i++) out[i] /= peak; // 0〜1 に正規化
  levels.set(name, out);
}
// 音声の time 秒目の大きさ（0〜1）。口パクに使う
export function voiceLevel(name: string, time: number): number | undefined {
  const l = levels.get(name);
  if (!l) return undefined;
  const i = Math.floor(time * LEVEL_RATE);
  return i >= 0 && i < l.length ? l[i] : 0;
}
// 合成した波形を音声として登録する
export function registerBuffer(name: string, data: Float32Array, sampleRate: number) {
  const a = audioCtx();
  const buf = a.createBuffer(1, data.length, sampleRate);
  buf.copyToChannel(data as Float32Array<ArrayBuffer>, 0);
  buffers.set(name, buf);
  analyse(name, buf);
}
export function soundDur(name: string): number | undefined {
  return buffers.get(name)?.duration;
}

export function audioCtx(): AudioContext {
  if (!ac) {
    ac = new AudioContext();
    master = ac.createGain();
    master.connect(ac.destination);
    streamDest = ac.createMediaStreamDestination();
    master.connect(streamDest);
    makeBuiltins(ac);
  }
  return ac;
}

// タップの中で呼ぶ（スマホは操作の中でないと音が鳴らない）
export function unlockAudio() {
  const a = audioCtx();
  if (a.state === "suspended") a.resume().catch(() => {});
}

export function exportAudioTrack(): MediaStreamTrack | null {
  audioCtx();
  return streamDest.stream.getAudioTracks()[0] ?? null;
}

// ---- 内蔵効果音（素材なしですぐ使える。波形をその場で合成） ----
export const BUILTIN_SE = ["ポン", "ピコ", "キラーン", "ドーン", "シュッ", "ブブー", "ジャン"] as const;

function makeBuiltins(a: AudioContext) {
  const sr = a.sampleRate;
  const make = (name: string, sec: number, f: (t: number) => number) => {
    const b = a.createBuffer(1, Math.ceil(sr * sec), sr);
    const d = b.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.max(-1, Math.min(1, f(i / sr)));
    buffers.set(name, b);
  };
  const env = (t: number, len: number, k = 6) => Math.exp((-k * t) / len) * Math.min(1, t * 400);
  const noise = () => Math.random() * 2 - 1;
  let ph = 0;
  // 周波数が変わる音は位相を積み上げて作る
  const sweep = (f0: number, f1: number, len: number) => (t: number) => {
    const f = f0 + (f1 - f0) * Math.min(1, t / len);
    ph += (2 * Math.PI * f) / sr;
    return Math.sin(ph);
  };
  let s = sweep(900, 500, 0.12);
  make("ポン", 0.25, (t) => s(t) * env(t, 0.25) * 0.8);
  make("ピコ", 0.2, (t) => Math.sign(Math.sin(2 * Math.PI * (t < 0.08 ? 1320 : 1760) * t)) * env(t, 0.2, 3) * 0.25);
  make("キラーン", 0.9, (t) =>
    ([2093, 2637, 3136, 4186].reduce((acc, f, i) => acc + Math.sin(2 * Math.PI * f * t) * (t > i * 0.05 ? 1 : 0), 0) / 4) *
    env(t, 0.9, 5) * (0.75 + 0.25 * Math.sin(2 * Math.PI * 18 * t)) * 0.6,
  );
  ph = 0;
  s = sweep(110, 35, 0.6);
  make("ドーン", 1.0, (t) => (s(t) * 0.9 + noise() * 0.25 * Math.exp(-t * 25)) * env(t, 1.0, 4));
  let prev = 0;
  make("シュッ", 0.3, (t) => {
    const n = noise();
    const hp = n - prev; // 高い音だけ残す
    prev = n;
    return hp * Math.sin(Math.PI * Math.min(1, t / 0.3)) * 0.35;
  });
  make("ブブー", 0.6, (t) => (Math.sign(Math.sin(2 * Math.PI * 140 * t)) * 0.2) * (t % 0.3 < 0.25 ? 1 : 0) * Math.min(1, (0.6 - t) * 30));
  make("ジャン", 0.8, (t) =>
    ([523, 659, 784, 1046].reduce((acc, f) => acc + ((((f * t) % 1) * 2 - 1)), 0) / 4) * env(t, 0.8, 4) * 0.4,
  );
}

// ---- 素材の音声 ----
export function registerAudio(name: string, blob: Blob) {
  pending.set(name, blob);
  buffers.delete(name);
  // 長さを知るために、読み込んだらすぐデコードする
  getBuffer(name).then((b) => b && onDecoded());
}
export function unregisterAudio(name: string) {
  pending.delete(name);
  buffers.delete(name);
  levels.delete(name);
}
export function hasSound(name: string) {
  return buffers.has(name) || pending.has(name) || (BUILTIN_SE as readonly string[]).includes(name);
}
async function getBuffer(name: string): Promise<AudioBuffer | null> {
  const a = audioCtx();
  const b = buffers.get(name);
  if (b) return b;
  const blob = pending.get(name);
  if (!blob) return null;
  try {
    const buf = await a.decodeAudioData(await blob.arrayBuffer());
    buffers.set(name, buf);
    pending.delete(name);
    analyse(name, buf);
    return buf;
  } catch {
    return null;
  }
}
// 再生前に読み込んでおく（再生時の遅れを防ぐ）
export function preload(names: Iterable<string>) {
  for (const n of names) getBuffer(n);
}

export interface Playing {
  stop(): void;
}
export function playSound(name: string, vol = 1, offset = 0, loop = false): Playing {
  const a = audioCtx();
  let src: AudioBufferSourceNode | null = null;
  let stopped = false;
  const start = (buf: AudioBuffer) => {
    if (stopped) return;
    const g = a.createGain();
    g.gain.value = vol;
    src = a.createBufferSource();
    src.buffer = buf;
    src.loop = loop;
    src.connect(g).connect(master);
    const off = loop ? offset % buf.duration : offset;
    if (off < buf.duration) src.start(0, off);
  };
  const b = buffers.get(name);
  if (b) start(b);
  else getBuffer(name).then((x) => x && start(x));
  return {
    stop() {
      stopped = true;
      try {
        src?.stop();
      } catch {
        /* 既に止まっている */
      }
    },
  };
}
