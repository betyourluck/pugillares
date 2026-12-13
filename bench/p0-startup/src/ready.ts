// 「入力できる」の知らせ。エディタを作って focus した後、2 フレーム描いてから Rust へ知らせる
// (1 フレーム目の rAF は描画の前に走るので、2 つ目で「少なくとも 1 回描いた後」にする)。
// キーを実際に打って確かめるわけではない (spec 01 P0)。
import { invoke } from '@tauri-apps/api/core';
import { scriptUnixMs } from './script-mark';

declare const __P0_VARIANT__: string;

export const INITIAL_TEXT = '# 思考のゴミ箱\n\n- ここに書いた内容は時間が来ると消えます。\n- 起動時間の計測用 (spec 01 P0)。\n';

export function signalReady(): void {
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      // 製品の BenchHook.marks と並べるための 2 つ (nav_start・script — spec 01 D5 の内訳)
      void invoke('p0_ready', { variant: __P0_VARIANT__, navStart: performance.timeOrigin, script: scriptUnixMs });
    });
  });
}
