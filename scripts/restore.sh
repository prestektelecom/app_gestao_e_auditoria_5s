#!/usr/bin/env bash
# Restaura um backup feito pelo scripts/backup.sh: banco e fotos.
# SUBSTITUI os dados do banco apontado por DATABASE_URL pelos do backup.
#
#   bash scripts/restore.sh                    # backup mais recente (da nuvem, ou local se não houver nuvem)
#   bash scripts/restore.sh caminho/arq.dump   # um backup específico do banco
#   bash scripts/restore.sh --so-banco         # não baixa as fotos
#   bash scripts/restore.sh --sim              # não pede confirmação
#
# Antes: pare o app (sudo systemctl stop gestao5s). Num servidor novo, crie o banco vazio
# (createdb) com o usuário do DATABASE_URL. Passo a passo no README, seção "Backup".
set -euo pipefail
cd "$(dirname "$0")/.."
. scripts/backup-env.sh

dump=""
photos=1
confirm=1
for arg in "$@"; do
  case "$arg" in
    --so-banco) photos=0 ;;
    --sim) confirm=0 ;;
    -*) echo "Opção desconhecida: $arg" >&2; exit 1 ;;
    *) dump="$arg" ;;
  esac
done

need psql "Instale o cliente do PostgreSQL."
need pg_restore "Instale o cliente do PostgreSQL."
if [ -n "$BACKUP_REMOTE" ]; then need rclone "Instale com: sudo apt install rclone"; fi

if [ -z "$dump" ]; then
  if [ -n "$BACKUP_REMOTE" ]; then
    name="$(rclone lsf --files-only --include 'gestao5s-*.dump' "$BACKUP_REMOTE/banco" | sort | tail -n 1)"
    [ -n "$name" ] || { echo "Nenhum backup do banco em $BACKUP_REMOTE/banco." >&2; exit 1; }
    mkdir -p "$BACKUP_DIR"
    chmod 700 "$BACKUP_DIR"
    echo "==> Baixando $name"
    rclone copy "$BACKUP_REMOTE/banco/$name" "$BACKUP_DIR"
    dump="$BACKUP_DIR/$name"
  else
    dump="$(find "$BACKUP_DIR" -maxdepth 1 -type f -name 'gestao5s-*.dump' 2>/dev/null | sort | tail -n 1)"
    [ -n "$dump" ] || { echo "Nenhum backup em $BACKUP_DIR e BACKUP_REMOTE não está definido." >&2; exit 1; }
  fi
fi
[ -r "$dump" ] || { echo "Não consigo ler $dump." >&2; exit 1; }
pg_restore --list "$dump" >/dev/null || { echo "O arquivo $dump não é um backup válido." >&2; exit 1; }

target="$(psql -d "$DATABASE_URL" -Atc "select current_database() || ' em ' || coalesce(host(inet_server_addr()), 'localhost')")"
echo "Backup:  $dump"
echo "Destino: banco $target"
if [ "$photos" = 1 ] && [ -n "$BACKUP_REMOTE" ]; then echo "Fotos:   $BACKUP_REMOTE/fotos -> $STORAGE_DIR"; fi
if [ "$confirm" = 1 ]; then
  echo "Os dados atuais desse banco serão SUBSTITUÍDOS pelos do backup."
  read -r -p "Digite RESTAURAR para continuar: " answer
  [ "$answer" = "RESTAURAR" ] || { echo "Cancelado."; exit 1; }
fi

echo "==> Criando os papéis do banco, se faltarem"
psql -d "$DATABASE_URL" -v ON_ERROR_STOP=1 -q <<'SQL'
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then create role service_role nologin; end if;
end $$;
SQL

echo "==> Restaurando o banco"
# Uma transação só: se algo falhar, o banco fica como estava.
pg_restore --clean --if-exists --no-owner --single-transaction --exit-on-error \
  --dbname="$DATABASE_URL" "$dump"

if [ "$photos" = 1 ]; then
  if [ -n "$BACKUP_REMOTE" ]; then
    echo "==> Baixando as fotos"
    mkdir -p "$STORAGE_DIR"
    rclone copy "$BACKUP_REMOTE/fotos" "$STORAGE_DIR"
  else
    echo "AVISO: BACKUP_REMOTE não está definido; as fotos não foram restauradas." >&2
  fi
fi

echo "==> Pronto. Agora rode 'npm run db:setup' e inicie o app (sudo systemctl start gestao5s)."
