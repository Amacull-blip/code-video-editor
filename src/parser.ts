// 台本テキスト → タイムライン
// 記法:
//   @size 1280x720           画面サイズ
//   @chara 名前 color=#f66 pos=left pitch=1.2 rate=1.1   キャラクター定義
//   @chara 名前 img=立ち絵.png mouth=口開け.png blink=目閉じ.png scale=1 flip=true   立ち絵
//   @def 名前 = key=value ...   演出の部品（パラメータのまとまり）を定義
//   名前: セリフ               セリフ（音声・字幕・口パクが自動で付く）
//   名前: {shake}セリフ        セリフ中に話者を揺らす（{jump} も可）
//   @title "文字" 部品名 dur=2 x=640 y=200   文字を重ねる（カーソルは進まない）
//   @text  "文字" ...           @title と同じで小さめ
//   @bg #223355               背景色を変更
//   @se ドーン vol=0.8         効果音（内蔵: ポン ピコ キラーン ドーン シュッ ブブー ジャン、または素材の音声）
//   @bgm 曲.mp3 vol=0.3 / @bgm stop   BGM の開始・停止
//   @fx flash|quake|zoom|blackout|whiteout dur=0.5 power=1   画面演出
//   名前: {ドーン}セリフ{se:ポン}   セリフ中の位置で効果音・演出（@def の部品名も使える）
//   @chara 名前 声=男性|女性|中性|ブラウザ   内蔵の合成音声で話す（省略時は 女性→男性→中性 の順）（漢字は辞書で読む。｜漢字《よみ》で読みを指定）
//   名前: セリフ{voice:声.wav}   セリフに音声ファイルを割り当てる（長さと口パクが音声に合う）
//   @def 驚き = se=ドーン fx=quake motion=shake   効果音・画面演出・キャラの動きを部品化
//   @驚き                      部品をその場で実行
//   @wait 1.5                 間を空ける（秒）
//   # から始まる行はコメント

export type Pos = "left" | "right" | "center";

export interface Chara {
  name: string;
  color: string;
  pos: Pos;
  pitch: number;
  rate: number;
  img?: string; // 立ち絵（口を閉じた状態）
  mouth?: string; // 口を開けた差分
  blink?: string; // 目を閉じた差分
  scale: number;
  flip: boolean;
  tts?: string; // 内蔵の合成音声（男性・女性・中性）
  srcLine: number;
}

export interface LineItem {
  kind: "line";
  chara: string;
  text: string;
  start: number;
  dur: number;
  effects: string[];
  voice?: string; // 割り当てた音声ファイル
  srcLine: number;
}

export interface OverlayItem {
  kind: "overlay";
  text: string;
  start: number;
  dur: number;
  x: number;
  y: number;
  size: number;
  color: string;
  anim: string;
  srcLine: number;
}

export interface BgItem {
  kind: "bg";
  color: string;
  start: number;
  srcLine: number;
}

export interface SeItem {
  kind: "se";
  name: string;
  start: number;
  vol: number;
  srcLine: number;
}

export interface BgmItem {
  kind: "bgm";
  name: string | null; // null は停止
  start: number;
  vol: number;
  srcLine: number;
}

// 画面全体の演出
export const FX_TYPES = ["flash", "quake", "zoom", "blackout", "whiteout"] as const;
export interface FxItem {
  kind: "fx";
  type: string;
  start: number;
  dur: number;
  power: number;
  srcLine: number;
}

export interface Timeline {
  width: number;
  height: number;
  duration: number;
  charas: Map<string, Chara>;
  lines: LineItem[];
  overlays: OverlayItem[];
  bgs: BgItem[];
  ses: SeItem[];
  bgms: BgmItem[];
  fxs: FxItem[];
  errors: { line: number; msg: string }[];
}

// 文字数から読み上げ時間を見積もる
export function estimateDur(text: string, rate: number): number {
  const chars = [...text.replace(/\s/g, "")].length;
  return Math.max(1.2, (chars * 0.13) / rate) + 0.35;
}

function tokenize(s: string): string[] {
  const out: string[] = [];
  const re = /"([^"]*)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(s))) out.push(m[1] !== undefined ? `"${m[1]}` : m[2]);
  return out;
}

function parseParams(tokens: string[], defs: Map<string, Record<string, string>>) {
  const params: Record<string, string> = {};
  const args: string[] = [];
  for (const t of tokens) {
    const eq = t.indexOf("=");
    if (!t.startsWith('"') && eq > 0) params[t.slice(0, eq)] = t.slice(eq + 1);
    else if (!t.startsWith('"') && defs.has(t)) Object.assign(params, defs.get(t));
    else args.push(t.startsWith('"') ? t.slice(1) : t);
  }
  return { params, args };
}

const num = (v: string | undefined, d: number) => {
  const n = v === undefined ? NaN : parseFloat(v);
  return Number.isFinite(n) ? n : d;
};

const FX_DUR: Record<string, number> = { flash: 0.4, quake: 0.5, zoom: 0.6, blackout: 1.0, whiteout: 1.0 };
const MOTIONS = ["shake", "jump"];

export interface ParseOptions {
  hasSound?: (name: string) => boolean;
  // 音声ファイルの長さ（秒）。読み込み前なら undefined
  soundDur?: (name: string) => number | undefined;
  // 内蔵の合成音声で声を作る。作った音声の名前と長さを返す
  synth?: (voice: string, text: string, pitch: number, rate: number) => { name: string; dur: number } | { error: string };
}

export function parse(src: string, opts: ParseOptions = {}): Timeline {
  const tl: Timeline = {
    width: 1280,
    height: 720,
    duration: 0,
    charas: new Map(),
    lines: [],
    overlays: [],
    bgs: [{ kind: "bg", color: "#1e2a44", start: 0, srcLine: -1 }],
    ses: [],
    bgms: [],
    fxs: [],
    errors: [],
  };
  const checkSound = (name: string, i: number) => {
    if (opts.hasSound && !opts.hasSound(name))
      tl.errors.push({ line: i, msg: `効果音「${name}」が素材にありません` });
  };
  const addSe = (name: string, start: number, vol: number, i: number) => {
    checkSound(name, i);
    tl.ses.push({ kind: "se", name, start, vol, srcLine: i });
  };
  const addFx = (type: string, start: number, params: Record<string, string>, i: number) => {
    if (!(FX_TYPES as readonly string[]).includes(type))
      return tl.errors.push({ line: i, msg: `知らない画面演出です: ${type}（${FX_TYPES.join(" / ")}）` });
    tl.fxs.push({
      kind: "fx",
      type,
      start,
      dur: num(params.fxdur ?? params.dur, FX_DUR[type]),
      power: num(params.power, 1),
      srcLine: i,
    });
  };
  // 部品（@def）や命令に付いた se= fx= をまとめて登録する
  const applyBundle = (params: Record<string, string>, start: number, i: number) => {
    if (params.se) addSe(params.se, start, num(params.sevol ?? params.vol, 1), i);
    if (params.fx) addFx(params.fx, start, { fxdur: params.fxdur, power: params.power } as Record<string, string>, i);
  };
  const defs = new Map<string, Record<string, string>>();
  // 声を指定しないキャラクターには、内蔵の合成音声を 女性 → 男性 → 中性 の順に割り当てる
  // （声=ブラウザ でブラウザ標準の読み上げを使う）
  const DEFAULT_VOICES = ["女性", "男性", "中性"];
  let voiceIdx = 0;
  const pickVoice = (v: string | undefined) => {
    if (v === "ブラウザ" || v === "browser" || v === "なし") return undefined;
    return v ?? DEFAULT_VOICES[voiceIdx++ % DEFAULT_VOICES.length];
  };
  let t = 0;
  let autoPos: Pos[] = ["left", "right", "center"];

  src.split("\n").forEach((raw, i) => {
    const line = raw.trim();
    if (!line || line.startsWith("#")) return;
    const err = (msg: string) => tl.errors.push({ line: i, msg });

    if (line.startsWith("@")) {
      const [cmd, ...rest] = tokenize(line.slice(1));
      switch (cmd) {
        case "size": {
          const m = /^(\d+)x(\d+)$/.exec(rest[0] ?? "");
          if (!m) return err("@size は 1280x720 のように書きます");
          tl.width = +m[1];
          tl.height = +m[2];
          return;
        }
        case "chara": {
          const { params, args } = parseParams(rest, defs);
          const name = args[0];
          if (!name) return err("@chara の後にキャラクター名が必要です");
          const pos = (params.pos as Pos) ?? autoPos.shift() ?? "center";
          tl.charas.set(name, {
            name,
            color: params.color ?? "#88aaff",
            pos,
            pitch: num(params.pitch, 1),
            rate: num(params.rate, 1),
            img: params.img,
            mouth: params.mouth,
            blink: params.blink,
            scale: num(params.scale, 1),
            flip: params.flip === "true",
            tts: pickVoice(params.voice ?? params["声"]),
            srcLine: i,
          });
          return;
        }
        case "def": {
          const eqIdx = rest.indexOf("=");
          if (eqIdx !== 1) return err("@def 名前 = key=value ... の形で書きます");
          const { params } = parseParams(rest.slice(2), defs);
          defs.set(rest[0], params);
          return;
        }
        case "title":
        case "text": {
          const { params, args } = parseParams(rest, defs);
          if (!args[0]) return err(`@${cmd} の後に "文字" が必要です`);
          const big = cmd === "title";
          tl.overlays.push({
            kind: "overlay",
            text: args[0],
            start: t + num(params.at, 0),
            dur: num(params.dur, 2.5),
            x: num(params.x, tl.width / 2),
            y: num(params.y, big ? tl.height * 0.3 : tl.height * 0.15),
            size: num(params.size, big ? 72 : 40),
            color: params.color ?? "#ffffff",
            anim: params.anim ?? "fade",
            srcLine: i,
          });
          applyBundle(params, t + num(params.at, 0), i);
          if (params.wait === "true") t += num(params.dur, 2.5);
          return;
        }
        case "bg":
          if (!rest[0]) return err("@bg の後に色が必要です");
          tl.bgs.push({ kind: "bg", color: rest[0], start: t, srcLine: i });
          return;
        case "wait":
          t += num(rest[0], 1);
          return;
        case "se": {
          const { params, args } = parseParams(rest, defs);
          if (!args[0]) return err("@se の後に効果音の名前が必要です");
          addSe(args[0], t + num(params.at, 0), num(params.vol, 1), i);
          return;
        }
        case "fx": {
          const { params, args } = parseParams(rest, defs);
          const type = args[0] ?? params.fx;
          if (!type) return err(`@fx の後に演出の名前が必要です（${FX_TYPES.join(" / ")}）`);
          addFx(type, t + num(params.at, 0), params, i);
          if (params.se) addSe(params.se, t + num(params.at, 0), num(params.sevol, 1), i);
          // 暗転は一番暗いところまで待つ（次の @bg がちょうど暗い間に切り替わる）
          const fd = num(params.dur, FX_DUR[type] ?? 0.5);
          if (params.wait === "true") t += type === "blackout" || type === "whiteout" ? fd / 2 : fd;
          return;
        }
        case "bgm": {
          const { params, args } = parseParams(rest, defs);
          if (!args[0]) return err("@bgm の後に音声の名前か stop が必要です");
          const stop = args[0] === "stop";
          if (!stop) checkSound(args[0], i);
          tl.bgms.push({ kind: "bgm", name: stop ? null : args[0], start: t, vol: num(params.vol, 0.3), srcLine: i });
          return;
        }
        default:
          // @部品名 で部品の効果音・演出をその場で鳴らす
          if (defs.has(cmd)) {
            const { params } = parseParams(rest, defs);
            applyBundle({ ...defs.get(cmd), ...params }, t + num(params.at, 0), i);
            return;
          }
          return err(`知らない命令です: @${cmd}`);
      }
    }

    const m = /^([^:：]+)[:：]\s*(.*)$/.exec(line);
    if (!m) return err("セリフは「名前: 内容」の形で書きます");
    const name = m[1].trim();
    let text = m[2];
    if (!tl.charas.has(name)) {
      // 未定義のキャラクターは自動で追加
      const palette = ["#ff7a8a", "#ffd166", "#7ad3ff", "#a0e57a"];
      tl.charas.set(name, {
        name,
        color: palette[tl.charas.size % palette.length],
        pos: autoPos.shift() ?? "center",
        pitch: 1,
        rate: 1,
        scale: 1,
        flip: false,
        tts: pickVoice(undefined),
        srcLine: -1,
      });
    }
    // {…} はセリフ中のその位置のタイミングで効果を入れる
    const effects: string[] = [];
    const marks: { token: string; at: number }[] = [];
    let plain = "";
    for (const part of text.split(/(\{[^}]+\})/)) {
      const mm = /^\{([^}]+)\}$/.exec(part);
      if (mm) marks.push({ token: mm[1].trim(), at: [...plain.replace(/\s/g, "")].length });
      else plain += part;
    }
    const spoken = plain;
    // 読み指定（｜漢字《かんじ》）は字幕には出さない
    text = plain.replace(/｜/g, "").replace(/《[^》]*》/g, "");
    const c = tl.charas.get(name)!;
    // {voice:ファイル名} があれば、その音声の長さをセリフの長さにする
    const vm = marks.find((m) => m.token.startsWith("voice:"));
    let voice = vm?.token.slice(6).trim();
    if (voice) checkSound(voice, i);
    let vd = voice ? opts.soundDur?.(voice) : undefined;
    // 音声ファイルがなく、キャラクターに合成音声が設定されていれば声を作る
    if (!voice && c.tts && opts.synth) {
      const r = opts.synth(c.tts, spoken, c.pitch, c.rate);
      if ("error" in r) err(r.error);
      else {
        voice = r.name;
        vd = r.dur;
      }
    }
    const dur = vd !== undefined ? vd + 0.3 : estimateDur(text, c.rate);
    const total = Math.max(1, [...text.replace(/\s/g, "")].length);
    for (const { token, at } of marks) {
      const when = t + (at / total) * (dur - 0.35);
      if (token.startsWith("voice:")) continue;
      if (MOTIONS.includes(token)) effects.push(token);
      else if (token.startsWith("se:")) addSe(token.slice(3), when, 1, i);
      else if ((FX_TYPES as readonly string[]).includes(token)) addFx(token, when, {}, i);
      else if (defs.has(token)) {
        const d = defs.get(token)!;
        if (d.motion) effects.push(d.motion);
        applyBundle(d, when, i);
      } else if (opts.hasSound?.(token)) addSe(token, when, 1, i);
      else err(`知らない演出です: {${token}}（shake / jump / se:名前 / ${FX_TYPES.join(" / ")} / @def の部品名）`);
    }
    tl.lines.push({ kind: "line", chara: name, text, start: t, dur, effects, voice, srcLine: i });
    t += dur;
  });

  const ovEnd = Math.max(
    0,
    ...tl.overlays.map((o) => o.start + o.dur),
    ...tl.fxs.map((f) => f.start + f.dur),
    ...tl.ses.map((x) => x.start + 0.5),
  );
  tl.duration = Math.max(t, ovEnd, 1) + 0.5;
  tl.bgs.sort((a, b) => a.start - b.start);
  return tl;
}

// プレビューで動かした位置を台本の行に書き戻す（双方向同期）
export function setParams(lineText: string, updates: Record<string, string>): string {
  let out = lineText.trimEnd();
  for (const [k, v] of Object.entries(updates)) {
    const re = new RegExp(`(\\s)${k}=\\S+`);
    out = re.test(out) ? out.replace(re, `$1${k}=${v}`) : `${out} ${k}=${v}`;
  }
  return out;
}
