// Tipos e regras do backup usados pela tela e pelo servidor.
// A rotina em si é o scripts/backup.sh; o app só lê o que ela grava e ajusta as opções.
import { z } from "zod";

export const BACKUP_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
export const BACKUP_TIME_DEFAULT = "02:30";

export const backupConfigSchema = z.object({
  // Formato do rclone: <nome do remoto>:<pasta>. Vazio = sem envio para a nuvem.
  remote: z
    .string()
    .trim()
    .max(200)
    .regex(/^([A-Za-z0-9][A-Za-z0-9_.-]*:[^\r\n"'\\]*)?$/, "Use o formato nome-do-remoto:pasta (ex.: gdrive:backups/gestao5s)."),
  keepDays: z.number().int().min(1, "Informe ao menos 1 dia.").max(3650),
  remoteKeepDays: z.number().int().min(1, "Informe ao menos 1 dia.").max(3650),
  alertEmail: z.union([z.literal(""), z.string().trim().email("E-mail de alerta inválido.").max(255)]),
  // Horário do backup diário, no relógio do servidor.
  time: z.string().regex(BACKUP_TIME_RE, "Informe o horário no formato HH:MM."),
});

export type BackupConfig = z.infer<typeof backupConfigSchema>;

/** Uma execução do backup (linha do historico.jsonl). */
export type BackupRun =
  | { at: string; ok: true; file: string; bytes: number; cloud: boolean; seconds: number }
  | { at: string; ok: false; step: string; seconds: number };

/** Nome do remoto do rclone criado pela tela para o Google Drive. */
export const DRIVE_REMOTE = "gestao5s-drive";

export type DriveStatus = {
  /** Há um login do Google gravado e o backup está apontado para ele. */
  connected: boolean;
  folderId: string;
  /** Endereço a cadastrar na credencial do Google ("URIs de redirecionamento autorizados"). */
  redirectUri: string;
  /** false quando o endereço público não é https com domínio: o Google recusa o retorno. */
  redirectAllowed: boolean;
  /** O servidor já tem a credencial do Google (do ambiente ou de uma conexão anterior): a tela não precisa pedir. */
  hasCredential: boolean;
};

export const driveConnectSchema = z
  .object({
    folder: z.string().trim().min(1, "Cole o link da pasta do Google Drive.").max(500),
    // Os dois vazios = usar a credencial que o servidor já tem.
    clientId: z.string().trim().max(300).default(""),
    clientSecret: z.string().trim().max(300).default(""),
  })
  .refine((d) => !d.clientSecret || d.clientId, { message: "Informe o ID do cliente.", path: ["clientId"] })
  .refine((d) => !d.clientId || d.clientSecret, { message: "Informe a chave secreta do cliente.", path: ["clientSecret"] });

export type BackupStatus = {
  config: BackupConfig;
  drive: DriveStatus;
  /** Mais recente primeiro. */
  history: BackupRun[];
  /** Início do backup em andamento, ou null. */
  running: string | null;
  /** false quando o scripts/backup.sh não está na pasta do servidor (o botão não funciona). */
  scriptAvailable: boolean;
  /** O cron do servidor chamou o `backup.sh --agendado` nos últimos 30 minutos? */
  schedulerActive: boolean;
  /** Hora atual no relógio do servidor (HH:MM), a referência do horário agendado. */
  serverTime: string;
  /** O SMTP está configurado? Sem ele o e-mail de alerta não sai. */
  smtpConfigured: boolean;
  dir: string;
};

/** Acima disso sem backup concluído, a tela avisa: a rotina é diária. */
export const BACKUP_LATE_HOURS = 36;

export type BackupHealth =
  | { level: "never" }
  | { level: "ok" | "late"; last: Extract<BackupRun, { ok: true }> }
  | { level: "failed"; failure: Extract<BackupRun, { ok: false }>; last: Extract<BackupRun, { ok: true }> | null };

/** Situação a partir do histórico (mais recente primeiro). */
export function backupHealth(history: BackupRun[], now = Date.now()): BackupHealth {
  const newest = history[0];
  if (!newest) return { level: "never" };
  const last = history.find((r): r is Extract<BackupRun, { ok: true }> => r.ok) ?? null;
  if (!newest.ok) return { level: "failed", failure: newest, last };
  const hours = (now - new Date(newest.at).getTime()) / 3_600_000;
  return { level: hours > BACKUP_LATE_HOURS ? "late" : "ok", last: newest };
}

export function formatBytes(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let n = bytes;
  let i = 0;
  while (n >= 1024 && i < units.length - 1) {
    n /= 1024;
    i++;
  }
  return `${new Intl.NumberFormat("pt-BR", { maximumFractionDigits: n >= 10 || i === 0 ? 0 : 1 }).format(n)} ${units[i]}`;
}

export function formatDuration(seconds: number) {
  if (seconds < 60) return `${seconds} s`;
  const m = Math.floor(seconds / 60);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}
