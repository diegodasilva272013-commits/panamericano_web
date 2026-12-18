import Tesseract from "tesseract.js";
import workerURL from "tesseract.js/dist/worker.min.js?url";
import coreURL from "tesseract.js-core/tesseract-core-lstm.wasm.js?url";
import languageURL from "@tesseract.js-data/spa/4.0.0_best_int/spa.traineddata.gz?url";
import { gridFromPositioned } from "./horarios-import-core.js";

const absolute = (url) => new URL(url, document.baseURI).href;

export async function startOCR(status) {
  status("Cargando el lector de fotos en este navegador…");
  const worker = await Tesseract.createWorker("spa", 1, {
    workerPath: absolute(workerURL),
    workerBlobURL: false,
    corePath: absolute(coreURL),
    langPath: new URL(".", absolute(languageURL)).href,
    logger: ({ status: phase, progress }) => {
      if (phase === "recognizing text") status("Leyendo las horas de la imagen (" + Math.round((progress || 0) * 100) + "%)…");
    },
  });
  return {
    close: () => worker.terminate(),
    rows: async (canvas) => {
      const { data } = await worker.recognize(canvas, {}, { blocks: true, text: true });
      const words = (data.blocks ?? []).flatMap(b => b.paragraphs.flatMap(p => p.lines.flatMap(line => line.words)));
      const metrics = words.filter(w => w.bbox).map(w => w.bbox.y1 - w.bbox.y0).sort((a, b) => a - b);
      const median = metrics[Math.floor(metrics.length / 2)] || 15;
      const items = words.filter(w => w.bbox && w.text).map(w => ({
        text: w.text, x: w.bbox.x0, y: (w.bbox.y0 + w.bbox.y1) * 0.5, width: w.bbox.x1 - w.bbox.x0,
      }));
      return gridFromPositioned(items, { rowTolerance: median * 0.45, columnTolerance: median * 0.85 });
    },
  };
}
