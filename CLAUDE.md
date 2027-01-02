# livedeck

- 実行は Bun。`bun test` と `bun run typecheck` を通すこと。
- 指示の入口を増やすときは、必ず `Show.dispatch(command, by)` を呼ぶ。`trusted: true` は操作画面だけ。
- 演奏中のコードは `schedule` だけで変える。`state` は遅れて届くので、ステージ側で `state` のコードに合わせると音が巻き戻る。
- 音楽コードを `eval` しない。使える関数を増やすときは `src/compile.ts` の許可リストと `src/guide.ts` を一緒に直す。
- `@strudel/webaudio` 1.4.0 の `webaudioRepl` は使用中の AudioContext を閉じるので使わない。
- つなぎの間は2台とも動く。どちらを鳴らすかは `src/decks.ts` の計算だけで決め、サーバーとステージで別々に判断しない。指示の宛先は `focus`、客席に出ているのは `live`。
- 映像は「絵（visual → 街 → points）→ 文字と一緒に仕上げ（POST）」の順。街は小節から計算し、時刻を使わない。描いたあとは VAO・深度・ブレンドを必ず戻す。画面全体のエフェクトは POST に足す。担当の GLSL を増やすときは `checkGlsl` を必ず通す。
- `x => ...` は鳴らすたびに呼び直される。`compileMusic` の重さの計算を、呼ばれた回数だけ足さない。
