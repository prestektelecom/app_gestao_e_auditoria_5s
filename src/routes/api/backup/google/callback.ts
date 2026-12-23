import { createFileRoute } from "@tanstack/react-router";

// GET /api/backup/google/callback?code=&state= — o Google devolve o navegador aqui depois do
// login iniciado na tela "Backup" (src/server/backup-drive.server.ts). Só vale para o
// administrador que iniciou o pedido; o resultado volta para a tela em ?drive=.
export const Route = createFileRoute("/api/backup/google/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const back = (result: string) => new Response(null, { status: 302, headers: { location: `/backup?drive=${result}` } });
        const { readSessionToken } = await import("@/server/request.server");
        const { validateSession } = await import("@/server/auth.server");
        const session = await validateSession(readSessionToken());
        if (!session) return new Response(null, { status: 302, headers: { location: "/login" } });
        try {
          const { assertAdmin } = await import("@/lib/backup.functions");
          await assertAdmin(session.userId);
        } catch {
          return back("negado");
        }
        const { completeDriveConnection } = await import("@/server/backup-drive.server");
        const q = new URL(request.url).searchParams;
        return back(await completeDriveConnection(session.userId, { state: q.get("state"), code: q.get("code"), error: q.get("error") }));
      },
    },
  },
});
