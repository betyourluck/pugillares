// main.tsx の最初の import。束ねた JS の中で最初に評価されるので、ここの時刻が「JS を読み終えた」(BenchHook.marks.script)
import { mark } from './bench';

mark('script');
