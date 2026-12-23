// O backup visto pelo app. A rotina é o scripts/backup.sh (cron do servidor); aqui o app
// lê o que ela grava em BACKUP_DIR, guarda as opções escolhidas na tela e dispara uma execução.
//
//   BACKUP_DIR/historico.jsonl  uma linha por execução (gravada pelo script)
//   BACKUP_DIR/em-andamento     existe enquanto um backup roda
//   BACKUP_DIR/backup.conf      opções da tela; o script lê e elas valem mais que o env do serviço
import { execFile, spawn } from "node:child_process";
import { closeSync, existsSync, openSync } from "node:fs";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getEnv, smtpConfigured } from "./env.server";
import {
  BACKUP_TIME_DEFAULT, BACKUP_TIME_RE, backupConfigSchema, type BackupConfig, type BackupRun, type BackupStatus,
} from "@/lib/backup";

export const ALREADY_RUNNING = "Já existe um backup em andamento.";
export const SCRIPT_MISSING = "A rotina de backup não está disponível neste servidor.";
export const NO_REMOTE = "Informe e salve o destino na nuvem antes de testar.";

// Um marcador mais velho que isso é de um backup que morreu sem limpar.
const STALE_RUNNING_MS = 6 * 60 * 60 * 1000;
const HISTORY_LIMIT = 30;

/** Mesmo padrão do scripts/backup-env.sh. */
export function backupDir() {
  getEnv(); // em desenvolvimento, é o que carrega o .env
  return process.env["BACKUP_DIR"] || path.join(os.homedir(), "backups", "gestao5s");
}

const scriptPath = () => path.resolve("scripts", "backup.sh");

/** Lê linhas CHAVE=valor como o scripts/backup-env.sh. */
export function parseConf(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trimStart();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    const eq = line.indexOf("=");
    if (eq < 1) continue;
    const key = line.slice(0, eq);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) continue;
    let value = line.slice(eq + 1);
    if (value.length >= 2 && /^(".*"|'.*')$/.test(value)) value = value.slice(1, -1);
    out[key] = value;
  }
  return out;
}

export function formatConf(c: BackupConfig) {
  return [
    '# Gravado pela tela "Backup" do app. Vale mais que o arquivo de configuração do serviço.',
    `BACKUP_REMOTE="${c.remote}"`,
    `BACKUP_KEEP_DAYS=${c.keepDays}`,
    `BACKUP_REMOTE_KEEP_DAYS=${c.remoteKeepDays}`,
    `BACKUP_ALERT_EMAIL="${c.alertEmail}"`,
    `BACKUP_TIME=${c.time}`,
    "",
  ].join("\n");
}

async function readText(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

/** Opções em vigor: as da tela, senão as do ambiente do serviço, senão os padrões do script. */
export async function readConfig(): Promise<BackupConfig> {
  const conf = parseConf(await readText(path.join(backupDir(), "backup.conf")));
  const pick = (key: string) => conf[key] ?? process.env[key] ?? "";
  const days = (key: string, fallback: number) => {
    const n = Number(pick(key));
    return Number.isInteger(n) && n > 0 ? n : fallback;
  };
  return {
    remote: pick("BACKUP_REMOTE").replace(/\/+$/, ""),
    keepDays: days("BACKUP_KEEP_DAYS", 14),
    remoteKeepDays: days("BACKUP_REMOTE_KEEP_DAYS", 90),
    alertEmail: pick("BACKUP_ALERT_EMAIL"),
    time: BACKUP_TIME_RE.test(pick("BACKUP_TIME")) ? pick("BACKUP_TIME") : BACKUP_TIME_DEFAULT,
  };
}

export async function writeConfig(input: BackupConfig) {
  const config = backupConfigSchema.parse(input);
  const dir = backupDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "backup.conf");
  await writeFile(`${file}.tmp`, formatConf(config), { mode: 0o600 });
  await rename(`${file}.tmp`, file);
  return config;
}

function parseRun(line: string): BackupRun | null {
  try {
    const r = JSON.parse(line) as Record<string, unknown>;
    if (typeof r["at"] !== "string" || Number.isNaN(Date.parse(r["at"]))) return null;
    const seconds = Number(r["seconds"]) || 0;
    if (r["ok"] === true) {
      return { at: r["at"], ok: true, file: String(r["file"] ?? ""), bytes: Number(r["bytes"]) || 0, cloud: r["cloud"] === true, seconds };
    }
    return { at: r["at"], ok: false, step: String(r["step"] ?? "desconhecida"), seconds };
  } catch {
    return null;
  }
}

/** Últimas execuções, a mais recente primeiro. */
export async function readHistory(limit = HISTORY_LIMIT): Promise<BackupRun[]> {
  const lines = (await readText(path.join(backupDir(), "historico.jsonl"))).split("\n").filter(Boolean);
  return lines
    .slice(-limit)
    .map(parseRun)
    .filter((r): r is BackupRun => r !== null)
    .reverse();
}

const runningFile = () => path.join(backupDir(), "em-andamento");

export async function readRunning(): Promise<string | null> {
  try {
    const s = await stat(runningFile());
    return Date.now() - s.mtimeMs > STALE_RUNNING_MS ? null : s.mtime.toISOString();
  } catch {
    return null;
  }
}

// O cron chama a cada 10 minutos; meia hora sem sinal = não está agendado (ou parou).
const SCHEDULER_SILENCE_MS = 30 * 60 * 1000;

/** O `backup.sh --agendado` toca o arquivo "agendador" a cada chamada do cron. */
export async function readSchedulerActive(): Promise<boolean> {
  try {
    return Date.now() - (await stat(path.join(backupDir(), "agendador"))).mtimeMs < SCHEDULER_SILENCE_MS;
  } catch {
    return false;
  }
}

export async function getStatus(): Promise<Omit<BackupStatus, "drive">> {
  const [config, history, running, schedulerActive] = await Promise.all([
    readConfig(), readHistory(), readRunning(), readSchedulerActive(),
  ]);
  const now = new Date();
  const serverTime = `${String(now.getHours()).padStart(2, "0")}:${String(now.getMinutes()).padStart(2, "0")}`;
  return {
    config, history, running, schedulerActive, serverTime,
    scriptAvailable: existsSync(scriptPath()), smtpConfigured: smtpConfigured(), dir: backupDir(),
  };
}

/** Dispara o scripts/backup.sh sem esperar o fim; o resultado aparece no histórico. */
export async function startBackup() {
  const script = scriptPath();
  if (!existsSync(script)) throw new Error(SCRIPT_MISSING);
  if (await readRunning()) throw new Error(ALREADY_RUNNING);
  const dir = backupDir();
  await mkdir(dir, { recursive: true, mode: 0o700 });
  // O script regrava o marcador; criar já evita dois cliques seguidos.
  await writeFile(runningFile(), `${new Date().toISOString()}\n`);
  const log = openSync(path.join(dir, "manual.log"), "a", 0o600);
  try {
    await new Promise<void>((resolve, reject) => {
      const child = spawn("bash", [script], { detached: true, stdio: ["ignore", log, log] });
      child.once("spawn", () => resolve());
      child.once("error", (e) => reject(e));
      // Se o script morrer antes de limpar o marcador (ou o bash nem existir), a tela não fica presa.
      const clear = () => void rm(runningFile(), { force: true });
      child.once("exit", clear);
      child.once("error", clear);
      child.unref();
    });
  } catch {
    throw new Error(SCRIPT_MISSING);
  } finally {
    closeSync(log);
  }
}

/** Confere se o servidor alcança a conta da nuvem (lista a raiz do remoto do rclone). */
export async function testRemote(): Promise<{ ok: boolean; message: string }> {
  const { remote } = await readConfig();
  if (!remote) throw new Error(NO_REMOTE);
  const name = remote.slice(0, remote.indexOf(":") + 1);
  return new Promise((resolve) => {
    execFile(
      "rclone",
      ["lsd", "--contimeout", "10s", "--timeout", "15s", "--retries", "1", "--low-level-retries", "1", name],
      { timeout: 30_000 },
      (error, _stdout, stderr) => {
        if (!error) return resolve({ ok: true, message: `O servidor alcança "${name}".` });
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return resolve({ ok: false, message: "O rclone não está instalado no servidor." });
        }
        const detail = stderr.trim().split("\n").pop()?.slice(0, 300) || "sem resposta dentro do tempo limite";
        resolve({ ok: false, message: `Não foi possível acessar "${name}": ${detail}` });
      },
    );
  });
}
