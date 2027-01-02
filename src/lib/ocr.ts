import { wordsToGrid, type Grid, type OcrWord } from "./sheet-import";

// iPhones refuse to draw on a canvas above 16,777,216 pixels and hand back a blank one.
const MAX_PIXELS = 16_000_000;

// The reader is served with the app, so no other site's code ever sees the picture. The address is
// written out in full because it runs from a worker, which has no address of its own.
const at = (url: URL) => new URL(url, window.location.href).href;
const SIMD = [0, 97, 115, 109, 1, 0, 0, 0, 1, 5, 1, 96, 0, 1, 123, 3, 2, 1, 0, 10, 10, 1, 8, 0, 65, 0, 253, 15, 253, 98, 11];

async function startReader(onProgress: (fraction: number) => void) {
  const { createWorker, OEM } = await import("tesseract.js");
  // Older phones can't run the faster build.
  const core = WebAssembly.validate(new Uint8Array(SIMD))
    ? new URL("tesseract.js-core/tesseract-core-simd-lstm.wasm.js", import.meta.url)
    : new URL("tesseract.js-core/tesseract-core-lstm.wasm.js", import.meta.url);
  return createWorker("eng", OEM.LSTM_ONLY, {
    workerPath: at(new URL("tesseract.js/dist/worker.min.js", import.meta.url)),
    corePath: at(core),
    langPath: at(new URL("/ocr", window.location.href)),
    logger: (m: { status: string; progress: number }) => {
      if (m.status === "recognizing text") onProgress(m.progress);
    },
  });
}

/**
 * Reads a screenshot of a workout spreadsheet into a grid of cell text.
 * Runs entirely in the browser with the open-source Tesseract engine: no account,
 * no key, no cost, and the image is not uploaded anywhere.
 */
export async function readScreenshot(file: File, onProgress: (fraction: number) => void): Promise<Grid> {
  const bitmap = await createImageBitmap(file).catch(() => {
    throw new Error("That image could not be opened. Try a PNG or JPEG screenshot.");
  });
  // Spreadsheet text is small; enlarging it first is the single biggest accuracy gain.
  const scale = Math.min(3, Math.max(1, 4800 / bitmap.width), Math.sqrt(MAX_PIXELS / (bitmap.width * bitmap.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.floor(bitmap.width * scale);
  canvas.height = Math.floor(bitmap.height * scale);
  const ctx = canvas.getContext("2d")!;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();

  const worker = await startReader(onProgress);
  try {
    const { data } = await worker.recognize(canvas, {}, { blocks: true });
    const words: OcrWord[] = [];
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          for (const w of line.words) {
            words.push({ text: w.text, x0: w.bbox.x0, y0: w.bbox.y0, x1: w.bbox.x1, y1: w.bbox.y1 });
          }
        }
      }
    }
    return wordsToGrid(words);
  } finally {
    await worker.terminate();
    // Phones are slow to take back a canvas this size on their own.
    canvas.width = canvas.height = 0;
  }
}
