// 窓の作りが OS で違うところだけに使う (spec 01 D19)。Mac は WKWebView の UA に Macintosh が入る
export type Platform = 'windows' | 'mac';

export const platform: Platform = /Macintosh|Mac OS X/.test(navigator.userAgent) ? 'mac' : 'windows';
