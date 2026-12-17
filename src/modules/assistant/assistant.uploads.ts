import ExcelJS from "exceljs";

/**
 * What a staff member can attach to a message, and how each becomes something Claude reads:
 *  - images (png, jpeg, gif, webp)        → an image block
 *  - PDF                                   → a document block (Claude reads text and pages)
 *  - text-like (txt, csv, md, json, log, html, xml, tsv) → a plain-text document
 *  - Excel (.xlsx)                         → converted here to CSV text, one section per sheet
 * Anything else is refused with a message (e.g. Word: "save it as PDF").
 */
export const MAX_UPLOAD_BYTES = 10 * 1024 * 1024;
export const MAX_UPLOADS_PER_MESSAGE = 5;
const MAX_TEXT_CHARS = 400_000;

const IMAGE = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const TEXT_EXT = /\.(txt|csv|tsv|md|markdown|json|log|html?|xml|ya?ml|sql|ts|tsx|js|py)$/i;

export type Prepared = { name: string; mediaType: string; kind: "image" | "pdf" | "text"; data: Buffer };

export async function prepareUpload(name: string, mime: string, buf: Buffer): Promise<Prepared> {
  const n = String(name || "file").slice(0, 200);
  const m = String(mime || "").toLowerCase();
  if (!buf?.length) throw new Error("الملف فارغ");
  if (buf.length > MAX_UPLOAD_BYTES) throw new Error("الملف أكبر من 10 ميغابايت");
  if (IMAGE.has(m) || /\.(png|jpe?g|gif|webp)$/i.test(n)) {
    const type = sniffImage(buf);
    if (!type) throw new Error("صيغة الصورة غير مدعومة (PNG أو JPG أو GIF أو WEBP)");
    return { name: n, mediaType: type, kind: "image", data: buf };
  }
  if (m === "application/pdf" || /\.pdf$/i.test(n)) {
    if (buf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("ملف PDF غير صالح");
    return { name: n, mediaType: "application/pdf", kind: "pdf", data: buf };
  }
  if (/\.xlsx$/i.test(n) || m === "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet") {
    const text = await xlsxToText(buf);
    return { name: n, mediaType: "text/plain", kind: "text", data: Buffer.from(text, "utf8") };
  }
  if (m.startsWith("text/") || m === "application/json" || TEXT_EXT.test(n)) {
    const text = buf.toString("utf8").replace(/\u0000/g, "");
    return { name: n, mediaType: "text/plain", kind: "text", data: Buffer.from(text.slice(0, MAX_TEXT_CHARS), "utf8") };
  }
  if (/\.(docx?|pptx?|xls)$/i.test(n)) throw new Error("هذه الصيغة غير مدعومة — احفظ الملف بصيغة PDF أو XLSX ثم أرفقه");
  throw new Error("صيغة غير مدعومة — الصور وPDF وExcel (xlsx) والملفات النصية فقط");
}

function sniffImage(b: Buffer): string | null {
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return "image/png";
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return "image/jpeg";
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return "image/gif";
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") return "image/webp";
  return null;
}

async function xlsxToText(buf: Buffer): Promise<string> {
  const wb = new ExcelJS.Workbook();
  try { await wb.xlsx.load(buf as any); } catch { throw new Error("تعذّرت قراءة ملف Excel"); }
  const esc = (v: string) => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const cell = (v: any): string => {
    if (v == null) return "";
    if (v instanceof Date) return v.toISOString().slice(0, 10);
    if (typeof v === "object") {
      if ("result" in v) return cell(v.result);
      if ("richText" in v) return (v.richText as any[]).map((r) => r.text).join("");
      if ("text" in v) return String(v.text);
      return "";
    }
    return String(v);
  };
  const parts: string[] = [];
  let total = 0;
  for (const ws of wb.worksheets) {
    const lines: string[] = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      const vals = (row.values as any[]).slice(1).map((v) => esc(cell(v)));
      lines.push(vals.join(","));
    });
    const block = `### Sheet: ${ws.name} (${lines.length} rows)\n${lines.join("\n")}`;
    total += block.length;
    parts.push(block);
    if (total > MAX_TEXT_CHARS) break;
  }
  return parts.join("\n\n").slice(0, MAX_TEXT_CHARS) || "(empty workbook)";
}
