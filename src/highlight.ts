// 台本の色分け表示（入力欄の後ろに、同じ文字を色付きで重ねて表示する）

const esc = (v: string) => v.replace(/[&<>"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

// key=value や "文字" を色分けする
function params(rest: string): string {
  return rest.replace(/("[^"]*"?)|([^\s=]+)=(\S*)|(\S+)/g, (_m, str, k, v, word) => {
    if (str) return `<span class="h-str">${esc(str)}</span>`;
    if (k) return `<span class="h-key">${esc(k)}</span><span class="h-op">=</span><span class="h-val">${esc(v)}</span>`;
    return `<span class="h-word">${esc(word)}</span>`;
  });
}

// セリフの中の {演出} と 《読み》 を色分けする
function speech(text: string): string {
  return text
    .split(/(\{[^}]*\}?|《[^》]*》?|｜)/)
    .map((p) => {
      if (!p) return "";
      if (p.startsWith("{")) return `<span class="h-fx">${esc(p)}</span>`;
      if (p.startsWith("《") || p === "｜") return `<span class="h-ruby">${esc(p)}</span>`;
      return esc(p);
    })
    .join("");
}

export function highlight(src: string, colors: Map<string, string>, errLines: Set<number>, cur: number): string {
  return src
    .split("\n")
    .map((line, i) => {
      let html: string;
      const lead = /^\s*/.exec(line)![0];
      const body = line.slice(lead.length);
      if (body.startsWith("#")) html = `<span class="h-cmt">${esc(body)}</span>`;
      else if (body.startsWith("@")) {
        const m = /^(@\S*)(.*)$/.exec(body)!;
        html = `<span class="h-cmd">${esc(m[1])}</span>${params(m[2])}`;
      } else {
        const m = /^([^:：]+)([:：])(.*)$/.exec(body);
        if (m) {
          const raw = colors.get(m[1].trim()) ?? "";
          const color = /^(#[0-9a-f]{3,8}|[a-z]+)$/i.test(raw) ? raw : "#9aa3bd";
          html = `<span class="h-name" style="color:${esc(color)}">${esc(m[1])}${m[2]}</span>${speech(m[3])}`;
        } else html = esc(body);
      }
      const cls = ["l", errLines.has(i) ? "l-err" : "", i === cur ? "l-cur" : ""].filter(Boolean).join(" ");
      // 空の行も高さを持つよう、ゼロ幅スペースを足す
      return `<div class="${cls}" data-n="${i + 1}">${esc(lead)}${html}​</div>`;
    })
    .join("");
}
