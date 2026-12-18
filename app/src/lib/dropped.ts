// 窓に落としたファイルを文字にする (spec 01 D38 の 3 回目 — data_contract DroppedFile)。
// UTF-8 の文字のファイルなら拡張子は問わない。読めない・大きすぎるものは null (タブにしない)

/** アーカイブから戻すのと同じ上限 (data_contract Archive.restore_limit_bytes)。Rust も確かめる */
export const DROP_LIMIT_BYTES = 5 * 1024 * 1024;

/** UTF-8 として読めれば本文 (先頭の BOM は TextDecoder が落とす)。UTF-8 でない・5 MB を超える・フォルダは null */
export async function readDroppedText(file: Blob): Promise<string | null> {
  if (file.size > DROP_LIMIT_BYTES) return null;
  try {
    const bytes = await readBytes(file);
    return new TextDecoder('utf-8', { fatal: true }).decode(new Uint8Array(bytes));
  } catch {
    return null;
  }
}

// Blob.arrayBuffer は古い WebView に無いことがあるので FileReader で読む (フォルダは読めずに onerror)
function readBytes(file: Blob): Promise<ArrayBuffer> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(r.result as ArrayBuffer);
    r.onerror = () => reject(r.error);
    r.readAsArrayBuffer(file);
  });
}
