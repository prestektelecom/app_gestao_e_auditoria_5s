// Avisa por e-mail que o backup falhou. Chamado pelo scripts/backup.sh quando há
// BACKUP_ALERT_EMAIL; usa o mesmo SMTP do "esqueci minha senha".
//
//   node --experimental-strip-types scripts/backup-alert.ts "<etapa que falhou>"
import nodemailer from "nodemailer";

const env = process.env;
const step = process.argv[2] ?? "desconhecida";

if (!env.BACKUP_ALERT_EMAIL || !env.SMTP_HOST || !env.SMTP_FROM) {
  console.error("Alerta não enviado: defina BACKUP_ALERT_EMAIL, SMTP_HOST e SMTP_FROM.");
  process.exit(1);
}

const secure = env.SMTP_SECURE === "true";
const transport = nodemailer.createTransport({
  host: env.SMTP_HOST,
  port: env.SMTP_PORT ? Number(env.SMTP_PORT) : secure ? 465 : 587,
  secure,
  auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS ?? "" } : undefined,
});

await transport.sendMail({
  from: env.SMTP_FROM,
  to: env.BACKUP_ALERT_EMAIL,
  subject: "Gestão 5S: o backup falhou",
  text: [
    `O backup automático do Gestão 5S (${env.PUBLIC_ORIGIN ?? "servidor"}) falhou.`,
    `Etapa: ${step}`,
    `Quando: ${new Date().toLocaleString("pt-BR")}`,
    "",
    "Veja o motivo no servidor, no arquivo de log do backup (~/backup.log).",
    "Enquanto isso não for corrigido, não há cópia nova dos dados.",
  ].join("\n"),
});
console.log(`alerta enviado para ${env.BACKUP_ALERT_EMAIL}`);
