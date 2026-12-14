// 独自の音声合成エンジン（フォルマント合成）
// ひらがなの読みから、声帯の振動（パルス）と息の雑音を作り、
// 口の形（フォルマント）のフィルタに通して声にする。外部の音声データは使っていない。

export const SR = 22050;

export interface VoicePreset {
  id: string;
  label: string;
  f0: number; // 基本の声の高さ (Hz)
  fs: number; // 声道の短さ（フォルマントの倍率）
  breath: number; // 息の混ざり具合
  speed: number; // 話す速さ
  range: number; // 抑揚の大きさ
  open: number; // 声帯が開いている割合（大きいほど柔らかい声）
}

export const VOICES: VoicePreset[] = [
  { id: "男性", label: "男性（低め・落ち着いた声）", f0: 108, fs: 1.0, breath: 0.03, speed: 1.0, range: 0.22, open: 0.55 },
  { id: "女性", label: "女性（高め・明るい声）", f0: 228, fs: 1.17, breath: 0.09, speed: 1.05, range: 0.28, open: 0.68 },
  { id: "中性", label: "中性（男女どちらとも取れる声）", f0: 160, fs: 1.09, breath: 0.06, speed: 1.02, range: 0.24, open: 0.62 },
];
const ALIAS: Record<string, string> = { male: "男性", female: "女性", neutral: "中性", 男: "男性", 女: "女性" };
export function findVoice(id: string): VoicePreset | undefined {
  const key = ALIAS[id] ?? id;
  return VOICES.find((v) => v.id === key);
}

// ---- かな → 拍（モーラ） ----
type V = "a" | "i" | "u" | "e" | "o";
interface Mora {
  c: string; // 子音（"" は母音のみ、N=ん、Q=っ、P=区切り）
  v: V | "";
  pause?: number; // 区切りの長さ (秒)
  q?: boolean; // 疑問（語尾を上げる）
}

const ROWS: Record<string, string> = {
  あいうえお: "",
  かきくけこ: "k",
  がぎぐげご: "g",
  さしすせそ: "s",
  ざじずぜぞ: "z",
  たちつてと: "t",
  だぢづでど: "d",
  なにぬねの: "n",
  はひふへほ: "h",
  ばびぶべぼ: "b",
  ぱぴぷぺぽ: "p",
  まみむめも: "m",
  らりるれろ: "r",
};
const VOWELS: V[] = ["a", "i", "u", "e", "o"];
const KANA = new Map<string, [string, V]>();
for (const [row, c] of Object.entries(ROWS)) [...row].forEach((k, i) => KANA.set(k, [c, VOWELS[i]]));
for (const [k, c, v] of [
  ["や", "y", "a"], ["ゆ", "y", "u"], ["よ", "y", "o"], ["わ", "w", "a"], ["を", "", "o"], ["ゔ", "b", "u"],
  ["ぁ", "", "a"], ["ぃ", "", "i"], ["ぅ", "", "u"], ["ぇ", "", "e"], ["ぉ", "", "o"],
] as [string, string, V][])
  KANA.set(k, [c, v]);
// 音が変わる字
const SPECIAL: Record<string, string> = { し: "sh", じ: "j", ち: "ch", つ: "ts", ぢ: "j", づ: "z", ふ: "f" };

function toHira(s: string) {
  return s.replace(/[ァ-ヶ]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

export function toMora(kana: string): Mora[] {
  const s = [...toHira(kana)];
  const out: Mora[] = [];
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    const next = s[i + 1];
    if ("、，,".includes(ch) || ch === " " || ch === "　") {
      if (out.length && out[out.length - 1].c !== "P") out.push({ c: "P", v: "", pause: 0.18 });
      continue;
    }
    if ("。．.！!？?…\n".includes(ch)) {
      const last = out[out.length - 1];
      if (last && last.c === "P") last.pause = 0.3;
      else out.push({ c: "P", v: "", pause: 0.3, q: "？?".includes(ch) });
      if ("？?".includes(ch)) out[out.length - 1].q = true;
      continue;
    }
    if (ch === "ん") {
      out.push({ c: "N", v: "" });
      continue;
    }
    if (ch === "っ") {
      out.push({ c: "Q", v: "" });
      continue;
    }
    if (ch === "ー" || ch === "〜" || ch === "～") {
      const prev = [...out].reverse().find((m) => m.v);
      if (prev) out.push({ c: "", v: prev.v });
      continue;
    }
    const base = KANA.get(ch);
    if (!base) continue; // 読めない字は飛ばす
    let c = SPECIAL[ch] ?? base[0];
    let v = base[1];
    // 小さい ゃゅょ / ぁぃぅぇぉ と組み合わせる
    if (next && "ゃゅょ".includes(next)) {
      v = next === "ゃ" ? "a" : next === "ゅ" ? "u" : "o";
      if (!["sh", "j", "ch"].includes(c)) c = c + "y";
      i++;
    } else if (next && "ぁぃぅぇぉ".includes(next) && c !== "") {
      v = KANA.get(next)![1];
      if (c === "h" && ch === "ふ") c = "f";
      if (ch === "て" || ch === "で") c = ch === "て" ? "t" : "d";
      if (ch === "う") c = "w";
      i++;
    }
    if (ch === "ゔ") c = "b";
    if (c === "h" && v === "i") c = "hi"; // ひ は少し鋭い息
    out.push({ c, v });
  }
  return out;
}

// ---- 拍 → 音の設計図（5ms ごとのパラメータ） ----
const FORMANTS: Record<V, [number, number, number]> = {
  a: [750, 1220, 2600],
  i: [300, 2250, 3000],
  u: [340, 1350, 2400],
  e: [480, 1850, 2600],
  o: [480, 850, 2600],
};
const VOICELESS = new Set(["k", "ky", "s", "sh", "t", "ch", "ts", "h", "hi", "f", "p", "py", "Q"]);

interface Seg {
  dur: number;
  av: number; // 声の大きさ
  asp: number; // 息（声道を通る雑音）
  fric: number; // 摩擦音（s, sh など）
  fc: number; // 摩擦音の中心周波数
  fbw: number;
  F: [number, number, number];
  B: [number, number, number];
  nasal?: boolean;
  glideFrom?: [number, number, number]; // y, w などの始まりの口の形
  f0?: number; // 拍ごとの高さ（倍率）
}

const silent = (dur: number, F: [number, number, number]): Seg => ({
  dur, av: 0, asp: 0, fric: 0, fc: 3000, fbw: 2000, F, B: [80, 100, 150],
});

function consonantSegs(c: string, vf: [number, number, number]): Seg[] {
  const base = (o: Partial<Seg> & { dur: number }): Seg => ({
    av: 0, asp: 0, fric: 0, fc: 3000, fbw: 2000, F: vf, B: [80, 100, 150], ...o,
  });
  const voicedClosure = (dur: number) => base({ dur, av: 0.18, F: [200, vf[1] * 0.8, vf[2]], B: [60, 300, 400] });
  const c0 = c.replace(/y$/, "");
  const segs: Seg[] = [];
  switch (c0) {
    case "k": segs.push(silent(0.035, vf), base({ dur: 0.014, fric: 0.5, fc: 1900, fbw: 1400 }), base({ dur: 0.022, asp: 0.35 })); break;
    case "g": segs.push(voicedClosure(0.025), base({ dur: 0.01, fric: 0.3, fc: 1900, fbw: 1400, av: 0.2 })); break;
    case "s": segs.push(base({ dur: 0.085, fric: 0.42, fc: 5600, fbw: 2800 })); break;
    case "sh": segs.push(base({ dur: 0.09, fric: 0.48, fc: 3300, fbw: 1900 })); break;
    case "z": segs.push(base({ dur: 0.06, fric: 0.22, fc: 4800, fbw: 2600, av: 0.25 })); break;
    case "j": segs.push(voicedClosure(0.02), base({ dur: 0.055, fric: 0.25, fc: 3100, fbw: 1800, av: 0.25 })); break;
    case "t": segs.push(silent(0.04, vf), base({ dur: 0.012, fric: 0.6, fc: 3800, fbw: 2500 }), base({ dur: 0.012, asp: 0.25 })); break;
    case "d": segs.push(voicedClosure(0.025), base({ dur: 0.01, fric: 0.35, fc: 3500, fbw: 2500, av: 0.2 })); break;
    case "ch": segs.push(silent(0.035, vf), base({ dur: 0.06, fric: 0.48, fc: 3300, fbw: 1900 })); break;
    case "ts": segs.push(silent(0.035, vf), base({ dur: 0.055, fric: 0.4, fc: 5200, fbw: 2800 })); break;
    case "n": segs.push(base({ dur: 0.05, av: 0.45, F: [250, 1500, 2550], B: [90, 300, 300], nasal: true })); break;
    case "m": segs.push(base({ dur: 0.055, av: 0.45, F: [250, 1100, 2400], B: [90, 300, 300], nasal: true })); break;
    case "h": segs.push(base({ dur: 0.065, asp: 0.45 })); break;
    case "hi": segs.push(base({ dur: 0.065, asp: 0.2, fric: 0.3, fc: 4200, fbw: 2200 })); break;
    case "f": segs.push(base({ dur: 0.065, asp: 0.25, fric: 0.18, fc: 1600, fbw: 2500 })); break;
    case "b": segs.push(voicedClosure(0.025), base({ dur: 0.008, fric: 0.25, fc: 1000, fbw: 1200, av: 0.2 })); break;
    case "p": segs.push(silent(0.04, vf), base({ dur: 0.01, fric: 0.5, fc: 1100, fbw: 1500 }), base({ dur: 0.015, asp: 0.25 })); break;
    case "r": segs.push(base({ dur: 0.022, av: 0.5, F: [320, 1400, 1900], B: [80, 150, 200] })); break;
    case "y": break;
    case "w": break;
  }
  return segs;
}

function buildSegs(moras: Mora[], v: VoicePreset, rate: number): Seg[] {
  const MORA = 0.13 / (v.speed * rate);
  const segs: Seg[] = [];
  let lastF: [number, number, number] = FORMANTS.a;
  // 句（区切りから区切りまで）ごとに抑揚を付ける
  let phraseStart = 0;
  const phraseLen = (from: number) => {
    let n = 0;
    for (let j = from; j < moras.length && moras[j].c !== "P"; j++) n++;
    return Math.max(1, n);
  };
  let plen = phraseLen(0);
  let qEnd = false;
  const findQ = (from: number) => {
    for (let j = from; j < moras.length; j++) if (moras[j].c === "P") return !!moras[j].q;
    return false;
  };
  qEnd = findQ(0);

  moras.forEach((m, i) => {
    if (m.c === "P") {
      // 区切り: 直前の母音を少し伸ばしてから無音
      segs.push(silent((m.pause ?? 0.2) / rate, lastF));
      phraseStart = i + 1;
      plen = phraseLen(i + 1);
      qEnd = findQ(i + 1);
      return;
    }
    const k = i - phraseStart; // 句の中で何拍目か
    // 東京式に近い形: 1拍目は低く、2拍目で上がり、だんだん下がる
    let pitch = k === 0 ? 0.92 : 1.12 - (0.3 * (k - 1)) / Math.max(1, plen - 1);
    const lastInPhrase = k === plen - 1;
    if (qEnd && lastInPhrase) pitch = 1.3;
    pitch = 1 + (pitch - 1) * (v.range / 0.24);

    if (m.c === "Q") {
      segs.push({ ...silent(MORA * 0.9, lastF), f0: pitch });
      return;
    }
    if (m.c === "N") {
      const nextV = moras[i + 1]?.v;
      const F: [number, number, number] = nextV ? [250, (FORMANTS[nextV][1] + 1500) / 2, 2500] : [250, 1500, 2550];
      segs.push({ dur: MORA, av: 0.5, asp: 0, fric: 0, fc: 3000, fbw: 2000, F, B: [90, 250, 300], nasal: true, f0: pitch });
      return;
    }
    const vf = FORMANTS[m.v as V];
    const cons = consonantSegs(m.c, vf).map((s) => ({ ...s, f0: pitch }));
    let cdur = cons.reduce((a, s) => a + s.dur, 0) / rate;
    cons.forEach((s) => (s.dur /= rate));
    // y・w・ゃゅょ はイ・ウの口の形から母音へすべらせる
    let glideFrom: [number, number, number] | undefined;
    if (m.c === "y" || (m.c.endsWith("y") && m.c.length > 1)) glideFrom = [280, 2200, 3000];
    if (m.c === "w") glideFrom = [320, 750, 2400];
    // 無声化: 無声子音にはさまれた「い」「う」、文末の「す」
    const nextC = moras[i + 1]?.c ?? "P";
    const devoice =
      (m.v === "i" || m.v === "u") &&
      VOICELESS.has(m.c) &&
      (VOICELESS.has(nextC) || (nextC === "P" && (m.c === "s" || m.c === "ts")));
    const vdur = Math.max(0.05, MORA - cdur) * (lastInPhrase ? 1.35 : 1);
    segs.push(...cons);
    if (glideFrom) {
      segs.push({ dur: 0.04 / rate, av: 0.8, asp: 0, fric: 0, fc: 3000, fbw: 2000, F: glideFrom, B: [70, 110, 160], f0: pitch });
      cdur += 0.04 / rate;
    }
    segs.push({
      dur: devoice ? vdur * 0.6 : Math.max(0.05, vdur - (glideFrom ? 0.04 / rate : 0)),
      av: devoice ? 0 : lastInPhrase ? 0.85 : 1,
      asp: devoice ? 0.22 : 0,
      fric: 0,
      fc: 3000,
      fbw: 2000,
      F: vf,
      B: [70, 100, 150],
      f0: pitch,
    });
    lastF = vf;
  });
  return segs;
}

// ---- 設計図 → 波形 ----
export function synthesize(kana: string, v: VoicePreset, opt: { rate?: number; pitch?: number } = {}): Float32Array {
  const rate = opt.rate ?? 1;
  const moras = toMora(kana);
  const segs = buildSegs(moras, v, rate);
  // 先頭と末尾に少し無音
  segs.unshift(silent(0.04, FORMANTS.a));
  segs.push(silent(0.08, FORMANTS.a));

  const total = Math.ceil(segs.reduce((a, s) => a + s.dur, 0) * SR);
  const out = new Float32Array(total);
  const fsc = v.fs;
  const baseF0 = v.f0 * (opt.pitch ?? 1);

  // 5ms ごとの「目標」を作り、なめらかに追いかける
  const T = 1 / SR;
  let si = 0;
  let segEnd = segs[0].dur;
  let t = 0;
  // 現在の値（なめらかに変化させる）
  let av = 0, asp = 0, fric = 0, fc = 3000, fbw = 2000, f0m = 1;
  const F = [500, 1500, 2500];
  const B = [80, 100, 150];
  // フィルタの状態
  const ry1 = [0, 0, 0, 0], ry2 = [0, 0, 0, 0];
  let fx1 = 0, fx2 = 0, fy1 = 0, fy2 = 0;
  let phase = 0;
  let prevG = 0;
  let lp = 0;
  let srcLp = 0;
  let seed = 12345;
  const rnd = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x3fffffff - 1;
  };
  // 共振器（Klatt 型）
  const reson = (x: number, idx: number, f: number, bw: number) => {
    const c = -Math.exp(-2 * Math.PI * bw * T);
    const b = 2 * Math.exp(-Math.PI * bw * T) * Math.cos(2 * Math.PI * f * T);
    const a = 1 - b - c;
    const y = a * x + b * ry1[idx] + c * ry2[idx];
    ry2[idx] = ry1[idx];
    ry1[idx] = y;
    return y;
  };
  let glideT = 0;
  for (let n = 0; n < total; n++, t += T) {
    while (t > segEnd && si < segs.length - 1) {
      si++;
      segEnd += segs[si].dur;
      glideT = 0;
    }
    const s = segs[si];
    glideT += T;
    // 目標へ近づく速さ（子音はすばやく、母音はなめらかに）
    const k = 1 - Math.exp(-T / 0.012);
    const kf = 1 - Math.exp(-T / (s.av > 0.6 ? 0.025 : 0.01));
    av += (s.av - av) * k;
    asp += (s.asp - asp) * k;
    fric += (s.fric - fric) * k;
    fc += (s.fc - fc) * k;
    fbw += (s.fbw - fbw) * k;
    f0m += ((s.f0 ?? f0m) - f0m) * (1 - Math.exp(-T / 0.05));
    for (let j = 0; j < 3; j++) {
      F[j] += (s.F[j] * fsc - F[j]) * kf;
      B[j] += (s.B[j] - B[j]) * kf;
    }
    // 声の高さ: 抑揚 + わずかなゆらぎ
    const f0 = baseF0 * f0m * (1 + 0.012 * Math.sin(2 * Math.PI * 5.2 * t) + 0.004 * rnd());
    phase += f0 * T;
    if (phase >= 1) phase -= 1;
    // 声帯パルス（Rosenberg 型）を微分して口からの放射を近似
    const op = v.open;
    const g = phase < op * 0.65 ? 0.5 * (1 - Math.cos((Math.PI * phase) / (op * 0.65))) : phase < op ? Math.cos((Math.PI * (phase - op * 0.65)) / (2 * op * 0.35)) : 0;
    const dg = (g - prevG) * 20;
    prevG = g;
    const noise = rnd();
    const breath = noise * v.breath * (phase < op ? 1 : 0.3);
    // 声帯の音を少し丸めて、機械的なブザー音っぽさを和らげる
    srcLp += (dg - srcLp) * (v.f0 > 150 ? 0.55 : 0.45);
    let src = av * (srcLp + breath) + asp * noise * 0.6;
    if (s.nasal) src *= 0.7;
    // 声道（フォルマント）を順番に通す
    let y = reson(src, 0, F[0], B[0] * (s.nasal ? 1.6 : 1));
    y = reson(y, 1, F[1], B[1] * (s.nasal ? 2 : 1));
    y = reson(y, 2, F[2], B[2]);
    y = reson(y, 3, 3500 * fsc, 250);
    // 摩擦音は別の帯域フィルタで作って足す
    if (fric > 0.001) {
      const w0 = (2 * Math.PI * Math.min(fc * (0.9 + 0.1 * fsc), SR * 0.45)) / SR;
      const q = fc / fbw;
      const alpha = Math.sin(w0) / (2 * q);
      const a0 = 1 + alpha;
      const fyy = ((alpha) * noise - alpha * fx2 + 2 * Math.cos(w0) * fy1 - (1 - alpha) * fy2) / a0;
      fx2 = fx1;
      fx1 = noise;
      fy2 = fy1;
      fy1 = fyy;
      y += fyy * fric * 1.1;
    }
    // こもりすぎないよう軽く高音を整える
    lp += (y - lp) * 0.6;
    out[n] = lp;
  }
  // 音量をそろえる
  let peak = 1e-6;
  for (const x of out) peak = Math.max(peak, Math.abs(x));
  const gain = 0.85 / peak;
  for (let n = 0; n < total; n++) out[n] *= gain;
  return out;
}

// ---- 数字をかなに ----
const DIG = ["ぜろ", "いち", "に", "さん", "よん", "ご", "ろく", "なな", "はち", "きゅう"];
export function numberToKana(nstr: string): string {
  const n = parseInt(nstr, 10);
  if (!Number.isFinite(n) || n > 99999999 || nstr.length > 8) return [...nstr].map((d) => DIG[+d] ?? "").join("");
  if (n === 0) return "ぜろ";
  const under = (x: number): string => {
    let s = "";
    const th = Math.floor(x / 1000), hu = Math.floor((x % 1000) / 100), te = Math.floor((x % 100) / 10), on = x % 10;
    if (th) s += (th === 1 ? "" : th === 3 ? "さん" : th === 8 ? "はっ" : DIG[th]) + (th === 3 ? "ぜん" : "せん");
    if (hu) s += hu === 3 ? "さんびゃく" : hu === 6 ? "ろっぴゃく" : hu === 8 ? "はっぴゃく" : (hu === 1 ? "" : DIG[hu]) + "ひゃく";
    if (te) s += (te === 1 ? "" : DIG[te]) + "じゅう";
    if (on) s += DIG[on];
    return s;
  };
  const man = Math.floor(n / 10000), rest = n % 10000;
  return (man ? under(man) + "まん" : "") + under(rest);
}
