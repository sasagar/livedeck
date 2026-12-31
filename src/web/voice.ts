// 声の担当の言葉。サーバーが Mac の読み上げで作った音声を先に読んでおき、ほかの楽器と同じように鳴らす。
import { getAudioContext, registerSound } from '@strudel/webaudio';

const ready = new Map<string, AudioBuffer>();
const asked = new Set<string>();

export function prepareVoice(text: string) {
  if (asked.has(text)) return;
  asked.add(text);
  void (async () => {
    try {
      const res = await fetch(`/api/say?text=${encodeURIComponent(text)}`);
      if (!res.ok) throw new Error(String(res.status));
      if (ready.size > 64) ready.delete(ready.keys().next().value!);
      ready.set(text, await (getAudioContext() as AudioContext).decodeAudioData(await res.arrayBuffer()));
    } catch (e) { asked.delete(text); console.warn('声を用意できませんでした', e); }
  })();
}

export function registerVoice() {
  registerSound('say', (t: number, value: { phrase?: string; clip?: number }, onended: () => void) => {
    const ac: AudioContext = getAudioContext();
    const node = new GainNode(ac), buffer = ready.get(value.phrase ?? '') ?? ac.createBuffer(1, 1, ac.sampleRate); // 間に合わなければ無音
    const src = new AudioBufferSourceNode(ac, { buffer });
    src.connect(node);
    src.onended = () => { src.disconnect(); node.disconnect(); onended(); };
    src.start(t);
    // 言葉は音の長さより長いことが多い。clip を書いたときだけ、その長さで切る
    return { node, stop: (end: number) => { if (value.clip !== undefined) src.stop(end); } };
  }, { type: 'synth' });
}
