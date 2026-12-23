// Liga o backup a uma pasta do Google Drive pela tela, sem `rclone config` no servidor.
//
// 1. A tela envia o link da pasta e a credencial OAuth (ID do cliente + chave secreta, do tipo
//    "Aplicativo da Web", criada no console do Google). A credencial só é pedida na primeira vez:
//    depois vale a do ambiente (GOOGLE_OAUTH_CLIENT_ID/SECRET) ou a já gravada no rclone.
//    Guardamos o pedido em BACKUP_DIR/google-pendente.json e devolvemos o endereço de login do Google.
// 2. O Google devolve o navegador em /api/backup/google/callback com um código. Trocamos o código
//    pelo token, conferimos a pasta e gravamos o remoto no arquivo de configuração do rclone,
//    que daí em diante renova o token sozinho.
import { randomBytes, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { getEnv } from "./env.server";
import { backupDir, readConfig, writeConfig } from "./backup.server";
import { DRIVE_REMOTE, type DriveStatus } from "@/lib/backup";

export const CALLBACK_PATH = "/api/backup/google/callback";
const SCOPE = "https://www.googleapis.com/auth/drive";
const PENDING_TTL_MS = 10 * 60 * 1000;
/** Pasta criada dentro da pasta do link; o script grava em banco/ e fotos/ dentro dela. */
const SUBFOLDER = "gestao5s";

export const BAD_LINK = "Não reconheci o link. Cole o endereço da pasta do Google Drive (drive.google.com/drive/folders/...).";
export const BAD_CLIENT_ID = "O ID do cliente deve terminar em .apps.googleusercontent.com.";
export const BAD_SECRET = "Informe a chave secreta do cliente.";
export const NEEDS_CREDENTIAL = "O servidor ainda não tem a credencial do Google. Informe o ID do cliente e a chave secreta.";
export const NEEDS_HTTPS =
  "O Google só devolve o login para um endereço https com domínio. Ajuste o PUBLIC_ORIGIN do servidor.";
export const ENCRYPTED_CONF = "O arquivo de configuração do rclone está protegido por senha; não consigo alterá-lo.";

/** Resultado do retorno do Google, mostrado pela tela (?drive=...). */
export type DriveResult = "ok" | "negado" | "expirado" | "sem-token" | "pasta" | "sem-permissao" | "falha";

/** Aceita o link da pasta (qualquer formato do Drive) ou o identificador puro. */
export function parseDriveFolderId(input: string): string | null {
  const text = input.trim();
  const ID = /^[A-Za-z0-9_-]{10,100}$/;
  if (ID.test(text)) return text;
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/(^|\.)google\.com$/.test(url.hostname)) return null;
  const fromPath = /\/folders\/([A-Za-z0-9_-]+)/.exec(url.pathname)?.[1];
  const id = fromPath ?? url.searchParams.get("id") ?? "";
  return ID.test(id) ? id : null;
}

export function redirectUri() {
  return `${getEnv().PUBLIC_ORIGIN ?? ""}${CALLBACK_PATH}`;
}

/** O Google aceita retorno em https com domínio, ou em http://localhost (desenvolvimento). */
export function redirectAllowed(uri = redirectUri()) {
  try {
    const u = new URL(uri);
    if (u.hostname === "localhost" || u.hostname === "127.0.0.1") return true;
    return u.protocol === "https:" && !/^[\d.]+$/.test(u.hostname) && u.hostname.includes(".");
  } catch {
    return false;
  }
}

export function rcloneConfPath() {
  return process.env["RCLONE_CONFIG"] || path.join(os.homedir(), ".config", "rclone", "rclone.conf");
}

/** Troca (ou acrescenta) uma seção do arquivo do rclone, sem tocar nas outras. */
export function upsertSection(text: string, name: string, entries: Record<string, string>): string {
  if (text.includes("RCLONE_ENCRYPT_V0")) throw new Error(ENCRYPTED_CONF);
  const block = [`[${name}]`, ...Object.entries(entries).map(([k, v]) => `${k} = ${v}`)];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const start = lines.findIndex((l) => l.trim() === `[${name}]`);
  if (start === -1) {
    const before = text.trim() ? [...text.replace(/\r\n/g, "\n").trimEnd().split("\n"), ""] : [];
    return [...before, ...block, ""].join("\n");
  }
  let end = lines.findIndex((l, i) => i > start && l.trimStart().startsWith("["));
  if (end === -1) end = lines.length;
  const after = lines.slice(end);
  return [...lines.slice(0, start), ...block, "", ...after].join("\n").trimEnd() + "\n";
}

/** Chaves de uma seção do arquivo do rclone (vazio se não existir). */
export function readSection(text: string, name: string): Record<string, string> {
  const out: Record<string, string> = {};
  let inside = false;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (line.startsWith("[")) {
      inside = line === `[${name}]`;
      continue;
    }
    const eq = line.indexOf("=");
    if (inside && eq > 0) out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

async function readText(file: string) {
  try {
    return await readFile(file, "utf8");
  } catch {
    return "";
  }
}

async function writePrivate(file: string, content: string) {
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await writeFile(`${file}.tmp`, content, { mode: 0o600 });
  await rename(`${file}.tmp`, file);
}

type Credential = { clientId: string; clientSecret: string };

/**
 * Credencial que o servidor já conhece, para a tela não pedir de novo: a do ambiente
 * (GOOGLE_OAUTH_CLIENT_ID + GOOGLE_OAUTH_CLIENT_SECRET) ou a da última conexão, gravada no rclone.
 */
function knownCredential(section: Record<string, string>): Credential | null {
  const envId = process.env["GOOGLE_OAUTH_CLIENT_ID"]?.trim();
  const envSecret = process.env["GOOGLE_OAUTH_CLIENT_SECRET"]?.trim();
  if (envId && envSecret) return { clientId: envId, clientSecret: envSecret };
  if (section["client_id"] && section["client_secret"]) return { clientId: section["client_id"], clientSecret: section["client_secret"] };
  return null;
}

const driveSection = () => readText(rcloneConfPath()).then((t) => readSection(t, DRIVE_REMOTE));

export async function driveStatus(): Promise<DriveStatus> {
  const [section, config] = await Promise.all([driveSection(), readConfig()]);
  const uri = redirectUri();
  return {
    connected: Boolean(section["token"]) && config.remote.startsWith(`${DRIVE_REMOTE}:`),
    folderId: section["root_folder_id"] ?? "",
    redirectUri: uri,
    redirectAllowed: redirectAllowed(uri),
    hasCredential: knownCredential(section) !== null,
  };
}

type Pending = { state: string; clientId: string; clientSecret: string; folderId: string; userId: string; at: number };
const pendingFile = () => path.join(backupDir(), "google-pendente.json");

/** Passo 1: guarda o pedido e devolve o endereço de login do Google. */
export async function startDriveConnection(
  userId: string,
  input: { folder: string; clientId?: string; clientSecret?: string },
): Promise<{ url: string }> {
  const folderId = parseDriveFolderId(input.folder);
  if (!folderId) throw new Error(BAD_LINK);
  let clientId = input.clientId?.trim() ?? "";
  let clientSecret = input.clientSecret?.trim() ?? "";
  if (!clientId && !clientSecret) {
    // Nada digitado: usa a credencial que o servidor já tem.
    const known = knownCredential(await driveSection());
    if (!known) throw new Error(NEEDS_CREDENTIAL);
    ({ clientId, clientSecret } = known);
  }
  if (!/^[A-Za-z0-9_.-]+\.apps\.googleusercontent\.com$/.test(clientId)) throw new Error(BAD_CLIENT_ID);
  if (!/^[\x21-\x7e]{8,200}$/.test(clientSecret)) throw new Error(BAD_SECRET);
  if (!redirectAllowed()) throw new Error(NEEDS_HTTPS);

  const pending: Pending = { state: randomBytes(24).toString("base64url"), clientId, clientSecret, folderId, userId, at: Date.now() };
  await writePrivate(pendingFile(), JSON.stringify(pending));
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri(),
    response_type: "code",
    scope: SCOPE,
    // offline + consent: é o que faz o Google entregar o token de renovação.
    access_type: "offline",
    prompt: "consent",
    state: pending.state,
  }).toString();
  return { url: url.toString() };
}

function sameText(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Passo 2: retorno do Google. Nunca lança: devolve o código que a tela mostra. */
export async function completeDriveConnection(
  userId: string,
  params: { state: string | null; code: string | null; error: string | null },
  fetchFn: typeof fetch = fetch,
): Promise<DriveResult> {
  let pending: Pending;
  try {
    pending = JSON.parse(await readFile(pendingFile(), "utf8")) as Pending;
  } catch {
    return "expirado";
  }
  if (!params.state || !sameText(params.state, pending.state) || pending.userId !== userId) return "expirado";
  // O pedido vale uma vez só.
  await rm(pendingFile(), { force: true });
  if (Date.now() - pending.at > PENDING_TTL_MS) return "expirado";
  if (params.error || !params.code) return "negado";

  try {
    const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code: params.code,
        client_id: pending.clientId,
        client_secret: pending.clientSecret,
        redirect_uri: redirectUri(),
        grant_type: "authorization_code",
      }),
    });
    const token = (await tokenRes.json()) as {
      access_token?: string; refresh_token?: string; expires_in?: number; token_type?: string; error?: string;
    };
    if (!tokenRes.ok || !token.access_token) {
      console.error("[backup-drive] troca do código recusada:", token.error ?? tokenRes.status);
      return "falha";
    }
    if (!token.refresh_token) return "sem-token";

    const metaRes = await fetchFn(
      `https://www.googleapis.com/drive/v3/files/${pending.folderId}?supportsAllDrives=true&fields=id,mimeType,driveId,capabilities(canAddChildren)`,
      { headers: { authorization: `Bearer ${token.access_token}` } },
    );
    if (!metaRes.ok) return "pasta";
    const meta = (await metaRes.json()) as { mimeType?: string; driveId?: string; capabilities?: { canAddChildren?: boolean } };
    if (meta.mimeType !== "application/vnd.google-apps.folder") return "pasta";
    if (meta.capabilities?.canAddChildren === false) return "sem-permissao";

    const entries: Record<string, string> = {
      type: "drive",
      client_id: pending.clientId,
      client_secret: pending.clientSecret,
      scope: "drive",
      root_folder_id: pending.folderId,
      // Formato do token que o rclone grava; ele renova e regrava sozinho.
      token: JSON.stringify({
        access_token: token.access_token,
        token_type: token.token_type ?? "Bearer",
        refresh_token: token.refresh_token,
        expiry: new Date(Date.now() + (token.expires_in ?? 3600) * 1000).toISOString(),
      }),
    };
    if (meta.driveId) entries["team_drive"] = meta.driveId;
    const file = rcloneConfPath();
    await writePrivate(file, upsertSection(await readText(file), DRIVE_REMOTE, entries));
    await writeConfig({ ...(await readConfig()), remote: `${DRIVE_REMOTE}:${SUBFOLDER}` });
    return "ok";
  } catch (err) {
    console.error("[backup-drive]", err instanceof Error ? err.message : err);
    return "falha";
  }
}
