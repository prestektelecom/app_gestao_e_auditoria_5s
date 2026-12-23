import { useEffect, useState } from "react";
import { createFileRoute } from "@tanstack/react-router";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, CheckCircle2, CloudOff, DatabaseBackup, Loader2, XCircle } from "lucide-react";
import { toast } from "sonner";
import { connectGoogleDrive, getBackupStatus, runBackupNow, saveBackupConfig, testBackupRemote } from "@/lib/backup.functions";
import { backupConfigSchema, backupHealth, driveConnectSchema, formatBytes, formatDuration, type BackupStatus } from "@/lib/backup";
import { useAuth } from "@/lib/auth";
import { can } from "@/lib/permissions";
import { formatDateTime, friendlyError } from "@/lib/format";
import { EmptyState, LoadingBlock, PageHeader, Panel, Restricted } from "@/components/app/kit";
import { Field } from "@/components/app/unit-sector-forms";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

export const Route = createFileRoute("/_authenticated/backup")({
  head: () => ({
    meta: [
      { title: "Backup — Prestek 5S" },
      { name: "description", content: "Situação, histórico e configuração da cópia de segurança." },
    ],
  }),
  component: BackupPage,
});

type Form = { remote: string; keepDays: string; remoteKeepDays: string; alertEmail: string; time: string };

function BackupPage() {
  const { role } = useAuth();
  const allowed = can(role, "backup.manage");
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ["backup-status"],
    queryFn: () => getBackupStatus(),
    enabled: allowed,
    // Enquanto um backup roda, a tela se atualiza sozinha.
    refetchInterval: (q) => (q.state.data?.running ? 3000 : false),
  });
  const [form, setForm] = useState<Form | null>(null);
  const [busy, setBusy] = useState<"save" | "run" | "test" | null>(null);
  const config = data?.config;
  // Depende dos valores, não do objeto: a atualização automática não apaga o que está sendo digitado.
  useEffect(() => {
    if (config) {
      setForm({
        remote: config.remote,
        keepDays: String(config.keepDays),
        remoteKeepDays: String(config.remoteKeepDays),
        alertEmail: config.alertEmail,
        time: config.time,
      });
    }
  }, [config?.remote, config?.keepDays, config?.remoteKeepDays, config?.alertEmail, config?.time]);

  if (!allowed) return <Restricted />;
  if (error) return <Panel><EmptyState title="Não foi possível carregar o backup" description={friendlyError(error)} /></Panel>;
  if (isLoading || !data || !form) return <Panel><LoadingBlock /></Panel>;

  const refresh = () => qc.invalidateQueries({ queryKey: ["backup-status"] });
  const dirty =
    form.remote.trim() !== data.config.remote || form.alertEmail.trim() !== data.config.alertEmail || form.time !== data.config.time ||
    form.keepDays !== String(data.config.keepDays) || form.remoteKeepDays !== String(data.config.remoteKeepDays);

  async function save() {
    const parsed = backupConfigSchema.safeParse({
      remote: form!.remote,
      keepDays: Number(form!.keepDays),
      remoteKeepDays: Number(form!.remoteKeepDays),
      alertEmail: form!.alertEmail,
      time: form!.time,
    });
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Verifique os campos.");
    setBusy("save");
    try {
      await saveBackupConfig({ data: parsed.data });
      toast.success("Configuração salva. Vale a partir do próximo backup.");
      await refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  }

  async function run() {
    setBusy("run");
    try {
      await runBackupNow();
      toast.success("Backup iniciado. O resultado aparece no histórico.");
      await refresh();
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  }

  async function test() {
    setBusy("test");
    try {
      const r = await testBackupRemote();
      if (r.ok) toast.success(r.message);
      else toast.error(r.message);
    } catch (e) {
      toast.error(friendlyError(e));
    } finally {
      setBusy(null);
    }
  }

  const running = Boolean(data.running);
  return (
    <>
      <PageHeader
        title="Backup"
        subtitle="Cópia de segurança dos dados"
        actions={
          <Button onClick={run} disabled={running || busy === "run" || !data.scriptAvailable}>
            {running || busy === "run" ? <Loader2 className="size-4 animate-spin" /> : <DatabaseBackup className="size-4" />}
            {running ? "Backup em andamento" : "Fazer backup agora"}
          </Button>
        }
      />

      <Panel label="a" title="Situação" tape>
        <Health status={data} />
      </Panel>

      <Panel label="b" title="Google Drive"
        aside={data.drive.connected ? <span className="text-xs font-medium text-success">Conectado</span> : undefined}>
        <DriveConnect drive={data.drive} />
      </Panel>

      <Panel label="c" title="Configuração">
        <div className="grid gap-4 lg:grid-cols-2">
          <Field label="Horário do backup diário" htmlFor="backup-time">
            <Input id="backup-time" type="time" className="w-40" value={form.time}
              onChange={(e) => setForm({ ...form, time: e.target.value })} />
            <p className="text-xs text-muted-foreground">
              No relógio do servidor, que agora marca {data.serverTime}. Começa até 10 minutos depois do horário.
            </p>
          </Field>
          <Field label="Destino na nuvem (remoto do rclone : pasta)" htmlFor="backup-remote">
            <Input id="backup-remote" placeholder="gdrive:backups/gestao5s" value={form.remote}
              onChange={(e) => setForm({ ...form, remote: e.target.value })} />
          </Field>
          <Field label="E-mail avisado quando o backup falha" htmlFor="backup-email">
            <Input id="backup-email" type="email" placeholder="ti@empresa.com.br" value={form.alertEmail}
              onChange={(e) => setForm({ ...form, alertEmail: e.target.value })} />
          </Field>
          <Field label="Dias que o backup do banco fica na nuvem" htmlFor="backup-remote-days">
            <Input id="backup-remote-days" type="number" min={1} max={3650} step={1} value={form.remoteKeepDays}
              onChange={(e) => setForm({ ...form, remoteKeepDays: e.target.value })} />
          </Field>
          <Field label="Dias que o backup do banco fica no servidor" htmlFor="backup-days">
            <Input id="backup-days" type="number" min={1} max={3650} step={1} value={form.keepDays}
              onChange={(e) => setForm({ ...form, keepDays: e.target.value })} />
          </Field>
        </div>
        <div className="mt-4 flex flex-wrap gap-2">
          <Button onClick={save} disabled={!dirty || busy === "save"}>
            {busy === "save" && <Loader2 className="size-4 animate-spin" />} Salvar
          </Button>
          <Button variant="outline" onClick={test} disabled={dirty || !data.config.remote || busy === "test"}>
            {busy === "test" && <Loader2 className="size-4 animate-spin" />} Testar acesso à nuvem
          </Button>
        </div>
        <ul className="mt-4 grid gap-1 text-sm text-muted-foreground">
          <li>O destino é preenchido sozinho ao conectar o Google Drive acima. Outra nuvem é autorizada no servidor com <code>rclone config</code>, e aqui entra o nome dado a ela e a pasta.</li>
          <li>Se o servidor estiver desligado no horário, o backup do dia roda assim que ele voltar.</li>
          <li>As fotos enviadas para a nuvem nunca são apagadas de lá. Os prazos acima valem para as cópias do banco.</li>
          {form.alertEmail.trim() && !data.smtpConfigured && (
            <li className="text-destructive">O envio de e-mail (SMTP) não está configurado neste servidor: o alerta não será enviado.</li>
          )}
        </ul>
      </Panel>

      <Panel label="d" title="Histórico" aside={<span className="text-xs text-muted-foreground">últimas {data.history.length} execuções</span>}>
        {data.history.length === 0 ? (
          <EmptyState compact title="Nenhum backup registrado" description="A primeira execução aparece aqui." />
        ) : (
          <div className="-mx-5 overflow-x-auto sm:-mx-6">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="eyebrow pl-6">Quando</TableHead>
                  <TableHead className="eyebrow">Resultado</TableHead>
                  <TableHead className="eyebrow">Tamanho do banco</TableHead>
                  <TableHead className="eyebrow">Nuvem</TableHead>
                  <TableHead className="eyebrow pr-6 text-right">Duração</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.history.map((r) => (
                  <TableRow key={r.at}>
                    <TableCell className="pl-6 font-medium">{formatDateTime(r.at)}</TableCell>
                    <TableCell>
                      {r.ok
                        ? <span className="text-success">Concluído</span>
                        : <span className="text-destructive">Falhou ao {r.step}</span>}
                    </TableCell>
                    <TableCell className="text-muted-foreground">{r.ok ? formatBytes(r.bytes) : "—"}</TableCell>
                    <TableCell className="text-muted-foreground">{r.ok ? (r.cloud ? "Enviado" : "Não enviado") : "—"}</TableCell>
                    <TableCell className="pr-6 text-right text-muted-foreground">{formatDuration(r.seconds)}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
        )}
      </Panel>
    </>
  );
}

// Resultado do retorno do Google (/api/backup/google/callback -> /backup?drive=...).
const DRIVE_RESULT: Record<string, string> = {
  negado: "O acesso ao Google Drive não foi autorizado.",
  expirado: "O pedido de conexão venceu ou não é deste usuário. Clique em conectar de novo.",
  "sem-token": "O Google não entregou a autorização permanente. Remova o acesso do app em myaccount.google.com/permissions e conecte de novo.",
  pasta: "A conta que fez o login não enxerga essa pasta, ou o link não é de uma pasta.",
  "sem-permissao": "A conta que fez o login não pode gravar nessa pasta. Peça permissão de editor.",
  falha: "O Google recusou a credencial. Confira o ID do cliente, a chave secreta e o endereço de redirecionamento.",
};

function DriveConnect({ drive }: { drive: BackupStatus["drive"] }) {
  const qc = useQueryClient();
  const [folder, setFolder] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busy, setBusy] = useState(false);
  // Com a credencial já guardada no servidor, os campos só aparecem se o usuário quiser trocá-la.
  const [replaceCredential, setReplaceCredential] = useState(false);
  const askCredential = !drive.hasCredential || replaceCredential;

  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get("drive");
    if (!result) return;
    url.searchParams.delete("drive");
    window.history.replaceState(null, "", url);
    if (result === "ok") {
      toast.success("Google Drive conectado. Use \"Fazer backup agora\" para o primeiro envio.");
      qc.invalidateQueries({ queryKey: ["backup-status"] });
    } else {
      toast.error(DRIVE_RESULT[result] ?? "Não foi possível conectar o Google Drive.", { duration: 15000 });
    }
  }, [qc]);

  async function connect() {
    const parsed = driveConnectSchema.safeParse(askCredential ? { folder, clientId, clientSecret } : { folder });
    if (!parsed.success) return toast.error(parsed.error.issues[0]?.message ?? "Verifique os campos.");
    if (askCredential && !parsed.data.clientId) return toast.error("Informe o ID do cliente e a chave secreta.");
    setBusy(true);
    try {
      const { url } = await connectGoogleDrive({ data: parsed.data });
      // Sai do app para o login do Google, que devolve o navegador para esta tela.
      window.location.href = url;
    } catch (e) {
      toast.error(friendlyError(e));
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-4">
      {drive.connected && (
        <p className="text-sm text-muted-foreground">
          O backup é enviado para a pasta <code>{drive.folderId}</code>, dentro de <code>gestao5s</code>. Para trocar de pasta ou de conta, preencha de novo e conecte.
        </p>
      )}
      <Field label="Link da pasta do Google Drive" htmlFor="drive-folder">
        <Input id="drive-folder" placeholder="https://drive.google.com/drive/folders/..." value={folder} onChange={(e) => setFolder(e.target.value)} />
      </Field>
      {askCredential ? (
        <div className="grid gap-4 lg:grid-cols-2">
          <Field label="ID do cliente" htmlFor="drive-client-id">
            <Input id="drive-client-id" placeholder="....apps.googleusercontent.com" autoComplete="off" value={clientId} onChange={(e) => setClientId(e.target.value)} />
          </Field>
          <Field label="Chave secreta do cliente" htmlFor="drive-client-secret">
            <Input id="drive-client-secret" type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
          </Field>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          A credencial do Google já está guardada no servidor.{" "}
          <button type="button" className="underline underline-offset-2 hover:text-foreground" onClick={() => setReplaceCredential(true)}>
            Usar outra credencial
          </button>
        </p>
      )}
      <div>
        <Button onClick={connect} disabled={busy || !drive.redirectAllowed}>
          {busy && <Loader2 className="size-4 animate-spin" />} Conectar ao Google Drive
        </Button>
      </div>
      <ul className="grid gap-1 text-sm text-muted-foreground">
        {askCredential && (
          <li>
            O ID e a chave vêm de uma credencial criada no console do Google (console.cloud.google.com), do tipo
            "Aplicativo da Web", com a Google Drive API ativada. Só são pedidos na primeira conexão.
          </li>
        )}
        <li>
          Na credencial do Google, cadastre em "URIs de redirecionamento autorizados" exatamente: <code className="break-all">{drive.redirectUri}</code>
        </li>
        <li>Ao conectar, o Google pede o login: entre com a conta que tem permissão de editor na pasta.</li>
        {!drive.redirectAllowed && (
          <li className="text-destructive">
            O endereço público deste servidor não é https com domínio, e o Google recusa o retorno do login. Ajuste o PUBLIC_ORIGIN antes de conectar.
          </li>
        )}
      </ul>
    </div>
  );
}

function Health({ status }: { status: BackupStatus }) {
  const h = backupHealth(status.history);
  const last = h.level === "never" ? null : h.last;
  const lastText = last
    ? `Último backup concluído: ${formatDateTime(last.at)} (${formatBytes(last.bytes)}${last.cloud ? ", enviado para a nuvem" : ", só no servidor"}).`
    : "Ainda não há nenhum backup concluído.";

  let icon = <CheckCircle2 className="size-6 text-success" />;
  let title = "Em dia";
  let detail = lastText;
  if (h.level === "never") {
    icon = <AlertTriangle className="size-6 text-destructive" />;
    title = "Nenhum backup feito ainda";
    detail = "Use o botão \"Fazer backup agora\" para fazer o primeiro.";
  } else if (h.level === "late") {
    icon = <AlertTriangle className="size-6 text-destructive" />;
    title = "Atrasado";
    detail = `${lastText} O backup diário não está acontecendo.`;
  } else if (h.level === "failed") {
    icon = <XCircle className="size-6 text-destructive" />;
    title = `O último backup falhou ao ${h.failure.step}`;
    detail = `Tentativa de ${formatDateTime(h.failure.at)}. ${lastText}`;
  }

  return (
    <div className="grid gap-4">
      <div className="flex items-start gap-3">
        {status.running ? <Loader2 className="size-6 animate-spin text-muted-foreground" /> : icon}
        <div>
          <p className="font-display text-lg font-semibold">{status.running ? "Backup em andamento" : title}</p>
          <p className="mt-1 text-sm text-muted-foreground text-pretty">
            {status.running ? `Iniciado em ${formatDateTime(status.running)}. ${lastText}` : detail}
          </p>
        </div>
      </div>
      {status.schedulerActive ? (
        <p className="text-sm text-muted-foreground">Backup automático ligado: todo dia às {status.config.time}.</p>
      ) : (
        <div className="flex items-start gap-3 rounded-md bg-destructive/5 px-4 py-3 text-sm">
          <AlertTriangle className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p>
            Backup automático desligado: o agendador do servidor não está chamando a rotina, então o horário
            configurado não tem efeito. Crie a linha do cron descrita no README, seção "Backup".
          </p>
        </div>
      )}
      {!status.config.remote && (
        <div className="flex items-start gap-3 rounded-md bg-destructive/5 px-4 py-3 text-sm">
          <CloudOff className="mt-0.5 size-4 shrink-0 text-destructive" />
          <p>
            Sem destino na nuvem. A cópia do banco fica só neste servidor e as fotos não são copiadas:
            se o servidor for perdido, o backup vai junto.
          </p>
        </div>
      )}
      {!status.scriptAvailable && (
        <p className="text-sm text-destructive">A rotina de backup (scripts/backup.sh) não foi encontrada na pasta do servidor.</p>
      )}
      <p className="text-xs text-muted-foreground">Cópias do banco neste servidor: <code>{status.dir}</code></p>
    </div>
  );
}
