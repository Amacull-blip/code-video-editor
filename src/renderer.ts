import type { Timeline, OverlayItem, Chara } from "./parser";
import { getImage } from "./assets";
import { voiceLevel } from "./audio";

const ease = (x: number) => 1 - Math.pow(1 - Math.min(1, Math.max(0, x)), 3);

export interface OverlayBox {
  item: OverlayItem;
  x: number;
  y: number;
  w: number;
  h: number;
}

function charaX(tl: Timeline, c: Chara) {
  return c.pos === "left" ? tl.width * 0.14 : c.pos === "right" ? tl.width * 0.86 : tl.width * 0.5;
}

function drawChara(ctx: CanvasRenderingContext2D, tl: Timeline, c: Chara, t: number, wall: number, forceTalk: boolean) {
  const line = tl.lines.find((l) => l.chara === c.name && t >= l.start && t < l.start + l.dur);
  let speaking = !!line && (t < line.start + line.dur - 0.35 || forceTalk);
  const mt = forceTalk ? wall : t;
  // 音声ファイルがあるセリフは、実際の音の大きさで口を開け閉めする
  const lv = line?.voice ? voiceLevel(line.voice, t - line.start) : undefined;
  if (lv !== undefined) speaking = lv > 0.12;
  const r = tl.height * 0.14;
  let x = charaX(tl, c);
  let y = tl.height * 0.62;
  if (line?.effects.includes("shake")) x += Math.sin(t * 60) * 6;
  if (line?.effects.includes("jump")) y -= Math.abs(Math.sin((t - line.start) * 8)) * 30;
  if (speaking) y -= Math.abs(Math.sin(mt * 9)) * 4;

  const base = getImage(c.img);
  if (base) {
    // 立ち絵: 画面下に足元をそろえて描く。口パク・まばたきは差分画像に差し替え
    const blinkNow = (t + c.name.length) % 3.2 < 0.12;
    const open = lv !== undefined ? lv > 0.12 : speaking && Math.floor(mt * 8) % 2 === 0;
    const img = (open && getImage(c.mouth)) || (blinkNow && getImage(c.blink)) || base;
    const h = tl.height * 0.62 * c.scale;
    const w = (img.naturalWidth / img.naturalHeight) * h;
    // 揺れ・ジャンプ・話し中の弾みは図形キャラと同じ量だけずらす
    const bx = x;
    const by = tl.height + (y - tl.height * 0.62);
    ctx.save();
    ctx.globalAlpha = line ? 1 : 0.85;
    ctx.translate(bx, by);
    if (c.flip) ctx.scale(-1, 1);
    ctx.drawImage(img, -w / 2, -h, w, h);
    ctx.restore();
    return;
  }

  ctx.save();
  ctx.globalAlpha = line ? 1 : 0.75;
  // 体
  ctx.fillStyle = c.color;
  ctx.beginPath();
  ctx.ellipse(x, y + r * 1.5, r * 0.9, r * 0.7, 0, Math.PI, 0);
  ctx.fill();
  // 顔
  ctx.fillStyle = "#fff4e6";
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
  // 髪
  ctx.fillStyle = c.color;
  ctx.beginPath();
  ctx.arc(x, y - r * 0.1, r * 1.05, Math.PI * 1.05, Math.PI * 1.95);
  ctx.fill();
  // 目（ときどき瞬き）
  const blink = (t + c.name.length) % 3.2 < 0.12;
  ctx.fillStyle = "#222";
  for (const dx of [-0.38, 0.38]) {
    ctx.beginPath();
    if (blink) ctx.fillRect(x + dx * r - r * 0.12, y + r * 0.05, r * 0.24, r * 0.04);
    else ctx.ellipse(x + dx * r, y + r * 0.05, r * 0.09, r * 0.14, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  // 口パク
  const open = lv !== undefined ? lv > 0.12 : speaking && Math.floor(mt * 10) % 2 === 0;
  ctx.fillStyle = "#a33";
  ctx.beginPath();
  if (open) ctx.ellipse(x, y + r * 0.45, r * 0.16, r * 0.13, 0, 0, Math.PI * 2);
  else ctx.ellipse(x, y + r * 0.45, r * 0.14, r * 0.03, 0, 0, Math.PI * 2);
  ctx.fill();
  // 名前
  ctx.globalAlpha = 1;
  ctx.font = `bold ${Math.round(tl.height * 0.03)}px sans-serif`;
  ctx.textAlign = "center";
  ctx.fillStyle = "#fff";
  ctx.fillText(c.name, x, y - r * 1.25);
  ctx.restore();
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxW: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const ch of text) {
    if (ctx.measureText(cur + ch).width > maxW && cur) {
      out.push(cur);
      cur = ch;
    } else cur += ch;
  }
  if (cur) out.push(cur);
  return out;
}

export function render(ctx: CanvasRenderingContext2D, tl: Timeline, t: number, wall = t, forceTalk = false): OverlayBox[] {
  const { width: W, height: H } = tl;
  // 背景
  const bg = [...tl.bgs].reverse().find((b) => b.start <= t) ?? tl.bgs[0];
  ctx.fillStyle = bg.color;
  ctx.fillRect(0, 0, W, H);

  // 画面演出（揺れ・ズーム）は画面全体の座標をずらして表現する
  const active = tl.fxs.filter((f) => t >= f.start && t < f.start + f.dur);
  ctx.save();
  for (const f of active) {
    const p = (t - f.start) / f.dur;
    if (f.type === "quake") {
      const a = (1 - p) * 18 * f.power;
      ctx.translate(Math.sin(t * 97) * a, Math.cos(t * 83) * a);
    }
    if (f.type === "zoom") {
      const z = 1 + Math.sin(p * Math.PI) * 0.12 * f.power;
      ctx.translate(W / 2, H / 2);
      ctx.scale(z, z);
      ctx.translate(-W / 2, -H / 2);
    }
  }
  ctx.fillStyle = bg.color;
  ctx.fillRect(-40, -40, W + 80, H + 80);
  ctx.fillStyle = "rgba(255,255,255,0.04)";
  for (let gx = 0; gx < W; gx += 80) ctx.fillRect(gx, 0, 1, H);
  for (let gy = 0; gy < H; gy += 80) ctx.fillRect(0, gy, W, 1);

  for (const c of tl.charas.values()) drawChara(ctx, tl, c, t, wall, forceTalk);

  // 字幕
  const cur = tl.lines.find((l) => t >= l.start && t < l.start + l.dur);
  if (cur) {
    const c = tl.charas.get(cur.chara)!;
    const fs = Math.round(H * 0.045);
    ctx.font = `bold ${fs}px sans-serif`;
    const rows = wrap(ctx, cur.text, W * 0.8);
    const boxH = rows.length * fs * 1.4 + fs;
    const by = H - boxH - H * 0.04;
    ctx.fillStyle = "rgba(0,0,0,0.6)";
    ctx.beginPath();
    ctx.roundRect(W * 0.06, by, W * 0.88, boxH, 16);
    ctx.fill();
    ctx.strokeStyle = c.color;
    ctx.lineWidth = 4;
    ctx.stroke();
    ctx.textAlign = "center";
    ctx.textBaseline = "top";
    rows.forEach((r, i) => {
      const ty = by + fs * 0.5 + i * fs * 1.4;
      ctx.lineWidth = 6;
      ctx.strokeStyle = c.color;
      ctx.strokeText(r, W / 2, ty);
      ctx.fillStyle = "#fff";
      ctx.fillText(r, W / 2, ty);
    });
    ctx.textBaseline = "alphabetic";
  }

  // 重ね文字
  const boxes: OverlayBox[] = [];
  for (const o of tl.overlays) {
    const lt = t - o.start;
    if (lt < 0 || lt > o.dur) continue;
    const inP = ease(lt / 0.4);
    const outP = ease((o.dur - lt) / 0.3);
    let alpha = Math.min(inP, outP);
    let scale = 1;
    let dx = 0;
    if (o.anim === "zoomIn") scale = 0.3 + 0.7 * inP;
    if (o.anim === "slideIn") dx = (1 - inP) * -W * 0.5;
    if (o.anim === "pop") scale = 1 + Math.sin(Math.min(1, lt / 0.35) * Math.PI) * 0.25;
    if (o.anim === "none") alpha = 1;
    ctx.save();
    ctx.globalAlpha = alpha;
    ctx.translate(o.x + dx, o.y);
    ctx.scale(scale, scale);
    ctx.font = `900 ${o.size}px sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineWidth = o.size * 0.14;
    ctx.strokeStyle = "rgba(0,0,0,0.8)";
    ctx.lineJoin = "round";
    ctx.strokeText(o.text, 0, 0);
    ctx.fillStyle = o.color;
    ctx.fillText(o.text, 0, 0);
    const w = ctx.measureText(o.text).width;
    ctx.restore();
    boxes.push({ item: o, x: o.x - w / 2, y: o.y - o.size / 2, w, h: o.size });
  }
  ctx.restore();

  // 画面全体に色をかぶせる演出
  for (const f of active) {
    const p = (t - f.start) / f.dur;
    let a = 0;
    let color = "#fff";
    if (f.type === "flash") a = (1 - p) * 0.85;
    if (f.type === "blackout" || f.type === "whiteout") {
      a = Math.sin(p * Math.PI); // 暗くなって戻る
      color = f.type === "blackout" ? "#000" : "#fff";
    }
    if (a > 0) {
      ctx.globalAlpha = Math.min(1, a * f.power);
      ctx.fillStyle = color;
      ctx.fillRect(0, 0, W, H);
      ctx.globalAlpha = 1;
    }
  }
  return boxes;
}
