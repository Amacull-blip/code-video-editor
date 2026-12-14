// 文章 → 読み（かな）。漢字の読みは形態素解析の辞書（kuromoji / IPA辞書）で調べる
// 辞書は dict/ に置いた約23MBのファイルで、最初に一度だけ読み込む
import kuromoji from "kuromoji/build/kuromoji.js";
import { numberToKana } from "./tts";

interface Token {
  surface_form: string;
  reading?: string;
  pronunciation?: string;
}
interface Tokenizer {
  tokenize(text: string): Token[];
}

let tokenizer: Tokenizer | null = null;
let state: "idle" | "loading" | "ready" | "failed" = "idle";
export const dictState = () => state;

// 辞書ファイルをどのサーバーから読んでも同じように扱えるよう、XHR を fetch に置き換える
// （サーバーが自動で解凍して送ってきた場合は、もう一度 gzip に固めて辞書側の解凍に合わせる）
class FetchXHR {
  responseType = "arraybuffer";
  response: ArrayBuffer | null = null;
  status = 0;
  statusText = "";
  onload: (() => void) | null = null;
  onerror: ((e: unknown) => void) | null = null;
  private url = "";
  open(_m: string, url: string) {
    this.url = url;
  }
  async send() {
    try {
      // 辞書は gzip を base64 にしたテキスト（.b64.txt）で置いている（配信できる形式に合わせるため）
      const r = await fetch(this.url.replace(/\.gz$/, ".b64.txt"));
      this.status = r.status;
      this.statusText = r.statusText;
      const bin = atob((await r.text()).trim());
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      let buf: ArrayBuffer = bytes.buffer;
      const b = new Uint8Array(buf);
      if (!(b[0] === 0x1f && b[1] === 0x8b) && "CompressionStream" in window) {
        buf = await new Response(new Blob([buf]).stream().pipeThrough(new CompressionStream("gzip"))).arrayBuffer();
      }
      this.response = buf;
      this.onload?.call(this as never);
    } catch (e) {
      this.onerror?.(e);
    }
  }
}

export function loadDict(onReady: () => void) {
  if (state !== "idle") return;
  state = "loading";
  const Orig = window.XMLHttpRequest;
  (window as unknown as { XMLHttpRequest: unknown }).XMLHttpRequest = FetchXHR;
  try {
    kuromoji.builder({ dicPath: "dict/" }).build((err: unknown, tk: Tokenizer) => {
      window.XMLHttpRequest = Orig;
      if (err || !tk) {
        state = "failed";
        onReady();
        return;
      }
      tokenizer = tk;
      state = "ready";
      onReady();
    });
  } catch {
    window.XMLHttpRequest = Orig;
    state = "failed";
    onReady();
  }
}

const KANA_RE = /^[ぁ-ゟ゠-ヿー]+$/;

// 字幕に出す文字（読み指定 《》 を取り除いたもの）
export function displayText(text: string) {
  return text.replace(/｜/g, "").replace(/《[^》]*》/g, "");
}

// 読み上げ用のかな。「｜漢字《かんじ》」や「漢字《かんじ》」で読みを指定できる
export function toReading(text: string): string {
  // 読み指定を先にかなへ置き換える
  let s = text.replace(/｜([^｜《]+)《([^》]+)》/g, "$2");
  s = s.replace(/([一-鿿々々〆ヶ]+)《([^》]+)》/g, "$2");
  s = s.replace(/[0-9０-９]+/g, (d) => numberToKana(d.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0))));
  if (!tokenizer) {
    // 辞書がまだないときは、かなと記号だけ読む
    return s.replace(/[^ぁ-ゟ゠-ヿー、。！？!?,.\s]/g, "");
  }
  return tokenizer
    .tokenize(s)
    .map((t) => {
      if (t.pronunciation && t.pronunciation !== "*") return t.pronunciation;
      if (t.reading && t.reading !== "*") return t.reading;
      if (KANA_RE.test(t.surface_form)) return t.surface_form;
      if (/^[、。！？!?,.…]+$/.test(t.surface_form)) return t.surface_form;
      return "";
    })
    .join("");
}
