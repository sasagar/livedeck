// 音楽コードの試し演奏を別スレッドで行う。上限の計算をすり抜けた重いコードでも、時間切れで止められる
import { compileMusic } from './compile';

declare const self: Worker;
if (!Bun.isMainThread) {
  self.onmessage = (e: MessageEvent<{ id: number; code: string }>) => {
    let error: string | undefined;
    try { compileMusic(e.data.code); } catch (x) { error = x instanceof Error ? x.message : String(x); }
    self.postMessage({ id: e.data.id, error });
  };
  self.postMessage({ ready: true });
}

const START = 10000;

export class Probe {
  private worker!: Worker;
  private ready!: Promise<void>;
  private chain: Promise<unknown> = Promise.resolve();
  private seq = 0;
  private waiting?: { id: number; done: (error?: string) => void };
  constructor(private limit = 1500) { this.boot(); }

  private boot() {
    const worker = this.worker = new Worker(import.meta.url);
    this.ready = new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('コードの検査を始められませんでした')), START);
      worker.onmessage = (e) => {
        if (e.data.ready) { clearTimeout(timer); resolve(); }
        else if (e.data.id === this.waiting?.id) this.waiting!.done(e.data.error);
      };
      worker.onerror = () => {
        clearTimeout(timer);
        reject(new Error('コードの検査が異常終了しました'));
        if (worker === this.worker && this.waiting) { this.restart(); this.waiting.done('コードの検査が異常終了しました'); }
      };
    });
    this.ready.catch(() => {});
  }

  /** 問題があれば例外を投げる。1つずつ順番に調べる */
  check = (code: string): Promise<void> => {
    const job = this.chain.then(() => this.run(code));
    this.chain = job.catch(() => {});
    return job;
  };

  private async run(code: string) {
    try { await this.ready; } catch (e) { this.restart(); throw e; }
    const id = ++this.seq;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { this.restart(); this.waiting?.done('コードが重すぎます（検査が時間切れ）'); }, this.limit);
      this.waiting = { id, done: (error) => { clearTimeout(timer); this.waiting = undefined; error ? reject(new Error(error)) : resolve(); } };
      this.worker.postMessage({ id, code });
    });
  }

  private restart() { this.stop(); this.boot(); }
  stop() { this.worker.terminate(); }
}
