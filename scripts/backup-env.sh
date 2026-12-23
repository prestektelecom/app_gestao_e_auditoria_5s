# Configuração comum do scripts/backup.sh e do scripts/restore.sh (carregado com `.`, não rodado).
#
# De onde vêm os valores, do mais fraco para o mais forte:
#   1. o arquivo de configuração do serviço (o mesmo do systemd) ou, se não houver, o .env;
#   2. variáveis já definidas no ambiente;
#   3. BACKUP_DIR/backup.conf, gravado pela tela "Backup" do app (só as opções de backup).

# O cron não carrega o nvm nem o PATH completo.
export PATH="/usr/local/bin:/usr/bin:/bin:$PATH"
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1 || true; fi

# load_env_file <arquivo> <keep|override> [chaves aceitas...]
# Lê linhas CHAVE=valor (aspas opcionais). keep: não troca o que já está definido.
load_env_file() {
  local file="$1" mode="$2" line key value
  shift 2
  [ -r "$file" ] || return 0
  while IFS= read -r line || [ -n "$line" ]; do
    line="${line%$'\r'}"
    line="${line#"${line%%[![:space:]]*}"}"
    case "$line" in "" | "#"* | ";"*) continue ;; esac
    case "$line" in *=*) ;; *) continue ;; esac
    key="${line%%=*}"
    value="${line#*=}"
    case "$key" in "" | [0-9]* | *[!A-Za-z0-9_]*) continue ;; esac
    if [ "$#" -gt 0 ]; then case " $* " in *" $key "*) ;; *) continue ;; esac; fi
    case "$value" in \"*\") value="${value:1:${#value}-2}" ;; \'*\') value="${value:1:${#value}-2}" ;; esac
    if [ "$mode" = override ] || [ -z "${!key+x}" ]; then export "$key=$value"; fi
  done < "$file"
}

ENV_FILE="${ENV_FILE:-/etc/gestao5s.env}"
[ -r "$ENV_FILE" ] || ENV_FILE=.env
load_env_file "$ENV_FILE" keep

if [ -z "${DATABASE_URL:-}" ] || [ -z "${STORAGE_DIR:-}" ]; then
  echo "Faltam DATABASE_URL e/ou STORAGE_DIR (procurei em $ENV_FILE)." >&2
  exit 1
fi

# Pasta local dos backups do banco. O app usa o mesmo padrão (src/server/backup.server.ts).
BACKUP_DIR="${BACKUP_DIR:-$HOME/backups/gestao5s}"
load_env_file "$BACKUP_DIR/backup.conf" override \
  BACKUP_REMOTE BACKUP_KEEP_DAYS BACKUP_REMOTE_KEEP_DAYS BACKUP_ALERT_EMAIL BACKUP_TIME

# Horário do backup diário (HH:MM, relógio do servidor), usado pelo `backup.sh --agendado`.
BACKUP_TIME="${BACKUP_TIME:-02:30}"
case "$BACKUP_TIME" in [01][0-9]:[0-5][0-9] | 2[0-3]:[0-5][0-9]) ;; *) BACKUP_TIME=02:30 ;; esac

# Destino na nuvem, no formato do rclone (ex.: gdrive:backups/gestao5s). Vazio = só local.
BACKUP_REMOTE="${BACKUP_REMOTE:-}"
BACKUP_REMOTE="${BACKUP_REMOTE%/}"
# Dias que os backups do banco ficam no servidor e na nuvem.
BACKUP_KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
BACKUP_REMOTE_KEEP_DAYS="${BACKUP_REMOTE_KEEP_DAYS:-90}"
case "$BACKUP_KEEP_DAYS" in "" | *[!0-9]*) BACKUP_KEEP_DAYS=14 ;; esac
case "$BACKUP_REMOTE_KEEP_DAYS" in "" | *[!0-9]*) BACKUP_REMOTE_KEEP_DAYS=90 ;; esac

need() {
  command -v "$1" >/dev/null || { echo "Comando não encontrado: $1. $2" >&2; exit 1; }
}
