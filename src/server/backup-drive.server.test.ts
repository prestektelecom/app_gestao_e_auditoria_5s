// @vitest-environment node
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const dir = await mkdtemp(path.join(tmpdir(), "backup-drive-"));
const env = { PUBLIC_ORIGIN: "https://5s.exemplo.com.br" };
vi.mock("./env.server", () => ({ getEnv: () => env, smtpConfigured: () => false }));

const drive = await import("./backup-drive.server");
const backup = await import("./backup.server");
const KEYS = ["BACKUP_DIR", "RCLONE_CONFIG", "BACKUP_REMOTE", "GOOGLE_OAUTH_CLIENT_ID", "GOOGLE_OAUTH_CLIENT_SECRET"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const conf = path.join(dir, "rclone.conf");
const pendingFile = path.join(dir, "google-pendente.json");

const FOLDER = "1TnsLqtdoU34JYBALhbyAFaVxT0KWWLLq";
const input = { folder: `https://drive.google.com/drive/u/1/folders/${FOLDER}`, clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-segredo123" };

beforeEach(async () => {
  env.PUBLIC_ORIGIN = "https://5s.exemplo.com.br";
  for (const k of KEYS) delete process.env[k];
  process.env["BACKUP_DIR"] = dir;
  process.env["RCLONE_CONFIG"] = conf;
  await Promise.all(["rclone.conf", "google-pendente.json", "backup.conf"].map((f) => rm(path.join(dir, f), { force: true })));
});

afterAll(async () => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  await rm(dir, { recursive: true, force: true });
});

/** Google de mentira: responde à troca do código e à consulta da pasta. */
function fakeGoogle(opts: { token?: object; tokenStatus?: number; meta?: object; metaStatus?: number } = {}) {
  const calls: { url: string; body: string; auth: string }[] = [];
  const fn = (async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: String(init?.body ?? ""), auth: String((init?.headers as Record<string, string>)?.["authorization"] ?? "") });
    if (u.includes("oauth2.googleapis.com/token")) {
      return new Response(JSON.stringify(opts.token ?? { access_token: "ya29.acesso", refresh_token: "1//renova", expires_in: 3599, token_type: "Bearer" }), { status: opts.tokenStatus ?? 200 });
    }
    return new Response(JSON.stringify(opts.meta ?? { id: FOLDER, mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: true } }), { status: opts.metaStatus ?? 200 });
  }) as typeof fetch;
  return { fn, calls };
}

async function start(userId = "u1") {
  const { url } = await drive.startDriveConnection(userId, input);
  return new URL(url).searchParams.get("state")!;
}

describe("link da pasta", () => {
  it.each([
    [`https://drive.google.com/drive/u/1/folders/${FOLDER}`],
    [`https://drive.google.com/drive/folders/${FOLDER}?usp=sharing`],
    [`https://drive.google.com/open?id=${FOLDER}`],
    [`  ${FOLDER}  `],
  ])("extrai o identificador de %j", (link) => {
    expect(drive.parseDriveFolderId(link)).toBe(FOLDER);
  });

  it.each([[""], ["https://meet.google.com/abc-defg-hij"], [`https://evil.com/drive/folders/${FOLDER}`], ["https://drive.google.com/drive/my-drive"], ["a b c"]])(
    "recusa %j",
    (link) => {
      expect(drive.parseDriveFolderId(link)).toBeNull();
    },
  );
});

describe("endereço de retorno", () => {
  it.each([["https://5s.exemplo.com.br/x", true], ["http://localhost:3000/x", true], ["http://5s.exemplo.com.br/x", false], ["https://192.168.0.10/x", false], ["https://servidor/x", false]])(
    "%s -> %s",
    (uri, ok) => {
      expect(drive.redirectAllowed(uri)).toBe(ok);
    },
  );
});

describe("arquivo do rclone", () => {
  it("cria a seção num arquivo vazio", () => {
    expect(drive.upsertSection("", "x", { type: "drive", scope: "drive" })).toBe("[x]\ntype = drive\nscope = drive\n");
  });

  it("acrescenta sem tocar nas outras seções", () => {
    const out = drive.upsertSection("[s3]\ntype = s3\nkey = a=b\n", "x", { type: "drive" });
    expect(out).toBe("[s3]\ntype = s3\nkey = a=b\n\n[x]\ntype = drive\n");
  });

  it("troca só a seção de mesmo nome, no meio do arquivo", () => {
    const before = "[a]\ntype = s3\n\n[x]\ntype = drive\ntoken = velho\n\n[b]\ntype = sftp\n";
    const out = drive.upsertSection(before, "x", { type: "drive", token: "novo" });
    expect(out).toBe("[a]\ntype = s3\n\n[x]\ntype = drive\ntoken = novo\n\n[b]\ntype = sftp\n");
    expect(drive.readSection(out, "x")).toEqual({ type: "drive", token: "novo" });
    expect(drive.readSection(out, "b")).toEqual({ type: "sftp" });
  });

  it("recusa arquivo protegido por senha", () => {
    expect(() => drive.upsertSection("# Encrypted rclone configuration File\n\nRCLONE_ENCRYPT_V0:\nabc", "x", {})).toThrow(drive.ENCRYPTED_CONF);
  });
});

describe("início da conexão", () => {
  it("devolve o login do Google com retorno, escopo e pedido de token permanente", async () => {
    const { url } = await drive.startDriveConnection("u1", input);
    const u = new URL(url);
    expect(u.origin + u.pathname).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(u.searchParams)).toMatchObject({
      client_id: input.clientId,
      redirect_uri: "https://5s.exemplo.com.br/api/backup/google/callback",
      response_type: "code",
      scope: "https://www.googleapis.com/auth/drive",
      access_type: "offline",
      prompt: "consent",
    });
    expect(u.searchParams.get("state")!.length).toBeGreaterThan(20);
    expect(url).not.toContain(input.clientSecret);
  });

  it("recusa link, ID e chave inválidos", async () => {
    await expect(drive.startDriveConnection("u1", { ...input, folder: "https://meet.google.com/abc" })).rejects.toThrow(drive.BAD_LINK);
    await expect(drive.startDriveConnection("u1", { ...input, clientId: "abc" })).rejects.toThrow(drive.BAD_CLIENT_ID);
    await expect(drive.startDriveConnection("u1", { ...input, clientSecret: "com espaço\ne linha" })).rejects.toThrow(drive.BAD_SECRET);
  });

  it("sem credencial digitada e sem nenhuma guardada: pede a credencial", async () => {
    await expect(drive.startDriveConnection("u1", { folder: input.folder })).rejects.toThrow(drive.NEEDS_CREDENTIAL);
    expect((await drive.driveStatus()).hasCredential).toBe(false);
    expect(existsSync(pendingFile)).toBe(false);
  });

  it("sem credencial digitada, usa a do ambiente", async () => {
    process.env["GOOGLE_OAUTH_CLIENT_ID"] = "999-env.apps.googleusercontent.com";
    process.env["GOOGLE_OAUTH_CLIENT_SECRET"] = "GOCSPX-doambiente";
    expect((await drive.driveStatus()).hasCredential).toBe(true);
    const { url } = await drive.startDriveConnection("u1", { folder: input.folder });
    expect(new URL(url).searchParams.get("client_id")).toBe("999-env.apps.googleusercontent.com");
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toMatchObject({ clientSecret: "GOCSPX-doambiente" });
  });

  it("sem credencial digitada, reaproveita a da conexão anterior (troca de pasta)", async () => {
    const state = await start();
    expect(await drive.completeDriveConnection("u1", { state, code: "c", error: null }, fakeGoogle().fn)).toBe("ok");
    expect((await drive.driveStatus()).hasCredential).toBe(true);
    const { url } = await drive.startDriveConnection("u1", { folder: input.folder });
    expect(new URL(url).searchParams.get("client_id")).toBe(input.clientId);
    expect(JSON.parse(await readFile(pendingFile, "utf8"))).toMatchObject({ clientSecret: input.clientSecret });
  });

  it("credencial digitada vale mais que a guardada", async () => {
    process.env["GOOGLE_OAUTH_CLIENT_ID"] = "999-env.apps.googleusercontent.com";
    process.env["GOOGLE_OAUTH_CLIENT_SECRET"] = "GOCSPX-doambiente";
    const { url } = await drive.startDriveConnection("u1", input);
    expect(new URL(url).searchParams.get("client_id")).toBe(input.clientId);
  });

  it("recusa quando o endereço público não é https com domínio", async () => {
    env.PUBLIC_ORIGIN = "http://192.168.0.10:3000";
    await expect(drive.startDriveConnection("u1", input)).rejects.toThrow(drive.NEEDS_HTTPS);
    expect(existsSync(pendingFile)).toBe(false);
  });
});

describe("retorno do Google", () => {
  it("grava o remoto do rclone e aponta o backup para ele", async () => {
    await writeFile(conf, "[outro]\ntype = s3\n");
    process.env["BACKUP_REMOTE"] = "antigo:x";
    const state = await start();
    const google = fakeGoogle();
    expect(await drive.completeDriveConnection("u1", { state, code: "4/codigo", error: null }, google.fn)).toBe("ok");

    const body = new URLSearchParams(google.calls[0]!.body);
    expect(Object.fromEntries(body)).toEqual({
      code: "4/codigo", client_id: input.clientId, client_secret: input.clientSecret,
      redirect_uri: "https://5s.exemplo.com.br/api/backup/google/callback", grant_type: "authorization_code",
    });
    expect(google.calls[1]!.url).toContain(`/drive/v3/files/${FOLDER}?supportsAllDrives=true`);
    expect(google.calls[1]!.auth).toBe("Bearer ya29.acesso");

    const text = await readFile(conf, "utf8");
    expect(drive.readSection(text, "outro")).toEqual({ type: "s3" });
    const section = drive.readSection(text, "gestao5s-drive");
    expect(section).toMatchObject({ type: "drive", client_id: input.clientId, client_secret: input.clientSecret, scope: "drive", root_folder_id: FOLDER });
    expect(section["team_drive"]).toBeUndefined();
    const token = JSON.parse(section["token"]!);
    expect(token).toMatchObject({ access_token: "ya29.acesso", token_type: "Bearer", refresh_token: "1//renova" });
    expect(Date.parse(token.expiry)).toBeGreaterThan(Date.now());

    expect((await backup.readConfig()).remote).toBe("gestao5s-drive:gestao5s");
    expect(await drive.driveStatus()).toMatchObject({ connected: true, folderId: FOLDER, redirectAllowed: true });
    expect(existsSync(pendingFile)).toBe(false);
  });

  it("pasta em drive compartilhado grava o team_drive", async () => {
    const state = await start();
    const google = fakeGoogle({ meta: { mimeType: "application/vnd.google-apps.folder", driveId: "0ABCdrive" } });
    expect(await drive.completeDriveConnection("u1", { state, code: "c", error: null }, google.fn)).toBe("ok");
    expect(drive.readSection(await readFile(conf, "utf8"), "gestao5s-drive")["team_drive"]).toBe("0ABCdrive");
  });

  it("state errado, de outro usuário ou sem pedido: expirado, sem chamar o Google", async () => {
    const google = fakeGoogle();
    expect(await drive.completeDriveConnection("u1", { state: "x", code: "c", error: null }, google.fn)).toBe("expirado");
    const state = await start("u1");
    expect(await drive.completeDriveConnection("u1", { state: `${state}x`, code: "c", error: null }, google.fn)).toBe("expirado");
    expect(await drive.completeDriveConnection("u2", { state, code: "c", error: null }, google.fn)).toBe("expirado");
    expect(await drive.completeDriveConnection("u1", { state: null, code: "c", error: null }, google.fn)).toBe("expirado");
    expect(google.calls).toHaveLength(0);
    expect(existsSync(conf)).toBe(false);
  });

  it("o pedido vale uma vez só", async () => {
    const state = await start();
    expect(await drive.completeDriveConnection("u1", { state, code: "c", error: null }, fakeGoogle().fn)).toBe("ok");
    expect(await drive.completeDriveConnection("u1", { state, code: "c", error: null }, fakeGoogle().fn)).toBe("expirado");
  });

  it("pedido com mais de 10 minutos: expirado", async () => {
    const state = await start();
    const pending = JSON.parse(await readFile(pendingFile, "utf8"));
    await writeFile(pendingFile, JSON.stringify({ ...pending, at: Date.now() - 11 * 60 * 1000 }));
    expect(await drive.completeDriveConnection("u1", { state, code: "c", error: null }, fakeGoogle().fn)).toBe("expirado");
  });

  it.each([
    ["usuário negou", { error: "access_denied", code: null }, {}, "negado"],
    ["credencial recusada", { error: null, code: "c" }, { tokenStatus: 400, token: { error: "invalid_client" } }, "falha"],
    ["sem token de renovação", { error: null, code: "c" }, { token: { access_token: "a", expires_in: 10 } }, "sem-token"],
    ["pasta não encontrada", { error: null, code: "c" }, { metaStatus: 404, meta: {} }, "pasta"],
    ["link de arquivo, não pasta", { error: null, code: "c" }, { meta: { mimeType: "application/pdf" } }, "pasta"],
    ["sem permissão de gravar", { error: null, code: "c" }, { meta: { mimeType: "application/vnd.google-apps.folder", capabilities: { canAddChildren: false } } }, "sem-permissao"],
  ] as const)("%s: não grava nada", async (_name, params, google, expected) => {
    const state = await start();
    expect(await drive.completeDriveConnection("u1", { state, ...params }, fakeGoogle(google).fn)).toBe(expected);
    expect(existsSync(conf)).toBe(false);
    expect((await backup.readConfig()).remote).toBe("");
    expect((await drive.driveStatus()).connected).toBe(false);
  });
});
