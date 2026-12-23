import { useMemo, useRef, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { Printer, Plus } from "lucide-react";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { PageHeader, Panel, Restricted } from "@/components/app/kit";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import logoPrestek from "@/assets/logo-prestek.png";
import {
  DEFAULT_LABEL_OPTIONS, LABEL_PRESETS, buildLabelsHtml, labelsPerPage, parseLabels,
} from "@/lib/labels";

export const Route = createFileRoute("/_authenticated/etiquetas")({
  head: () => ({
    meta: [
      { title: "Etiquetas — Prestek 5S" },
      { name: "description", content: "Crie e imprima etiquetas em folha A4 para identificar armários, caixas e prateleiras." },
    ],
  }),
  component: Page,
});

function Page() {
  const { role } = useAuth();
  const [text, setText] = useState(LABEL_PRESETS.join("\n"));
  const [cols, setCols] = useState(DEFAULT_LABEL_OPTIONS.cols);
  const [heightMm, setHeightMm] = useState(DEFAULT_LABEL_OPTIONS.heightMm);
  const [fontPt, setFontPt] = useState(DEFAULT_LABEL_OPTIONS.fontPt);
  const [showLogo, setShowLogo] = useState(DEFAULT_LABEL_OPTIONS.showLogo);
  const frame = useRef<HTMLIFrameElement>(null);

  const labels = useMemo(() => parseLabels(text), [text]);
  const html = useMemo(() => buildLabelsHtml({
    labels, cols, heightMm, fontPt, showLogo,
    logoUrl: typeof window === "undefined" ? "" : new URL(logoPrestek, window.location.origin).href,
  }), [labels, cols, heightMm, fontPt, showLogo]);

  if (!can(role, "labels.manage")) return <Restricted />;

  const perPage = labelsPerPage(cols, heightMm);
  const pages = Math.max(1, Math.ceil(labels.length / perPage));
  const addPreset = (p: string) => setText((t) => (parseLabels(t).includes(p) ? t : `${t.trimEnd()}${t.trim() ? "\n" : ""}${p}`));
  const num = (set: (n: number) => void, min: number, max: number) => (e: React.ChangeEvent<HTMLInputElement>) =>
    set(Math.min(max, Math.max(min, Number(e.target.value) || min)));

  return (
    <div className="space-y-6">
      <PageHeader
        title="Etiquetas"
        subtitle="Cadastros"
        actions={<Button onClick={() => frame.current?.contentWindow?.print()} disabled={!labels.length}><Printer className="size-4" /> Imprimir</Button>}
      />
      <div className="grid gap-6 lg:grid-cols-[360px_1fr]">
        <Panel title="Conteúdo" className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="etq-text">Uma etiqueta por linha</Label>
            <Textarea id="etq-text" rows={9} value={text} onChange={(e) => setText(e.target.value)} placeholder="Ex.: CABOS E PATCH CORDS" />
            <p className="text-xs text-muted-foreground">{labels.length} etiqueta(s) · {pages} folha(s) A4 · {perPage} por folha</p>
          </div>
          <div className="space-y-2">
            <Label>Sugestões</Label>
            <div className="flex flex-wrap gap-1.5">
              {LABEL_PRESETS.map((p) => (
                <Button key={p} type="button" variant="outline" size="sm" onClick={() => addPreset(p)}><Plus className="size-3" /> {p}</Button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5"><Label htmlFor="etq-cols">Colunas</Label><Input id="etq-cols" type="number" min={1} max={4} value={cols} onChange={num(setCols, 1, 4)} /></div>
            <div className="space-y-1.5"><Label htmlFor="etq-h">Altura (mm)</Label><Input id="etq-h" type="number" min={15} max={120} value={heightMm} onChange={num(setHeightMm, 15, 120)} /></div>
            <div className="space-y-1.5"><Label htmlFor="etq-f">Fonte (pt)</Label><Input id="etq-f" type="number" min={8} max={60} value={fontPt} onChange={num(setFontPt, 8, 60)} /></div>
          </div>
          <div className="flex items-center gap-2"><Switch id="etq-logo" checked={showLogo} onCheckedChange={setShowLogo} /><Label htmlFor="etq-logo">Mostrar logo Prestek</Label></div>
        </Panel>
        <Panel title="Pré-visualização (A4)">
          <div className="overflow-auto rounded-md border bg-muted/40 p-3">
            <iframe ref={frame} title="Pré-visualização das etiquetas" srcDoc={html} className="mx-auto block h-[1000px] w-[794px] bg-white shadow" />
          </div>
        </Panel>
      </div>
    </div>
  );
}
