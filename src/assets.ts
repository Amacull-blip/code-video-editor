// 素材（立ち絵などの画像）の読み込みと保存
// 端末のブラウザ内（IndexedDB）に保存し、台本からはファイル名で参照する

const DB = "vedit-assets";
const STORE = "files";
import { registerAudio, unregisterAudio } from "./audio";

const images = new Map<string, HTMLImageElement>();
const sounds = new Set<string>();
let onChange: () => void = () => {};

function openDb(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      const req = indexedDB.open(DB, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => res(req.result);
      req.onerror = () => res(null);
    } catch {
      res(null);
    }
  });
}
const dbp = openDb();

async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | null> {
  const db = await dbp;
  if (!db) return null;
  return new Promise((res) => {
    try {
      const r = fn(db.transaction(STORE, mode).objectStore(STORE));
      r.onsuccess = () => res(r.result);
      r.onerror = () => res(null);
    } catch {
      res(null);
    }
  });
}

// 台本で書きやすいように空白や記号を _ に置き換える
export function safeName(name: string) {
  return name.replace(/[\s"=]+/g, "_");
}

function addImage(name: string, blob: Blob) {
  return new Promise<void>((res) => {
    const img = new Image();
    img.onload = () => {
      images.set(name, img);
      res();
    };
    img.onerror = () => res();
    img.src = URL.createObjectURL(blob);
  });
}

function isAudio(name: string, blob: Blob) {
  return blob.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|aac|opus|flac)$/i.test(name);
}

async function addBlob(name: string, blob: Blob) {
  if (isAudio(name, blob)) {
    registerAudio(name, blob);
    sounds.add(name);
  } else await addImage(name, blob);
}

export async function addFiles(files: Iterable<File>) {
  for (const f of files) {
    const name = safeName(f.name);
    if (!f.type.startsWith("image/") && !isAudio(name, f)) continue;
    await addBlob(name, f);
    await tx("readwrite", (s) => s.put(f, name));
  }
  onChange();
}

export async function removeAsset(name: string) {
  images.delete(name);
  sounds.delete(name);
  unregisterAudio(name);
  await tx("readwrite", (s) => s.delete(name));
  onChange();
}

export function getImage(name: string | undefined) {
  return name ? images.get(name) : undefined;
}

export function assetNames() {
  return [...images.keys()].sort();
}

export function soundNames() {
  return [...sounds].sort();
}

export async function initAssets(cb: () => void) {
  onChange = cb;
  const keys = ((await tx("readonly", (s) => s.getAllKeys())) ?? []) as string[];
  for (const k of keys) {
    const blob = await tx<Blob>("readonly", (s) => s.get(k));
    if (blob) await addBlob(k, blob);
  }
  onChange();
}
