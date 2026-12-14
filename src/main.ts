import { parse, setParams, type Timeline } from "./parser";
import { render, type OverlayBox } from "./renderer";
import { SAMPLE } from "./sample";
import { highlight } from "./highlight";
import { addFiles, assetNames, getImage, initAssets, removeAsset, soundNames } from "./assets";
import { BUILTIN_SE, exportAudioTrack, hasSound, playSound, preload, registerBuffer, setOnDecoded, soundDur, unlockAudio, type Playing } from "./audio";
import { findVoice, synthesize, SR, VOICES } from "./tts";
import { dictState, loadDict, toReading } from "./reading";

// ---- 内蔵の合成音声 ----
const synthCache = new Map<string, number>(); // 名前 → 長さ
function synth(voiceId: string, text: string, pitch: number, rate: number) {
  const v = findVoice(voiceId);
  if (!v) return { error: `知らない声です: ${voiceId}（${VOICES.map((x) => x.id).join(" / ")}）` };
  const kana = toReading(text);
  const name = `合成:${v.id}:${pitch}:${rate}:${dictState() === "ready" ? "d" : "k"}:${kana}`;
  let dur = synthCache.get(name);
  if (dur === undefined) {
    const data = synthesize(kana || "、", v, { pitch, rate });
    registerBuffer(name, data, SR);
    dur = data.length / SR;
    synthCache.set(name, dur);
  }
  return { name, dur };
}

const esc = (v: string) => v.replace(/[&<>"']/g, (ch) => `&#${ch.charCodeAt(0)};`);

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const editor = $<HTMLTextAreaElement>("editor");
const canvas = $<HTMLCanvasElement>("preview");
const ctx = canvas.getContext("2d")!;
const tlCanvas = $<HTMLCanvasElement>("timeline");
const tctx = tlCanvas.getContext("2d")!;
const playBtn = $<HTMLButtonElement>("play");
const seek = $<HTMLInputElement>("seek");
const timeLabel = $("time");
const errorsEl = $("errors");
const ttsBox = $<HTMLInputElement>("tts");
const exportBtn = $<HTMLButtonElement>("export");

const STORE = "vedit-script";
let saved: string | null = null;
try {
  saved = localStorage.getItem(STORE);
} catch {
  /* 保存できない環境 */
}
editor.value = saved ?? SAMPLE;

let tl: Timeline = parse(editor.value, { hasSound, soundDur, synth });
let t = 0;
let playing = false;
let lastFrame = 0;
let boxes: OverlayBox[] = [];
let spokenIdx = -1;
let exporting = false;

function fmt(s: number) {
  return `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
}

let reparseHook: (() => void) | null = null;
function reparse() {
  loadDict(() => reparse()); // 内蔵の合成音声が標準なので、漢字の読み用の辞書をいつも読み込む
  tl = parse(editor.value, { hasSound, soundDur, synth });
  try {
    localStorage.setItem(STORE, editor.value);
  } catch {
    /* 保存できない環境 */
  }
  canvas.width = tl.width;
  canvas.height = tl.height;
  seek.max = String(tl.duration);
  errorsEl.innerHTML = tl.errors.length
    ? tl.errors.map((e) => `<div class="err" data-line="${e.line}">${e.line + 1}行目: ${esc(e.msg)}</div>`).join("")
    : `<div class="ok">エラーなし ・ 長さ ${fmt(tl.duration)} ・ セリフ ${tl.lines.length} 個${
        dictState() === "loading" ? " ・ 読みの辞書を読み込み中…" : dictState() === "failed" ? " ・ 辞書を読めないため、かなだけ読み上げます" : ""
      }</div>`;
  if (t > tl.duration) t = 0;
  buildQuick();
  reparseHook?.();
  draw();
}

// ---- 入力補助ボタン（スマホで記号を打たずに済むように） ----
const quick = $("quick");
let quickKey = "";
function insert(text: string, newLine: boolean) {
  // 選択範囲は置き換えず、行の命令は今の行の下に新しい行として足す
  let pos = editor.selectionEnd;
  if (newLine) {
    const nl = editor.value.indexOf("\n", pos);
    pos = nl === -1 ? editor.value.length : nl;
  }
  const before = editor.value.slice(0, pos);
  const pre = newLine && before.length && !before.endsWith("\n") ? "\n" : "";
  editor.setRangeText(pre + text, pos, pos, "end");
  editor.dispatchEvent(new Event("input"));
}
function buildQuick() {
  const items: [string, string, boolean][] = [
    ...[...tl.charas.keys()].map((n) => [`${n}:`, `${n}: `, true] as [string, string, boolean]),
    ["{shake}", "{shake}", false],
    ["{jump}", "{jump}", false],
    ["@title", '@title "" ', true],
    ["@text", '@text "" ', true],
    ["@wait", "@wait 1", true],
    ["@bg", "@bg #334466", true],
    ["@se", "@se ポン", true],
    ["@fx", "@fx flash", true],
    ["@bgm", "@bgm ", true],
  ];
  const key = items.map((i) => i[0]).join("|");
  if (key === quickKey) return;
  quickKey = key;
  quick.replaceChildren(
    ...items.map(([label, text, nl]) => {
      const b = document.createElement("button");
      b.type = "button";
      b.textContent = label;
      if (label.endsWith(":")) b.className = "q-name";
      // pointerdown で既定動作を止め、キーボードを閉じずに挿入する
      b.addEventListener("pointerdown", (e) => e.preventDefault());
      b.addEventListener("click", () => {
        insert(text, nl);
        if (text.endsWith('"" ')) {
          const p = editor.selectionStart - 2;
          editor.setSelectionRange(p, p);
        }
        editor.focus();
      });
      return b;
    }),
  );
}

// ---- タブ（スマホ表示） ----
const mainEl = $("main");
document.querySelectorAll<HTMLButtonElement>("#tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    mainEl.dataset.tab = b.dataset.tab;
    document.querySelectorAll("#tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
    drawTimeline();
  }),
);

function draw(forceTalk = false) {
  boxes = render(ctx, tl, t, performance.now() / 1000, forceTalk);
  seek.value = String(t);
  timeLabel.innerHTML = `${fmt(t)} <small>/ ${fmt(tl.duration)}</small>`;
  drawTimeline();
}

// ---- タイムライン表示 ----
const coarse = matchMedia("(pointer: coarse)").matches;
const LANE_H = coarse ? 36 : 28;
function lanes() {
  return [...tl.charas.keys(), "文字", "効果"];
}
const RULER = 22; // 上の目盛りの高さ
const LABEL = 76; // 左の列名の幅
function drawTimeline() {
  const names = lanes();
  const W = tlCanvas.clientWidth;
  if (!W) return;
  const H = RULER + names.length * LANE_H + 4;
  if (tlCanvas.width !== W * devicePixelRatio || tlCanvas.height !== H * devicePixelRatio) {
    tlCanvas.width = W * devicePixelRatio;
    tlCanvas.height = H * devicePixelRatio;
    tlCanvas.style.height = H + "px";
  }
  const c = tctx;
  c.setTransform(devicePixelRatio, 0, 0, devicePixelRatio, 0, 0);
  c.clearRect(0, 0, W, H);
  const sx = (s: number) => LABEL + (s / tl.duration) * (W - LABEL - 8);
  const font = coarse ? 13 : 12;
  c.font = `${font}px system-ui, sans-serif`;
  c.textBaseline = "middle";

  // 目盛り（秒）
  c.fillStyle = "#141828";
  c.fillRect(0, 0, W, RULER);
  const pxPerSec = (W - LABEL - 8) / tl.duration;
  const step = [1, 2, 5, 10, 30, 60].find((x) => x * pxPerSec >= 48) ?? 120;
  c.fillStyle = "#7d86a3";
  c.textAlign = "left";
  for (let s = 0; s <= tl.duration; s += step) {
    const x = sx(s);
    c.fillRect(x, RULER - 7, 1, 7);
    c.fillText(`${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`, x + 3, RULER / 2 - 1);
  }
  for (let s = 0; s <= tl.duration; s += step / 5) c.fillRect(sx(s), RULER - 3, 1, 3);

  // 列
  names.forEach((n, i) => {
    const y = RULER + i * LANE_H;
    c.fillStyle = i % 2 ? "#161a29" : "#1a1f30";
    c.fillRect(0, y, W, LANE_H);
    const color = tl.charas.get(n)?.color ?? (n === "文字" ? "#e6e9f2" : "#c9a0ff");
    c.fillStyle = color;
    c.beginPath();
    c.arc(12, y + LANE_H / 2, 4, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = "#c3c9dc";
    c.fillText(n, 22, y + LANE_H / 2, LABEL - 26);
  });
  c.fillStyle = "#262c42";
  c.fillRect(LABEL - 1, RULER, 1, H - RULER);

  const block = (lane: number, s: number, d: number, color: string, label: string, active: boolean) => {
    const y = RULER + lane * LANE_H + 3;
    const h = LANE_H - 6;
    const x0 = sx(s);
    const w = Math.max(3, sx(s + d) - x0 - 2);
    c.globalAlpha = active ? 1 : 0.82;
    c.fillStyle = color;
    c.beginPath();
    c.roundRect(x0, y, w, h, 4);
    c.fill();
    if (active) {
      c.strokeStyle = "#fff";
      c.lineWidth = 2;
      c.stroke();
    }
    c.globalAlpha = 1;
    if (w > 18) {
      c.save();
      c.beginPath();
      c.rect(x0, y, w - 3, h);
      c.clip();
      c.fillStyle = "#10131d";
      c.fillText(label, x0 + 5, y + h / 2);
      c.restore();
    }
  };
  const cur = cursorLine();
  for (const l of tl.lines)
    block(names.indexOf(l.chara), l.start, l.dur, tl.charas.get(l.chara)!.color, l.text, l.srcLine === cur);
  for (const o of tl.overlays) block(names.length - 2, o.start, o.dur, "#e6e9f2", o.text, o.srcLine === cur);
  const fxLane = names.length - 1;
  for (const f of tl.fxs) block(fxLane, f.start, Math.max(f.dur, 0.25), "#c9a0ff", f.type, f.srcLine === cur);
  for (const b of tl.bgms) block(fxLane, b.start, 0.6, "#9be59b", b.name ? `♫${b.name}` : "♫停止", b.srcLine === cur);
  for (const x of tl.ses) block(fxLane, x.start, 0.45, "#ffd166", `♪${x.name}`, x.srcLine === cur);

  // 再生位置
  const px = sx(t);
  c.fillStyle = "#ff4d6d";
  c.fillRect(px - 1, 0, 2, H);
  c.beginPath();
  c.moveTo(px - 6, 0);
  c.lineTo(px + 6, 0);
  c.lineTo(px, 8);
  c.fill();
}

function itemAtTimeline(ev: PointerEvent) {
  const r = tlCanvas.getBoundingClientRect();
  const s = ((ev.clientX - r.left - LABEL) / (r.width - LABEL - 8)) * tl.duration;
  const lane = Math.floor((ev.clientY - r.top - RULER) / LANE_H);
  const names = lanes();
  const near = <T extends { start: number }>(xs: T[], w: (x: T) => number) =>
    xs.find((x) => s >= x.start && s < x.start + w(x));
  const hit =
    lane < 0
      ? undefined
      : lane === names.length - 1
      ? near(tl.ses, () => 0.45) ?? near(tl.bgms, () => 0.6) ?? near(tl.fxs, (f) => Math.max(f.dur, 0.25))
      : lane === names.length - 2
      ? tl.overlays.find((o) => s >= o.start && s < o.start + o.dur)
      : tl.lines.find((l) => l.chara === names[lane] && s >= l.start && s < l.start + l.dur);
  return { s: Math.max(0, Math.min(tl.duration, s)), hit };
}
tlCanvas.addEventListener("pointerdown", (ev) => {
  const { s, hit } = itemAtTimeline(ev);
  t = s;
  if (hit) selectLine(hit.srcLine);
  draw();
});

// ---- コード ⇄ プレビュー ----
function lineOffsets(n: number) {
  const ls = editor.value.split("\n");
  let start = 0;
  for (let i = 0; i < n; i++) start += ls[i].length + 1;
  return { start, end: start + (ls[n]?.length ?? 0) };
}
function selectLine(n: number) {
  const { start, end } = lineOffsets(n);
  if (!coarse) editor.focus({ preventScroll: true });
  editor.setSelectionRange(start, end);
  const lh = parseFloat(getComputedStyle(editor).lineHeight) || 20;
  editor.scrollTop = Math.max(0, n * lh - editor.clientHeight / 3);
}
function cursorLine() {
  return editor.value.slice(0, editor.selectionStart).split("\n").length - 1;
}
// カーソルを置いた行の場面へプレビューを移動
function syncFromCursor() {
  if (playing) return;
  const n = cursorLine();
  const item = tl.lines.find((l) => l.srcLine === n) ?? tl.overlays.find((o) => o.srcLine === n);
  if (item) {
    t = item.start + 0.05;
    draw();
  }
}
editor.addEventListener("click", syncFromCursor);
editor.addEventListener("keyup", (e) => {
  if (e.key.startsWith("Arrow")) syncFromCursor();
});
let timer = 0;
editor.addEventListener("input", () => {
  renderHL();
  clearTimeout(timer);
  timer = window.setTimeout(reparse, 150);
});
errorsEl.addEventListener("click", (e) => {
  const line = (e.target as HTMLElement).dataset.line;
  if (line) selectLine(+line);
});

// プレビュー上の文字をドラッグ → 台本の x= y= を書き換える
let drag: { box: OverlayBox; ox: number; oy: number } | null = null;
function canvasPoint(ev: PointerEvent) {
  const r = canvas.getBoundingClientRect();
  return { x: ((ev.clientX - r.left) / r.width) * tl.width, y: ((ev.clientY - r.top) / r.height) * tl.height };
}
canvas.addEventListener("pointerdown", (ev) => {
  const p = canvasPoint(ev);
  const box = [...boxes].reverse().find((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h);
  if (!box) return;
  drag = { box, ox: p.x - box.item.x, oy: p.y - box.item.y };
  canvas.setPointerCapture(ev.pointerId);
  selectLine(box.item.srcLine);
});
canvas.addEventListener("pointermove", (ev) => {
  const p = canvasPoint(ev);
  if (!drag) {
    canvas.style.cursor = boxes.some((b) => p.x >= b.x && p.x <= b.x + b.w && p.y >= b.y && p.y <= b.y + b.h)
      ? "move"
      : "default";
    return;
  }
  const x = Math.round(p.x - drag.ox);
  const y = Math.round(p.y - drag.oy);
  const n = drag.box.item.srcLine;
  const ls = editor.value.split("\n");
  ls[n] = setParams(ls[n], { x: String(x), y: String(y) });
  const scroll = editor.scrollTop;
  editor.value = ls.join("\n");
  editor.scrollTop = scroll;
  reparse();
  const { start, end } = lineOffsets(n);
  editor.setSelectionRange(start, end);
});
canvas.addEventListener("pointerup", () => (drag = null));

// ---- 再生 ----
// 音声と映像のずれ対策:
//  1. 端末内の音声（localService）を優先して、ネット経由の音声の遅延を避ける
//  2. 「音声が鳴り始めるまで」「音声が終わるまで」映像の時計を止めて待つ（音声主導の同期）
let voice: SpeechSynthesisVoice | null = null;
function pickVoice() {
  if (!("speechSynthesis" in window)) return;
  const ja = speechSynthesis.getVoices().filter((v) => v.lang.replace("_", "-").startsWith("ja"));
  voice = ja.find((v) => v.localService) ?? ja[0] ?? null;
}
if ("speechSynthesis" in window) {
  pickVoice();
  speechSynthesis.addEventListener?.("voiceschanged", pickVoice);
}
let waitStart = false; // 音声の開始待ち
let talking = false; // 音声が鳴っている
let waitSince = 0;
function speak(i: number) {
  if (tl.lines[i].voice) {
    // 音声ファイルを割り当てたセリフは読み上げを使わない
    if ("speechSynthesis" in window && speechSynthesis.speaking) speechSynthesis.cancel();
    return;
  }
  if (!ttsBox.checked || exporting || !("speechSynthesis" in window)) return;
  const l = tl.lines[i];
  const c = tl.charas.get(l.chara)!;
  const u = new SpeechSynthesisUtterance(l.text);
  u.lang = "ja-JP";
  if (voice) u.voice = voice;
  u.pitch = c.pitch;
  u.rate = c.rate * 1.15;
  u.onstart = () => {
    if (spokenIdx === i) (waitStart = false), (talking = true);
  };
  u.onend = u.onerror = () => {
    if (spokenIdx === i) (waitStart = false), (talking = false);
  };
  if (speechSynthesis.speaking || speechSynthesis.pending) speechSynthesis.cancel();
  speechSynthesis.speak(u);
  waitStart = true;
  talking = false;
  waitSince = performance.now();
}
function tick(now: number) {
  if (!playing) return;
  const dt = Math.min(0.1, (now - lastFrame) / 1000);
  lastFrame = now;
  const cur = tl.lines[spokenIdx];
  // 音声が始まるまで止めて待つ（最大1.5秒）
  if (waitStart && now - waitSince > 1500) waitStart = false;
  const holdForStart = waitStart;
  // セリフの終わりに来ても音声が続いていれば待つ
  const holdForEnd = !!cur && talking && t + dt >= cur.start + cur.dur - 0.3;
  const prevT = t;
  if (!holdForStart && !holdForEnd) t += dt;
  fireAudio(prevT, t);
  const idx = tl.lines.findIndex((l) => t >= l.start && t < l.start + l.dur);
  if (idx !== -1 && idx !== spokenIdx) {
    spokenIdx = idx;
    speak(idx);
  }
  if (t >= tl.duration) {
    t = tl.duration;
    stop();
  }
  draw(holdForEnd);
  if (playing) requestAnimationFrame(tick);
}
// ---- 効果音・BGM ----
let running: Playing[] = [];
let bgm: Playing | null = null;
function startBgmAt(time: number) {
  bgm?.stop();
  bgm = null;
  const cur = [...tl.bgms].reverse().find((b) => b.start <= time);
  if (cur?.name) bgm = playSound(cur.name, cur.vol, time - cur.start, true);
}
function fireAudio(from: number, to: number) {
  for (const l of tl.lines) if (l.voice && l.start >= from && l.start < to) running.push(playSound(l.voice, 1));
  for (const x of tl.ses) if (x.start >= from && x.start < to) running.push(playSound(x.name, x.vol));
  if (tl.bgms.some((b) => b.start > from && b.start <= to)) startBgmAt(to);
  if (running.length > 40) running = running.slice(-20);
}
function stopAudio() {
  running.forEach((r) => r.stop());
  running = [];
  bgm?.stop();
  bgm = null;
}

function play() {
  if (t >= tl.duration - 0.01) t = 0;
  unlockAudio();
  preload([...tl.ses.map((x) => x.name), ...tl.lines.flatMap((l) => (l.voice ? [l.voice] : [])), ...tl.bgms.flatMap((b) => (b.name ? [b.name] : []))]);
  startBgmAt(t);
  // 再生位置がセリフの途中なら、その音声も途中から鳴らす
  for (const l of tl.lines)
    if (l.voice && t > l.start + 0.001 && t < l.start + l.dur) running.push(playSound(l.voice, 1, t - l.start));
  for (const l of tl.lines) if (l.voice && Math.abs(l.start - t) <= 0.001) running.push(playSound(l.voice, 1));
  // 再生位置ちょうどの効果音も鳴らす
  for (const x of tl.ses) if (Math.abs(x.start - t) < 0.001) running.push(playSound(x.name, x.vol));
  // iPhone/iPad はタップ直後に一度話させないと読み上げが鳴らない
  if (ttsBox.checked && !exporting && "speechSynthesis" in window) {
    const u = new SpeechSynthesisUtterance(" ");
    u.volume = 0;
    speechSynthesis.speak(u);
  }
  playing = true;
  spokenIdx = -1;
  playBtn.textContent = "⏸";
  playBtn.setAttribute("aria-label", "一時停止");
  lastFrame = performance.now();
  requestAnimationFrame(tick);
}
function stop() {
  playing = false;
  waitStart = talking = false;
  playBtn.textContent = "▶";
  playBtn.setAttribute("aria-label", "再生");
  if ("speechSynthesis" in window) speechSynthesis.cancel();
  stopAudio();
  onStop?.();
}
let onStop: (() => void) | null = null;
playBtn.addEventListener("click", () => (playing ? stop() : play()));
seek.addEventListener("input", () => {
  t = +seek.value;
  spokenIdx = -1;
  draw();
});
document.addEventListener("keydown", (e) => {
  if (e.target === editor) return;
  if (e.code === "Space") {
    e.preventDefault();
    playing ? stop() : play();
  }
});

// ---- 書き出し（WebM） ----
// claude.ai 上では downloads 機能で保存、それ以外は通常のダウンロード
type Downloads = { save(r: { filename: string; data: Blob }): Promise<unknown> };
let downloads: Downloads | null = null;
const cl = (window as unknown as { claude?: { use(n: string): Promise<unknown> } }).claude;
cl?.use("downloads").then((d) => (downloads = d as Downloads | null)).catch(() => {});
function saveFile(blob: Blob, filename: string) {
  if (downloads) {
    downloads.save({ filename, data: blob }).catch(() => {});
    return;
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  a.click();
}
exportBtn.addEventListener("click", () => {
  if (exporting) return;
  const stream = canvas.captureStream(30);
  // 効果音・BGM を動画に入れる
  unlockAudio();
  const track = exportAudioTrack();
  if (track) stream.addTrack(track);
  const mime = ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"].find((m) =>
    MediaRecorder.isTypeSupported(m),
  );
  const rec = new MediaRecorder(stream, { mimeType: mime, videoBitsPerSecond: 6_000_000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => e.data.size && chunks.push(e.data);
  rec.onstop = () => {
    const ext = mime?.startsWith("video/mp4") ? "mp4" : "webm";
    const blob = new Blob(chunks, { type: `video/${ext}` });
    saveFile(blob, `output.${ext}`);
    exporting = false;
    exportBtn.innerHTML = '⬇<span class="lbl"> 書き出し</span>';
  };
  exporting = true;
  exportBtn.textContent = "書き出し中…";
  t = 0;
  onStop = () => {
    onStop = null;
    rec.stop();
  };
  rec.start();
  play();
});

window.addEventListener("resize", drawTimeline);
reparse();

// ---- 素材（立ち絵） ----
const assetInput = $<HTMLInputElement>("assetInput");
const assetList = $("assetList");
const seList = $("seList");
function soundCard(name: string, builtin: boolean) {
  const card = document.createElement("div");
  card.className = "asset sound";
  card.title = name;
  const play = document.createElement("button");
  play.type = "button";
  play.className = "hear";
  play.textContent = "▶";
  play.setAttribute("aria-label", `${name} を試聴`);
  play.addEventListener("click", (e) => {
    e.stopPropagation();
    unlockAudio();
    playSound(name);
  });
  const label = document.createElement("span");
  label.textContent = (builtin ? "" : "♪ ") + name;
  card.append(play, label);
  if (!builtin) {
    const del = document.createElement("button");
    del.type = "button";
    del.className = "del";
    del.textContent = "×";
    del.setAttribute("aria-label", `${name} を削除`);
    del.addEventListener("click", (e) => {
      e.stopPropagation();
      removeAsset(name);
    });
    card.append(del);
  }
  card.addEventListener("click", () => {
    insert(name, false);
    if (!coarse) editor.focus();
  });
  return card;
}
function renderAssets() {
  seList.replaceChildren(...BUILTIN_SE.map((n) => soundCard(n, true)));
  assetList.replaceChildren(
    ...soundNames().map((n) => soundCard(n, false)),
    ...assetNames().map((name) => {
      const card = document.createElement("div");
      card.className = "asset";
      card.title = name;
      const img = document.createElement("img");
      img.src = getImage(name)!.src;
      img.alt = name;
      const label = document.createElement("span");
      label.textContent = name;
      const del = document.createElement("button");
      del.type = "button";
      del.textContent = "×";
      del.setAttribute("aria-label", `${name} を削除`);
      del.addEventListener("click", (e) => {
        e.stopPropagation();
        removeAsset(name);
      });
      card.addEventListener("click", () => {
        insert(name, false);
        if (!coarse) editor.focus();
      });
      card.append(img, label, del);
      return card;
    }),
  );
  reparse();
}
assetInput.addEventListener("change", () => {
  if (assetInput.files) addFiles(assetInput.files).then(() => (assetInput.value = ""));
});
document.addEventListener("dragover", (e) => {
  if (e.dataTransfer?.types.includes("Files")) {
    e.preventDefault();
    document.body.classList.add("dropping");
  }
});
document.addEventListener("dragleave", () => document.body.classList.remove("dropping"));
document.addEventListener("drop", (e) => {
  document.body.classList.remove("dropping");
  if (!e.dataTransfer?.files.length) return;
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});
initAssets(renderAssets);

// ---- サンプル台本との切り替え ----
const sampleBtn = $<HTMLButtonElement>("sampleBtn");
const BACKUP = "vedit-script-backup";
const showingSample = () => sampleBtn.dataset.mode === "sample";
sampleBtn.addEventListener("click", () => {
  if (showingSample()) {
    editor.value = localStorage.getItem(BACKUP) ?? editor.value;
    sampleBtn.dataset.mode = "";
    sampleBtn.textContent = "サンプル台本を表示";
  } else {
    try {
      localStorage.setItem(BACKUP, editor.value);
    } catch {
      /* 保存できない環境 */
    }
    editor.value = SAMPLE;
    sampleBtn.dataset.mode = "sample";
    sampleBtn.textContent = "元の台本に戻す";
  }
  t = 0;
  reparse();
});

// ---- PC版・スマホ版の切り替え（自動 → PC → スマホ の順） ----
const layoutBtn = $<HTMLButtonElement>("layoutBtn");
const LAYOUTS = ["auto", "pc", "mobile"] as const;
const LAYOUT_LABEL = { auto: "表示: 自動", pc: "表示: PC", mobile: "表示: スマホ" };
type Layout = (typeof LAYOUTS)[number];
function applyLayout(l: Layout) {
  if (l === "auto") delete document.documentElement.dataset.layout;
  else document.documentElement.dataset.layout = l;
  layoutBtn.textContent = LAYOUT_LABEL[l];
  const vp = document.getElementById("vp") as HTMLMetaElement | null;
  if (vp) vp.content = l === "pc" && screen.width < 900 ? "width=1280" : "width=device-width, initial-scale=1";
  try {
    localStorage.setItem("vedit-layout", l);
  } catch {
    /* 保存できない環境 */
  }
  requestAnimationFrame(drawTimeline);
}
applyLayout((document.documentElement.dataset.layout as Layout) ?? "auto");
layoutBtn.addEventListener("click", () => {
  const cur = (document.documentElement.dataset.layout as Layout) ?? "auto";
  applyLayout(LAYOUTS[(LAYOUTS.indexOf(cur) + 1) % LAYOUTS.length]);
});

// 音声を読み込み終えたら、セリフの長さを音声に合わせて組み直す
let decodeTimer = 0;
setOnDecoded(() => {
  clearTimeout(decodeTimer);
  decodeTimer = window.setTimeout(reparse, 100);
});

// ---- 音声ファイルをセリフへ順番に自動で割り当てる ----
const autoVoiceBtn = $<HTMLButtonElement>("autoVoice");
const autoVoiceMsg = $("autoVoiceMsg");
autoVoiceBtn.addEventListener("click", () => {
  const src = editor.value;
  // 台本でまだ使っていない音声を、ファイル名の順（001, 002 … を数として比べる）に並べる
  const unused = soundNames()
    .filter((n) => !src.includes(n))
    .sort((a, b) => a.localeCompare(b, "ja", { numeric: true }));
  const targets = tl.lines.filter((l) => !l.voice);
  const ls = src.split("\n");
  let n = 0;
  for (const l of targets) {
    if (n >= unused.length) break;
    ls[l.srcLine] = `${ls[l.srcLine].trimEnd()}{voice:${unused[n++]}}`;
  }
  autoVoiceMsg.textContent = n
    ? `${n} 個のセリフに割り当てました${unused.length > n ? `（音声が ${unused.length - n} 個余っています）` : ""}`
    : unused.length
      ? "音声のないセリフがありません"
      : "まだ使っていない音声ファイルがありません";
  if (!n) return;
  editor.value = ls.join("\n");
  reparse();
});

// ---- 台本の色分け表示 ----
const hl = $("hl");
let lastCur = -1;
function renderHL() {
  const colors = new Map([...tl.charas].map(([n, c]) => [n, c.color]));
  hl.innerHTML = highlight(editor.value, colors, new Set(tl.errors.map((e) => e.line)), cursorLine());
  hl.scrollTop = editor.scrollTop;
}
editor.addEventListener("scroll", () => (hl.scrollTop = editor.scrollTop));
document.addEventListener("selectionchange", () => {
  if (document.activeElement !== editor) return;
  const c = cursorLine();
  if (c === lastCur) return;
  lastCur = c;
  renderHL();
  drawTimeline();
});
// 解析し直したときも色分け（エラーの行など）を更新する
reparseHook = renderHL;
renderHL();

// ---- PC表示の「素材 / 書き方」切り替え ----
document.querySelectorAll<HTMLButtonElement>(".side-tabs button").forEach((b) =>
  b.addEventListener("click", () => {
    mainEl.dataset.side = b.dataset.side;
    document.querySelectorAll(".side-tabs button").forEach((x) => x.setAttribute("aria-selected", String(x === b)));
  }),
);

// ---- 書き方の例を押すと台本に入れる ----
document.querySelectorAll<HTMLElement>("[data-insert]").forEach((el) =>
  el.addEventListener("click", () => {
    insert(el.dataset.insert!, true);
    if (mainEl.dataset.tab === "guide") document.querySelector<HTMLButtonElement>('#tabs button[data-tab="ed"]')?.click();
    if (!coarse) editor.focus();
  }),
);

// ---- タイムラインをなぞって再生位置を動かす ----
let scrubbing = false;
tlCanvas.addEventListener("pointerdown", (e) => {
  scrubbing = true;
  tlCanvas.setPointerCapture(e.pointerId);
});
tlCanvas.addEventListener("pointermove", (e) => {
  if (!scrubbing) return;
  t = itemAtTimeline(e).s;
  draw();
});
tlCanvas.addEventListener("pointerup", () => (scrubbing = false));

