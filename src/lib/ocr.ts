import { wordsToGrid, type Grid, type OcrWord } from "./sheet-import";

// iPhones refuse to draw on a canvas above 16,777,216 pixels and hand back a blank one.
const MAX_PIXELS = 16_000_000;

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

  const { createWorker } = await import("tesseract.js");
  const worker = await createWorker("eng", 1, {
    logger: (m: { status: string; progress: number }) => {
      if (m.status === "recognizing text") onProgress(m.progress);
    },
  });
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
