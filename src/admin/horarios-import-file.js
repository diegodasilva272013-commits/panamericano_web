import { gridFromPositioned } from "./horarios-import-core.js";

export const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PAGES = 12;
const MAX_ROWS = 301;
const PDF_LIMIT = 3000000;
const asText = (b) => new TextDecoder().decode(b);
const pdfHead = (b) => asText(b.slice(0, 8)).startsWith("%PDF-");
const zipHead = (b) => b[0] === 0x50 && b[1] === 0x4b;
const xlsHead = (b) => [208, 207, 17, 224, 161, 177, 26, 225].every((v, i) => b[i] === v);
const pngHead = (b) => [137, 80, 78, 71, 13, 10, 26, 10].every((v, i) => b[i] === v);
const jpegHead = (b) => b[0] === 255 && b[1] === 216 && b[2] === 255;

function checkZip(bytes) {
  const d = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let e = bytes.length - 22;
  for (; e >= Math.max(0, bytes.length - 65557); e--) {
    if (d.getUint32(e, true) === 0x06054b50 && e + 22 + d.getUint16(e + 20, true) === bytes.length) break;
  }
  if (e < Math.max(0, bytes.length - 65557)) throw Error("No se reconoce la estructura del Excel.");
  const count = d.getUint16(e + 10, true);
  let offset = d.getUint32(e + 16, true), total = 0;
  if (count > 500 || d.getUint16(e + 4, true) || d.getUint16(e + 6, true)) throw Error("El Excel tiene demasiados datos o múltiples volúmenes.");
  for (let i = 0; i < count; i++) {
    if (offset + 46 > e || d.getUint32(offset, true) !== 0x02014b50) throw Error("No se reconoce la tabla del Excel.");
    total += d.getUint32(offset + 24, true);
    if (total > 48 * 1024 * 1024 || d.getUint16(offset + 8, true) & 1) throw Error("El Excel está protegido o contiene demasiados datos.");
    offset += 46 + d.getUint16(offset + 28, true) + d.getUint16(offset + 30, true) + d.getUint16(offset + 32, true);
  }
}

async function hojasExcel(bytes, ext) {
  if (ext === "xlsx") checkZip(bytes);
  const { read, utils } = await import("xlsx");
  const data = ext === "csv" ? (() => {
    try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
    catch { return new TextDecoder("windows-1252").decode(bytes); }
  })() : bytes;
  const workbook = read(data, {
    type: ext === "csv" ? "string" : "array", raw: true, dense: true,
    sheetRows: MAX_ROWS, cellFormula: false, cellHTML: false, cellStyles: false,
  });
  if (workbook.SheetNames.length > MAX_PAGES) throw Error("Hay más de 12 hojas. Dividí el archivo en partes.");
  return workbook.SheetNames.map(label => {
    const sheet = workbook.Sheets[label];
    if (!sheet?.["!ref"]) return { label, rows: [] };
    const range = utils.decode_range(sheet["!ref"]);
    range.e.c = Math.min(range.e.c, 49); range.e.r = Math.min(range.e.r, MAX_ROWS - 1);
    return { label, rows: utils.sheet_to_json(sheet, { header: 1, defval: "", blankrows: true, raw: true, range }),
      review: sheet["!fullref"] || utils.decode_range(sheet["!ref"]).e.c > 49 ? "Se limitó la lectura a 300 filas y 50 columnas." : undefined };
  });
}

export const pdfRows = (items) => gridFromPositioned(items.filter(item => item.str?.trim()).map(item => ({
  text: item.str, x: item.transform[4], y: -item.transform[5], width: item.width,
})));

async function readPdf(bytes, status) {
  const [{ getDocument, GlobalWorkerOptions }, { default: workerSrc }] = await Promise.all([
    import("pdfjs-dist/legacy/build/pdf.mjs"),
    import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url"),
  ]);
  GlobalWorkerOptions.workerSrc = workerSrc;
  const task = getDocument({ data: bytes, isEvalSupported: false, useSystemFonts: true, disableFontFace: true,
    maxImageSize: PDF_LIMIT, disableAutoFetch: true, enableXfa: false });
  let ocr;
  try {
    const doc = await task.promise;
    if (doc.numPages > MAX_PAGES) throw Error("Hay más de 12 páginas. Dividí el PDF en partes.");
    const sheets = [];
    for (let i = 1; i <= doc.numPages; i++) {
      status("Leyendo página " + i + " de " + doc.numPages + "…");
      const page = await doc.getPage(i), label = "Página " + i;
      const { items } = await page.getTextContent();
      if (items.some(it => it.str?.trim())) {
        sheets.push({ label, rows: pdfRows(items) });
        continue;
      }
      if (!ocr) ocr = await import("./horarios-import-ocr.js").then(m => m.startOCR(status));
      const v = page.getViewport({ scale: 1 });
      const viewport = page.getViewport({ scale: Math.min(2, 2000 / Math.max(v.width, v.height)) });
      const canvas = document.createElement("canvas");
      canvas.width = Math.ceil(viewport.width); canvas.height = Math.ceil(viewport.height);
      await page.render({ canvas, viewport, canvasContext: canvas.getContext("2d") }).promise;
      const rows = await ocr.rows(canvas);
      sheets.push({ label, rows, review: "Escaneo: verificá cada hora con el original antes de copiar al borrador." });
    }
    return sheets;
  } finally { await ocr?.close(); await task.destroy(); }
}

export async function readScheduleFile(file, status = () => {}) {
  if (!file?.size || file.size > MAX_BYTES) throw Error("El archivo está vacío o supera los 10 MB.");
  const ext = file.name.split(".").at(-1).toLowerCase(), bytes = new Uint8Array(await file.arrayBuffer());
  if (ext === "pdf" && pdfHead(bytes)) return readPdf(bytes, status);
  if ((ext === "xlsx" && zipHead(bytes)) || (ext === "xls" && xlsHead(bytes)) || (ext === "csv" && !bytes.includes(0))) return hojasExcel(bytes, ext);
  if ((ext === "png" && pngHead(bytes)) || (["jpeg", "jpg"].includes(ext) && jpegHead(bytes))) {
    const ocr = await import("./horarios-import-ocr.js").then(m => m.startOCR(status));
    try {
      const image = await createImageBitmap(file);
      try {
        if (image.width * image.height > 36000000) throw Error("La foto es demasiado grande; reducí a menos de 36 megapíxeles.");
        const canvas = document.createElement("canvas");
        const scale = Math.min(1, 2200 / Math.max(image.width, image.height));
        canvas.width = Math.ceil(image.width * scale); canvas.height = Math.ceil(image.height * scale);
        canvas.getContext("2d")?.drawImage(image, 0, 0, canvas.width, canvas.height);
        return [{ label: "Foto", rows: await ocr.rows(canvas), review: "OCR: confirmá en el original las horas y localidades que reconocimos." }];
      } finally { image.close(); }
    } finally { await ocr.close(); }
  }
  throw Error("Usá PDF, JPEG, PNG, Excel (.xlsx/.xls) o CSV. El tipo no coincide con el archivo seleccionado.");
}
