# livedeck

- 実行は Bun。`bun test` と `bun run typecheck` を通すこと。
- 指示の入口を増やすときは、必ず `Show.dispatch(command, by)` を呼ぶ。`trusted: true` は操作画面だけ。
- 演奏中のコードは `schedule` だけで変える。`state` は遅れて届くので、ステージ側で `state` のコードに合わせると音が巻き戻る。
- 音楽コードを `eval` しない。使える関数を増やすときは `src/compile.ts` の許可リストと `src/guide.ts` を一緒に直す。
- `@strudel/webaudio` 1.4.0 の `webaudioRepl` は使用中の AudioContext を閉じるので使わない。
