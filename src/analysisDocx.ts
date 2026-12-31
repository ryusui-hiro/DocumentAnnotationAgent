import JSZip from "jszip";

type Report = {
  title: string;
  sections: { heading: string; text: string; citations: number[] }[];
  model: string;
};
type Source = {
  id: number; fileName: string; sourceHash: string; sourcePageNumber: number;
  field: string; value: string; note?: string; auto?:boolean; x: number; y: number; width: number; height: number;
};
type ExperimentSource = { id: number; field: string; value: string; source: string };

const W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const PKG = "http://schemas.openxmlformats.org/package/2006";
const REL = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
const CT = "application/vnd.openxmlformats-officedocument.wordprocessingml";
const HEAD = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n`;

// Drops characters that are illegal in XML 1.0 (controls, lone surrogates), then escapes markup.
const esc = (s: unknown): string =>
  String(s ?? "")
    .replace(/[^\t\n\r\u{20}-\u{D7FF}\u{E000}-\u{FFFD}\u{10000}-\u{10FFFF}]/gu, "")
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&apos;");

const run = (text: string, rPr = ""): string => {
  const body = esc(text).split(/\r\n|\r|\n/).map((line) =>
    line.split("\t").map((t) => `<w:t xml:space="preserve">${t}</w:t>`).join("<w:tab/>")).join("<w:br/>");
  return `<w:r>${rPr && `<w:rPr>${rPr}</w:rPr>`}${body}</w:r>`;
};
const para = (style: string, ...runs: string[]): string =>
  `<w:p><w:pPr><w:pStyle w:val="${style}"/></w:pPr>${runs.join("")}</w:p>`;

// The 9pt value column fits about 40 full-width characters per line; a page holds roughly 40 lines.
const LINE_CHARS = 40;
const MAX_KEPT_LINES = 12;
const lineCount = (text: string): number =>
  String(text ?? "").split(/\r\n|\r|\n/).reduce((total, line) => {
    const width = [...line].reduce((n, c) => n + (c === "\t" ? 4 : c > "\u00ff" ? 1 : 0.6), 0);
    return total + Math.max(1, Math.ceil(width / LINE_CHARS));
  }, 0);

const cell = (width: number, fill: string, content: string): string =>
  `<w:tc><w:tcPr><w:tcW w:w="${width}" w:type="dxa"/><w:shd w:val="clear" w:color="auto" w:fill="${fill}"/></w:tcPr>${content}</w:tc>`;
// Short rows stay whole and together. Oversized rows may break across pages.
const row = (label: string, value: string, last = false): string => {
  const oversized = lineCount(value) > MAX_KEPT_LINES;
  const p = (style: string, text: string): string =>
    `<w:p><w:pPr><w:pStyle w:val="${style}"/>${last || oversized ? "" : "<w:keepNext/>"}</w:pPr>${run(text)}</w:p>`;
  return `<w:tr>${oversized ? "" : "<w:trPr><w:cantSplit/></w:trPr>"}${cell(2200, "EAF1FB", p("CellLabel", label))}${cell(7438, "FFFFFF", p("Cell", value))}</w:tr>`;
};
const borders = ["top", "left", "bottom", "right", "insideH", "insideV"]
  .map((b) => `<w:${b} w:val="single" w:sz="4" w:space="0" w:color="B4C6E0"/>`).join("");
const table = (rows: string): string =>
  `<w:tbl><w:tblPr><w:tblW w:w="9638" w:type="dxa"/><w:tblBorders>${borders}</w:tblBorders><w:tblLayout w:type="fixed"/></w:tblPr>` +
  `<w:tblGrid><w:gridCol w:w="2200"/><w:gridCol w:w="7438"/></w:tblGrid>${rows}</w:tbl>`;

const style = (id: string, name: string, pPr: string, rPr: string): string =>
  `<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:qFormat/>` +
  `<w:pPr>${pPr}</w:pPr><w:rPr>${rPr}</w:rPr></w:style>`;
const font = (color: string, size: number, bold = false): string =>
  `${bold ? "<w:b/>" : ""}<w:color w:val="${color}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/>`;
const rule = (side: string, size: number, color: string): string =>
  `<w:pBdr><w:${side} w:val="single" w:sz="${size}" w:space="6" w:color="${color}"/></w:pBdr>`;

const STYLES = `${HEAD}<w:styles xmlns:w="${W}"><w:docDefaults><w:rPrDefault><w:rPr>` +
  `<w:rFonts w:ascii="Yu Gothic" w:hAnsi="Yu Gothic" w:eastAsia="Yu Gothic" w:cs="Arial"/><w:sz w:val="21"/><w:szCs w:val="21"/>` +
  `<w:lang w:val="en-US" w:eastAsia="ja-JP"/></w:rPr></w:rPrDefault></w:docDefaults>` +
  `<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>` +
  `<w:pPr><w:spacing w:after="140" w:line="340" w:lineRule="auto"/></w:pPr><w:rPr><w:color w:val="263238"/></w:rPr></w:style>` +
  style("Title", "Title", `${rule("bottom", 18, "2F6EBA")}<w:spacing w:after="160" w:line="300" w:lineRule="auto"/>`, font("14284B", 36, true)) +
  style("Meta", "Report Meta", `<w:spacing w:after="320"/>`, font("5B6B82", 18)) +
  style("Heading1", "heading 1", `<w:keepNext/>${rule("left", 36, "2F6EBA")}<w:spacing w:before="360" w:after="140"/><w:outlineLvl w:val="0"/>`, font("1F3864", 28, true)) +
  style("Heading2", "heading 2", `<w:keepNext/><w:spacing w:before="260" w:after="100"/><w:outlineLvl w:val="1"/>`, font("2F6EBA", 22, true)) +
  style("Cell", "Table Cell", `<w:spacing w:before="50" w:after="50" w:line="260" w:lineRule="auto"/>`, font("263238", 18)) +
  style("CellLabel", "Table Label", `<w:spacing w:before="50" w:after="50" w:line="260" w:lineRule="auto"/>`, font("1F3864", 18, true)) +
  `</w:styles>`;

async function render<S extends { id: number }>(
  report: Report, sources: S[], describe: (s: S) => { name: string; rows: string }, intro = "", at?:string,
): Promise<Blob> {
  const byId = new Map(sources.map((s) => [s.id, s] as const));
  const cited = [...new Set(report.sections.flatMap((s) => s.citations))].sort((a, b) => a - b);
  const sections = report.sections.map((s) => {
    const marks = [...new Set(s.citations)].map((id) => `[${id}]`).join("");
    return para("Heading1", run(s.heading)) +
      para("Normal", run(s.text), marks ? run(` ${marks}`, `<w:b/><w:color w:val="2F6EBA"/>`) : "");
  }).join("");
  const appendix = cited.map((id) => {
    const s = byId.get(id);
    if (!s) return para("Heading2", run(`[${id}]`)) + para("Normal", run("出典情報が見つかりません。"));
    const { name, rows } = describe(s);
    return para("Heading2", run(`[${id}] ${name}`)) + table(rows);
  }).join("") || para("Normal", run("引用された出典はありません。"));
  const date = (at?new Date(at):new Date()).toLocaleDateString("ja-JP", { year: "numeric", month: "long", day: "numeric" });
  const documentXml = `${HEAD}<w:document xmlns:w="${W}"><w:body>${para("Title", run(report.title))}` +
    `${para("Meta", run(`${at?"分析日":"作成日"} ${date}　使用モデル ${report.model}`))}${intro && para("Normal", run(intro))}${sections}` +
    `<w:p><w:r><w:br w:type="page"/></w:r></w:p>${para("Heading1", run("出典"))}${appendix}<w:p/>` +
    `<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1304" w:right="1134" w:bottom="1304" w:left="1134" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`;

  const zip = new JSZip();
  zip.file("[Content_Types].xml", `${HEAD}<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="${CT}.document.main+xml"/><Override PartName="/word/styles.xml" ContentType="${CT}.styles+xml"/></Types>`);
  zip.file("_rels/.rels", `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="word/document.xml"/></Relationships>`);
  zip.file("word/document.xml", documentXml);
  zip.file("word/styles.xml", STYLES);
  zip.file("word/_rels/document.xml.rels", `${HEAD}<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/styles" Target="styles.xml"/></Relationships>`);
  return zip.generateAsync({ type: "blob", mimeType: `${CT}.document`, compression: "DEFLATE" });
}

export async function analysisDocx(report: Report, sources: Source[],at?:string): Promise<Blob> {
  const num = (n: number): string => (Number.isFinite(n) ? n.toFixed(4) : "-");
  return render(report, sources, (s) => ({
    name: s.fileName,
    rows: row("ファイル名", s.fileName) + row("ページ", String(s.sourcePageNumber)) + row("項目", s.field) +
      row("抽出テキスト", s.value) + (s.note ? row("補足メモ", s.note) : "") +
      (s.auto?row("確認状態","自動抽出・人の確認なし"):"")+
      row("位置(正規化座標)", `x=${num(s.x)}, y=${num(s.y)}, 幅=${num(s.width)}, 高さ=${num(s.height)}\n※ページ左上を原点とする`) +
      row("ソースハッシュ", s.sourceHash, true),
  }),"",at);
}

export async function experimentDocx(report: Report, sources: ExperimentSource[], analysis?:{at:string;sent:number;total:number}): Promise<Blob> {
  return render(report, sources, (s) => ({
    name: s.field,
    rows: row("項目", s.field) + row("測定結果・メモ", s.value) + row("出典", s.source, true),
  }), "AI の解釈は仮説です。原因を判断する前に、出典と測定条件を確認してください。"+(analysis?`\nAI が分析したのは${analysis.total}件中${analysis.sent}件です。`:""),analysis?.at);
}
