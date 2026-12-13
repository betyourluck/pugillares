// 種類ごとの入口 (vite.config.ts の '@variant') を呼ぶだけ。
import './script-mark';
import { mount } from '@variant';

mount(document.getElementById('app')!);
