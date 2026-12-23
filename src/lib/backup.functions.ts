// Tela "Backup" (só administradores). A rotina é o scripts/backup.sh; veja src/server/backup.server.ts.
import { createServerFn } from "@tanstack/react-start";
import { requireUser } from "./middleware";
import { backupConfigSchema, driveConnectSchema } from "./backup";

export const NOT_ADMIN = "Somente administradores podem gerenciar o backup.";

/** Aqui não há tabela com RLS para barrar: a checagem é esta. */
export async function assertAdmin(userId: string) {
  const { asService, rpc } = await import("@/server/db.server");
  if (!(await asService((tx) => rpc(tx, "is_admin", { _user_id: userId })))) throw new Error(NOT_ADMIN);
}

export const getBackupStatus = createServerFn({ method: "GET" })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    await assertAdmin(context.userId);
    const { getStatus } = await import("@/server/backup.server");
    const { driveStatus } = await import("@/server/backup-drive.server");
    return { ...(await getStatus()), drive: await driveStatus() };
  });

/** Guarda o link e a credencial e devolve o endereço de login do Google. */
export const connectGoogleDrive = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .inputValidator((d) => driveConnectSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.userId);
    const { startDriveConnection } = await import("@/server/backup-drive.server");
    return startDriveConnection(context.userId, data);
  });

export const saveBackupConfig = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .inputValidator((d) => backupConfigSchema.parse(d))
  .handler(async ({ data, context }) => {
    await assertAdmin(context.userId);
    const { writeConfig } = await import("@/server/backup.server");
    return writeConfig(data);
  });

export const runBackupNow = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    await assertAdmin(context.userId);
    const { startBackup } = await import("@/server/backup.server");
    await startBackup();
    return { ok: true };
  });

export const testBackupRemote = createServerFn({ method: "POST" })
  .middleware([requireUser])
  .handler(async ({ context }) => {
    await assertAdmin(context.userId);
    const { testRemote } = await import("@/server/backup.server");
    return testRemote();
  });
