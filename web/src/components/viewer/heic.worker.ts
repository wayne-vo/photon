// HEIC/HEIF → JPEG with libheif (WebAssembly), for browsers that can't show HEIC themselves (everything but Safari).
// Runs in a worker: the 1.5 MB WebAssembly module is compiled here, and decoding a 12 MP photo doesn't freeze the page.
import factory from "libheif-js/libheif-wasm/libheif-bundle.mjs";

/** Canvas limit on iPhones/iPads and a sane size for a preview. */
const MAX_PIXELS = 16_000_000;

type Lib = { HeifDecoder: new () => { decode(b: Uint8Array): HeifImage[] } };
type HeifImage = {
  get_width(): number;
  get_height(): number;
  is_primary?(): boolean;
  display(d: { data: Uint8ClampedArray; width: number; height: number }, cb: (d: { data: Uint8ClampedArray } | null) => void): void;
  free?(): void;
};

let lib: Promise<Lib> | null = null;
async function load(): Promise<Lib> {
  let m = (factory as unknown as () => unknown)() as Lib & { then?: unknown; ready?: Promise<unknown> };
  if (m && typeof m.then === "function") m = await (m as unknown as Promise<Lib>);
  if (m?.ready instanceof Promise) await m.ready;
  return m;
}

self.onmessage = async (e: MessageEvent<ArrayBuffer>) => {
  try {
    lib ??= load();
    const l = await lib;
    const images = new l.HeifDecoder().decode(new Uint8Array(e.data));
    if (!images?.length) throw new Error("no image");
    const img = images.find((i) => i.is_primary?.()) ?? images[0];
    const width = img.get_width();
    const height = img.get_height();
    const pixels = await new Promise<Uint8ClampedArray>((resolve, reject) =>
      img.display({ data: new Uint8ClampedArray(width * height * 4), width, height }, (d) => (d ? resolve(d.data) : reject(new Error("decode")))),
    );
    for (const i of images) i.free?.();
    const f = Math.min(1, Math.sqrt(MAX_PIXELS / (width * height)));
    const w = Math.round(width * f);
    const h = Math.round(height * f);
    const data = new ImageData(new Uint8ClampedArray(pixels.buffer as ArrayBuffer), width, height);
    const bitmap = await createImageBitmap(data, f < 1 ? { resizeWidth: w, resizeHeight: h, resizeQuality: "high" } : {});
    const canvas = new OffscreenCanvas(w, h);
    canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
    const blob = await canvas.convertToBlob({ type: "image/jpeg", quality: 0.9 });
    self.postMessage({ blob, width, height });
  } catch (err) {
    self.postMessage({ error: String(err) });
  }
};
