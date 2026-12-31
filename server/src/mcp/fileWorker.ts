// Opens attachments strangers sent (text of a PDF, pixels of an iPhone photo) in a thread of its own: a crafted file can
// then only use up this thread's time and memory, never stop the server. Started per file by attachments.ts.
import { parentPort, workerData } from "node:worker_threads";

const { kind, data, max } = workerData as { kind: "pdf" | "heic"; data: Uint8Array; max: number };

if (kind === "pdf") {
  const { getDocumentProxy } = await import("unpdf");
  const pdf = await getDocumentProxy(data);
  const pages: string[] = [];
  let length = 0;
  for (let n = 1; n <= pdf.numPages && length < max; n++) {
    const page = await pdf.getPage(n);
    const { items } = await page.getTextContent();
    let text = "";
    for (const i of items) if ("str" in i) text += i.str + (i.hasEOL ? "\n" : "");
    pages.push(text.trim());
    length += text.length;
    page.cleanup();
  }
  parentPort!.postMessage({ pages, total: pdf.numPages });
} else {
  // @ts-expect-error no types
  const heif = (await import("libheif-js/wasm-bundle.js")).default;
  await heif.ready;
  const image = new heif.HeifDecoder().decode(data)[0];
  if (!image) throw new Error("no picture");
  const width: number = image.get_width();
  const height: number = image.get_height();
  if (width * height > max) throw new Error("picture too large");
  const target = { data: new Uint8ClampedArray(width * height * 4), width, height };
  await new Promise<void>((resolve, reject) => image.display(target, (d: unknown) => (d ? resolve() : reject(new Error("broken picture")))));
  parentPort!.postMessage({ width, height, data: target.data }, [target.data.buffer]);
}
