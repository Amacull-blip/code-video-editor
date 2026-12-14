export const SAMPLE = `# ===== 台本 =====
# 「名前: セリフ」と書くだけで、字幕・口パク・読み上げが付きます。
# プレビューの文字はドラッグで動かせます（台本の x= y= が書き換わります）。

@size 1280x720
@chara ミナ color=#ff7a8a pos=left 声=女性
@chara ソラ color=#7ad3ff pos=right 声=男性
# 声= は 男性 / 女性 / 中性 の内蔵の合成音声。省略すると 女性→男性→中性 の順に付き、声=ブラウザ でブラウザの読み上げになります
# 立ち絵を使うときは「素材」で画像を追加して、例えば次のように書きます
# @chara ミナ img=mina.png mouth=mina_open.png blink=mina_blink.png

# 演出の部品を定義して、何度でも使い回せます
@def 登場 = anim=zoomIn dur=2.5 size=84 color=#ffe066 se=キラーン
@def 注目 = anim=pop dur=1.8 size=56 color=#ff6b6b se=ピコ
# 効果音・画面演出・キャラの動きもまとめて部品にできます
@def 驚き = se=ドーン fx=quake motion=shake
@def ひらめき = se=ポン fx=flash motion=jump

@title "コードで動画を作ろう" 登場 y=200 wait=true

ミナ: こんにちは！今日はコードで動画を作る方法を紹介するよ。
ソラ: 台本を書くだけで、本当に動画になるの？
ミナ: {ひらめき}なるよ！字幕も口パクも自動で付くんだ。
@text "ポイント①：台本がそのまま動画" 注目 y=110
ソラ: {驚き}えっ、すごい！
@fx blackout dur=1 wait=true
@bg #3a2244
ミナ: 背景の色も一行で変えられるよ。
@wait 0.5
ソラ: これなら毎回の編集がぐっと楽になりそうだね。
ミナ: 読み方は、｜今日《きょう》のように指定もできるよ。
@title "おわり" 登場
`;
