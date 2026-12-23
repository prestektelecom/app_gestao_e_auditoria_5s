#!/usr/bin/env bash
# Cópia de segurança: banco PostgreSQL (pg_dump) + fotos (STORAGE_DIR), com envio para a nuvem.
# O cron do servidor chama a cada 10 minutos com --agendado:
#
#   */10 * * * * bash /home/antonio/app_gestao-e-auditoria-5s/scripts/backup.sh --agendado >> /home/antonio/backup.log 2>&1
#
# Com --agendado, só faz o backup uma vez por dia, na primeira chamada a partir de BACKUP_TIME
# (horário escolhido na tela "Backup"; padrão 02:30). Se o servidor estava desligado na hora,
# roda na primeira chamada depois de voltar. Fora da hora, sai sem fazer nem escrever nada.
#
# Sem --agendado, faz o backup na hora: à mão (`npm run backup`) ou pelo botão da tela.
# Configuração no README, seção "Backup".
#
# - Banco: um arquivo por execução em BACKUP_DIR, enviado para BACKUP_REMOTE/banco.
#   Os antigos são apagados (BACKUP_KEEP_DAYS no servidor, BACKUP_REMOTE_KEEP_DAYS na nuvem),
#   sempre depois de o novo estar salvo.
# - Fotos: copiadas para BACKUP_REMOTE/fotos, só as novas. Nada é apagado na nuvem: uma foto
#   excluída no app continua no backup.
# - Cada execução deixa uma linha em BACKUP_DIR/historico.jsonl, que a tela "Backup" mostra.
#   Enquanto roda, existe o arquivo BACKUP_DIR/em-andamento.
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/backup-env.sh

if [ "${1:-}" = "--agendado" ]; then
  mkdir -p "$BACKUP_DIR"
  chmod 700 "$BACKUP_DIR"
  # A tela "Backup" usa a data deste arquivo para saber que o cron está chamando.
  touch "$BACKUP_DIR/agendador"
  today="$(date +%F)"
  if [[ "$(date +%H:%M)" < "$BACKUP_TIME" ]]; then exit 0; fi
  # Uma tentativa por dia: se falhar, o alerta avisa e não se repete a cada 10 minutos.
  if [ "$(cat "$BACKUP_DIR/ultimo-agendado" 2>/dev/null)" = "$today" ]; then exit 0; fi
  echo "$today" > "$BACKUP_DIR/ultimo-agendado"
elif [ -n "${1:-}" ]; then
  echo "Opção desconhecida: $1 (a única é --agendado)." >&2
  exit 1
fi

step="preparar"
ok=0
locked=0
cloud=false
tmp=""
dump=""
started="$(date +%s)"
finish() {
  code=$?
  [ -n "$tmp" ] && rm -f "$tmp"
  # Sem a trava, quem está rodando é outro backup: ele registra o próprio resultado.
  [ "$locked" = 1 ] || return 0
  rm -f "$BACKUP_DIR/em-andamento"
  at="$(date -Iseconds)"
  seconds=$(($(date +%s) - started))
  if [ "$ok" = 1 ]; then
    printf '{"at":"%s","ok":true,"file":"%s","bytes":%s,"cloud":%s,"seconds":%s}\n' \
      "$at" "$(basename "$dump")" "$(stat -c %s "$dump")" "$cloud" "$seconds" >> "$BACKUP_DIR/historico.jsonl"
    return 0
  fi
  printf '{"at":"%s","ok":false,"step":"%s","seconds":%s}\n' "$at" "$step" "$seconds" >> "$BACKUP_DIR/historico.jsonl"
  echo "===== $(date '+%Y-%m-%d %H:%M:%S') BACKUP FALHOU na etapa: $step (código $code)" >&2
  if [ -n "${BACKUP_ALERT_EMAIL:-}" ]; then
    node --experimental-strip-types scripts/backup-alert.ts "$step" ||
      echo "Não consegui enviar o e-mail de alerta." >&2
  fi
}
trap finish EXIT

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Evita dois backups ao mesmo tempo.
exec 9>/tmp/gestao5s-backup.lock
flock -n 9 || { echo "Já existe um backup em andamento."; exit 0; }
locked=1
date -Iseconds > "$BACKUP_DIR/em-andamento"

echo "===== $(date '+%Y-%m-%d %H:%M:%S') backup"
step="conferir os programas instalados"
need pg_dump "Instale o cliente do PostgreSQL."
need pg_restore "Instale o cliente do PostgreSQL."
if [ -n "$BACKUP_REMOTE" ]; then need rclone "Instale com: sudo apt install rclone"; fi

dump="$BACKUP_DIR/gestao5s-$(date '+%Y-%m-%d_%H%M%S').dump"
tmp="$dump.tmp"

step="copiar o banco (pg_dump)"
pg_dump --format=custom --file="$tmp" --dbname="$DATABASE_URL"
step="conferir o arquivo do banco"
pg_restore --list "$tmp" >/dev/null
mv "$tmp" "$dump"
tmp=""
echo "banco: $dump ($(du -h "$dump" | cut -f1))"

if [ -n "$BACKUP_REMOTE" ]; then
  step="enviar o banco para a nuvem"
  rclone copy "$dump" "$BACKUP_REMOTE/banco"
  if [ -d "$STORAGE_DIR" ]; then
    step="enviar as fotos para a nuvem"
    rclone copy "$STORAGE_DIR" "$BACKUP_REMOTE/fotos"
  else
    echo "pasta de fotos ainda não existe ($STORAGE_DIR); nada a enviar"
  fi
  step="apagar backups antigos da nuvem"
  rclone delete "$BACKUP_REMOTE/banco" --min-age "${BACKUP_REMOTE_KEEP_DAYS}d"
  cloud=true
  echo "enviado para $BACKUP_REMOTE"
else
  echo "AVISO: BACKUP_REMOTE não está definido. A cópia ficou só neste servidor e as fotos" >&2
  echo "       não foram copiadas: se o servidor for perdido, o backup vai junto." >&2
fi

step="apagar backups antigos do servidor"
find "$BACKUP_DIR" -maxdepth 1 -type f \( -name 'gestao5s-*.dump' -o -name 'gestao5s-*.dump.tmp' \) \
  -mtime "+$BACKUP_KEEP_DAYS" -delete

ok=1
echo "backup concluído"
