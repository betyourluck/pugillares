// main.ts の最初の import。束ねた JS の中で最初に評価されるので、ここの時刻が「JS を読み終えた」(製品の BenchHook.marks.script と同じ意味)
export const scriptUnixMs = performance.timeOrigin + performance.now();
