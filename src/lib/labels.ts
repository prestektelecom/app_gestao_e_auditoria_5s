// Gerador de etiquetas para imprimir em A4 e colar (organização de armários, caixas, prateleiras…).
// O mesmo HTML alimenta a pré-visualização (iframe) e a impressão, então o que se vê é o que sai.

export type LabelOptions = {
  labels: string[];
  cols: number;
  heightMm: number;
  fontPt: number;
  showLogo: boolean;
  logoUrl: string;
};

export const LABEL_PRESETS = [
  "ÁUDIO E TELEFONIA",
  "MATERIAL DE ESCRITÓRIO",
  "TECLADOS E MOUSES",
  "CABOS E PATCH CORDS",
  "OBJETOS PESSOAIS",
  "NOTEBOOK",
];

export const DEFAULT_LABEL_OPTIONS = { cols: 2, heightMm: 25, fontPt: 14, showLogo: true };

// A4 com margem de 10 mm: área útil de 190 × 277 mm.
export const A4_USABLE = { w: 190, h: 277 };
const GAP_MM = 6;

export function parseLabels(text: string): string[] {
  return text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
}

/** Quantas etiquetas cabem numa folha A4 com essas medidas. */
export function labelsPerPage(cols: number, heightMm: number): number {
  const rows = Math.max(1, Math.floor((A4_USABLE.h + GAP_MM) / (heightMm + GAP_MM)));
  return rows * Math.max(1, cols);
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]!));

export function buildLabelsHtml(o: LabelOptions): string {
  const cols = Math.min(4, Math.max(1, Math.round(o.cols)));
  const cells = o.labels.map((t) =>
    `<div class="label">${o.showLogo && o.logoUrl ? `<img src="${esc(o.logoUrl)}" alt="">` : ""}<span>${esc(t)}</span></div>`,
  ).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Etiquetas</title><style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; }
    .grid { display: grid; grid-template-columns: repeat(${cols}, 1fr); gap: ${GAP_MM}mm; }
    .label { height: ${o.heightMm}mm; border: 0.35mm solid #000; display: flex; align-items: center; gap: 4mm; padding: 2mm 4mm; break-inside: avoid; overflow: hidden; }
    .label img { height: 78%; max-width: 32%; object-fit: contain; flex: none; }
    .label span { flex: 1; text-align: center; font-weight: 700; font-size: ${o.fontPt}pt; line-height: 1.15; text-transform: uppercase; overflow-wrap: anywhere; }
    @media screen { body { padding: 10mm; width: 210mm; } }
  </style></head><body><div class="grid">${cells}</div></body></html>`;
}
