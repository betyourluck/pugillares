// spec 01 D14: 本文の縦線。右端より外の線は引かない (引くと横の送りが出る)
import { describe, expect, it } from 'vitest';
import { columnMarks } from './ruler';

describe('columnMarks', () => {
  it('右端に収まる線だけを引く。120 桁が外なら 80 桁だけ', () => {
    // 0 桁目が x=50、1 桁 10px、本文の右端が x=1000 → 80 桁は 850、120 桁は 1250 (外)
    expect(columnMarks(50, 10, 1000)).toEqual([{ col: 80, x: 850 }]);
  });
  it('両方収まれば両方、どちらも外なら引かない', () => {
    expect(columnMarks(50, 7, 1000).map((m) => m.col)).toEqual([80, 120]);
    expect(columnMarks(50, 20, 1000)).toEqual([]);
  });
  it('線の 1px が右端をはみ出すものも引かない', () => {
    expect(columnMarks(0, 10, 1200).map((m) => m.col)).toEqual([80]);
    expect(columnMarks(0, 10, 1201).map((m) => m.col)).toEqual([80, 120]);
  });
});
