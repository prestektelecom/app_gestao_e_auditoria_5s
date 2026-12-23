// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { backupConfigSchema, backupHealth, formatBytes, formatDuration, type BackupRun } from "@/lib/backup";

const dir = await mkdtemp(path.join(tmpdir(), "backup-"));
vi.mock("./env.server", () => ({ getEnv: () => ({}), smtpConfigured: () => false }));

const backup = await import("./backup.server");
const KEYS = ["BACKUP_DIR", "BACKUP_TIME", "BACKUP_REMOTE", "BACKUP_KEEP_DAYS", "BACKUP_REMOTE_KEEP_DAYS", "BACKUP_ALERT_EMAIL"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

beforeEach(async () => {
  for (const k of KEYS) delete process.env[k];
  process.env["BACKUP_DIR"] = dir;
  await Promise.all(["backup.conf", "historico.jsonl", "em-andamento", "agendador"].map((f) => rm(path.join(dir, f), { force: true })));
});

afterAll(async () => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await rm(dir, { recursive: true, force: true });
});

describe("opções do backup", () => {
  it("sem nada definido, usa os padrões do script", async () => {
    expect(await backup.readConfig()).toEqual({ remote: "", keepDays: 14, remoteKeepDays: 90, alertEmail: "", time: "02:30" });
  });

  it("lê do ambiente do serviço quando a tela ainda não salvou nada", async () => {
    process.env["BACKUP_REMOTE"] = "gdrive:backups/gestao5s/";
    process.env["BACKUP_KEEP_DAYS"] = "7";
    expect(await backup.readConfig()).toMatchObject({ remote: "gdrive:backups/gestao5s", keepDays: 7, remoteKeepDays: 90 });
  });

  it("o que a tela salva vale mais que o ambiente, inclusive o destino vazio", async () => {
    process.env["BACKUP_REMOTE"] = "gdrive:antigo";
    process.env["BACKUP_ALERT_EMAIL"] = "antigo@empresa.com";
    await backup.writeConfig({ remote: "", keepDays: 30, remoteKeepDays: 365, alertEmail: "ti@empresa.com", time: "23:15" });
    expect(await backup.readConfig()).toEqual({ remote: "", keepDays: 30, remoteKeepDays: 365, alertEmail: "ti@empresa.com", time: "23:15" });
  });

  it("grava no formato que o scripts/backup-env.sh lê", async () => {
    await backup.writeConfig({ remote: "s3:meu bucket/5s", keepDays: 14, remoteKeepDays: 90, alertEmail: "", time: "02:30" });
    const text = await readFile(path.join(dir, "backup.conf"), "utf8");
    expect(text).toContain('BACKUP_REMOTE="s3:meu bucket/5s"\n');
    expect(text).toContain("BACKUP_KEEP_DAYS=14\n");
    expect(backup.parseConf(text)).toEqual({
      BACKUP_REMOTE: "s3:meu bucket/5s", BACKUP_KEEP_DAYS: "14", BACKUP_REMOTE_KEEP_DAYS: "90", BACKUP_ALERT_EMAIL: "", BACKUP_TIME: "02:30",
    });
  });

  it("parseConf ignora comentários, linhas sem '=' e chaves inválidas", () => {
    expect(backup.parseConf("# c\r\n; d\r\nsolto\r\n1X=a\r\nA B=c\r\n  OK='v'\r\nURL=a=b\r\n")).toEqual({ OK: "v", URL: "a=b" });
  });

  it.each([
    ["-flag:x"], ["--config=/etc/x:y"], ["semdoispontos"], ['gdrive:a"b'], ["gdrive:a\nb"], ["gdrive:a'b"], ["gdrive:a\\b"],
  ])("recusa o destino %j", (remote) => {
    expect(backupConfigSchema.safeParse({ remote, keepDays: 14, remoteKeepDays: 90, alertEmail: "", time: "02:30" }).success).toBe(false);
  });

  it.each([[""], ["gdrive:"], ["gdrive:backups/gestao5s"], ["s3-prod:bucket/pasta com espaço"]])("aceita o destino %j", (remote) => {
    expect(backupConfigSchema.safeParse({ remote, keepDays: 14, remoteKeepDays: 90, alertEmail: "", time: "02:30" }).success).toBe(true);
  });

  it("recusa prazos e e-mail inválidos", () => {
    const base = { remote: "", keepDays: 14, remoteKeepDays: 90, alertEmail: "", time: "02:30" };
    expect(backupConfigSchema.safeParse({ ...base, keepDays: 0 }).success).toBe(false);
    expect(backupConfigSchema.safeParse({ ...base, remoteKeepDays: 1.5 }).success).toBe(false);
    expect(backupConfigSchema.safeParse({ ...base, alertEmail: "nao-e-email" }).success).toBe(false);
    expect(backupConfigSchema.safeParse({ ...base, alertEmail: 'a"b@x.com' }).success).toBe(false);
  });
});

describe("horário e agendador", () => {
  const base = { remote: "", keepDays: 14, remoteKeepDays: 90, alertEmail: "" };

  it.each([["00:00"], ["02:30"], ["19:05"], ["23:59"]])("aceita o horário %j", (time) => {
    expect(backupConfigSchema.safeParse({ ...base, time }).success).toBe(true);
  });

  it.each([[""], ["24:00"], ["2:30"], ["12:60"], ["12:30:00"], ["02:30\nX=1"]])("recusa o horário %j", (time) => {
    expect(backupConfigSchema.safeParse({ ...base, time }).success).toBe(false);
  });

  it("horário inválido no ambiente cai no padrão", async () => {
    process.env["BACKUP_TIME"] = "25:99";
    expect((await backup.readConfig()).time).toBe("02:30");
    process.env["BACKUP_TIME"] = "21:45";
    expect((await backup.readConfig()).time).toBe("21:45");
  });

  it("agendador ativo só com sinal do cron nos últimos 30 minutos", async () => {
    const file = path.join(dir, "agendador");
    expect(await backup.readSchedulerActive()).toBe(false);
    await writeFile(file, "");
    expect(await backup.readSchedulerActive()).toBe(true);
    const old = new Date(Date.now() - 31 * 60 * 1000);
    await utimes(file, old, old);
    expect(await backup.readSchedulerActive()).toBe(false);
  });

  it("a situação traz o horário do servidor em HH:MM", async () => {
    expect((await backup.getStatus()).serverTime).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
  });
});

describe("histórico e andamento", () => {
  // Linhas no formato exato que o scripts/backup.sh grava.
  const OK = '{"at":"2026-12-01T02:30:07-03:00","ok":true,"file":"gestao5s-2026-12-01_023000.dump","bytes":1048576,"cloud":true,"seconds":7}';
  const FAIL = '{"at":"2026-12-02T02:30:02-03:00","ok":false,"step":"copiar o banco (pg_dump)","seconds":2}';

  it("sem arquivo, o histórico é vazio", async () => {
    expect(await backup.readHistory()).toEqual([]);
  });

  it("devolve o mais recente primeiro e pula linhas estragadas", async () => {
    await writeFile(path.join(dir, "historico.jsonl"), `${OK}\nlixo\n{"ok":true}\n${FAIL}\n`);
    expect(await backup.readHistory()).toEqual([
      { at: "2026-12-02T02:30:02-03:00", ok: false, step: "copiar o banco (pg_dump)", seconds: 2 },
      { at: "2026-12-01T02:30:07-03:00", ok: true, file: "gestao5s-2026-12-01_023000.dump", bytes: 1048576, cloud: true, seconds: 7 },
    ]);
  });

  it("respeita o limite", async () => {
    await writeFile(path.join(dir, "historico.jsonl"), `${OK}\n${OK}\n${FAIL}\n`);
    expect(await backup.readHistory(1)).toHaveLength(1);
    expect((await backup.readHistory(1))[0]?.ok).toBe(false);
  });

  it("marcador recente = em andamento; marcador velho é ignorado", async () => {
    const file = path.join(dir, "em-andamento");
    expect(await backup.readRunning()).toBeNull();
    await writeFile(file, "x");
    expect(await backup.readRunning()).not.toBeNull();
    const old = new Date(Date.now() - 7 * 60 * 60 * 1000);
    await utimes(file, old, old);
    expect(await backup.readRunning()).toBeNull();
  });

  it("não inicia outro backup com um em andamento", async () => {
    await writeFile(path.join(dir, "em-andamento"), "x");
    await expect(backup.startBackup()).rejects.toThrow(backup.ALREADY_RUNNING);
  });

  it("testar a nuvem sem destino salvo dá erro claro", async () => {
    await expect(backup.testRemote()).rejects.toThrow(backup.NO_REMOTE);
  });
});

describe("situação", () => {
  const now = Date.parse("2026-12-02T12:00:00Z");
  const ok = (at: string): BackupRun => ({ at, ok: true, file: "f.dump", bytes: 1, cloud: true, seconds: 1 });
  const fail = (at: string): BackupRun => ({ at, ok: false, step: "enviar o banco para a nuvem", seconds: 1 });

  it("sem histórico: nunca feito", () => {
    expect(backupHealth([], now)).toEqual({ level: "never" });
  });

  it("concluído há menos de 36 h: em dia", () => {
    expect(backupHealth([ok("2026-12-02T05:30:00Z")], now).level).toBe("ok");
  });

  it("concluído há mais de 36 h: atrasado", () => {
    expect(backupHealth([ok("2026-11-30T05:30:00Z")], now).level).toBe("late");
  });

  it("a última tentativa falhou: mostra a falha e o último que deu certo", () => {
    const h = backupHealth([fail("2026-12-02T05:30:00Z"), ok("2026-12-01T05:30:00Z")], now);
    expect(h).toMatchObject({ level: "failed", failure: { step: "enviar o banco para a nuvem" }, last: { at: "2026-12-01T05:30:00Z" } });
  });

  it("falhou e nunca deu certo", () => {
    expect(backupHealth([fail("2026-12-02T05:30:00Z")], now)).toMatchObject({ level: "failed", last: null });
  });

  it("formata tamanho e duração", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1536)).toBe("1,5 KB");
    expect(formatBytes(25 * 1024 * 1024)).toBe("25 MB");
    expect(formatDuration(45)).toBe("45 s");
    expect(formatDuration(125)).toBe("2 min");
    expect(formatDuration(3725)).toBe("1 h 2 min");
  });
});
