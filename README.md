# Prestek 5S — Gestão e Auditoria 5S

Aplicação web (TanStack Start + React) que roda como **servidor Node** com um **PostgreSQL** próprio.
Login, acesso a dados e fotos ficam no próprio servidor; não depende de Supabase nem de Lovable.

## Requisitos

- Node.js 22.6 ou mais novo
- PostgreSQL 16 ou 17 (testado nas duas)
- Uma pasta persistente para as fotos (`STORAGE_DIR`)
- Opcional: um servidor SMTP para o "esqueci minha senha"
- Só para importar o backup antigo: `pg_restore` **18 com suporte a zstd** (pacote oficial PGDG / EDB)

## Configuração

```sh
cp .env.example .env    # preencha os valores
npm install
```

As variáveis estão explicadas em [.env.example](.env.example). Obrigatórias: `DATABASE_URL`,
`SESSION_SECRET` (mín. 32 caracteres), `STORAGE_DIR` e `PUBLIC_ORIGIN` (endereço público, usado nos
QR codes e nos e-mails). O servidor não sobe se alguma faltar e diz qual é.

Se o app ficar atrás de um proxy (nginx, Caddy), defina `TRUST_PROXY=true` para o limite de
tentativas usar o IP real do cliente.

## Banco de dados

O usuário do `DATABASE_URL` deve ser o **dono do banco** e ter `CREATEROLE` na primeira execução
(o setup cria os papéis `anon`, `authenticated` e `service_role`, usados pelas regras de segurança).

```sh
createdb gestao5s
npm run db:setup        # cria o schema; pode rodar de novo (só aplica o que falta)
```

Num banco novo, sem dados importados, abra `/login` e use **"Primeiro acesso? Criar administrador"**
— a opção só aparece enquanto não existe nenhum admin. Para o QR de auditoria funcionar, publique um
checklist em **Checklist 5S**.

## Build e execução

```sh
npm run build
npm start               # escuta em PORT (padrão 3000)
```

Desenvolvimento: `npm run dev`. Se o `.env` tiver `DEV_SSH_HOST`, ele abre antes o túnel SSH até o banco de dev e o fecha ao sair (`npm run dev:vite` sobe só o vite).

## Testes

```sh
npm test                                                     # testes sem banco
TEST_DATABASE_URL=postgres://postgres@localhost:5432/postgres npm test   # inclui os testes de banco
```

O `TEST_DATABASE_URL` precisa de um usuário que crie bancos: cada arquivo de teste cria e apaga
um banco descartável.

## Publicação automática

```
PC (Claude Code)  --push-->  GitHub (prestektelecom)  <--cron 2 min--  servidor
 hook ao fim da tarefa        origin/<ramo>                            scripts/auto-update.sh
```

- **PC → GitHub:** quando o Claude Code termina uma tarefa neste projeto e há alterações, o hook
  `Stop` ([.claude/hooks/auto-publish.mjs](.claude/hooks/auto-publish.mjs), ligado em
  `.claude/settings.json`) faz o Claude rodar `npx tsc --noEmit` e `npm test`, commitar com uma
  mensagem descritiva e enviar ao GitHub (`git pull --rebase` antes, nunca `--force`). Se um teste
  falhar ou houver conflito, nada é enviado e o erro aparece na conversa. Edições feitas à mão no
  editor não disparam nada: faça commit e push como de costume.
- **GitHub → servidor:** só a `main` vai para a produção. O cron do servidor roda
  `scripts/auto-update.sh` a cada 2 minutos; se houver commit novo, faz `git pull` e roda
  `scripts/deploy.sh` (dependências, tipos, testes, `db:setup`, build e reinício do serviço
  `gestao5s` do systemd). Se algum passo falhar, o app anterior continua no ar.
- **Outro ramo:** para algo arriscado, trabalhe em outro ramo (`git switch -c meu-ramo`). O envio
  vai para `origin/meu-ramo` e a produção não muda até juntar na `main`.
- **Pausar:** crie o arquivo `.auto-publish-off` na raiz do projeto (fica fora do git). Apague-o
  para voltar; as alterações acumuladas são publicadas ao fim da próxima tarefa.
- **Quando passa a valer:** o Claude Code relê o `.claude/settings.json`, então o hook costuma
  valer já na sessão aberta. Se não disparar, abra uma sessão nova.

No servidor, o app é o serviço `gestao5s.service` do systemd. Ele roda como `antonio`, na pasta
do projeto, com a configuração em `/etc/gestao5s.env`. Para o cron publicar sozinho, é preciso
uma vez (com a senha do `sudo`):

```sh
# deixa o antonio reiniciar só este serviço sem senha. No sudoers vale a última regra que combina,
# e neste servidor o /etc/sudoers tem "antonio ALL=(ALL:ALL) ALL" (com senha) DEPOIS do
# includedir: uma regra em /etc/sudoers.d/ perde para ela. Por isso a linha vai no fim do
# /etc/sudoers, com cópia de segurança e volta automática se a sintaxe falhar (rode como root).
cp /etc/sudoers /root/sudoers.bak
echo 'antonio ALL=(root) NOPASSWD: /bin/systemctl restart gestao5s, /bin/systemctl restart gestao5s.service, /usr/bin/systemctl restart gestao5s, /usr/bin/systemctl restart gestao5s.service' >> /etc/sudoers
/usr/sbin/visudo -c || cp /root/sudoers.bak /etc/sudoers
su - antonio -c 'sudo -n systemctl restart gestao5s' && echo SUDO_OK
# deixa o antonio ler a configuração do serviço (o db:setup do deploy precisa do DATABASE_URL)
sudo chown root:antonio /etc/gestao5s.env && sudo chmod 640 /etc/gestao5s.env
# instala o cron (linha no topo do scripts/auto-update.sh)
(crontab -l 2>/dev/null; echo '*/2 * * * * SYSTEMD_UNIT=gestao5s bash /home/antonio/app_gestao-e-auditoria-5s/scripts/auto-update.sh >> /home/antonio/deploy.log 2>&1') | crontab -
```

Conferir o servidor:

```sh
crontab -l                          # deve ter a linha do scripts/auto-update.sh
tail ~/deploy.log                   # últimas publicações e erros
systemctl status gestao5s --no-pager
```

### Página de manutenção

Enquanto o app não responde (no reinício de uma publicação, ou se cair), o Apache mostra a
página de [deploy/manutencao/](deploy/manutencao/) no lugar do "Service Unavailable" padrão. Ela
mostra a etapa da publicação, quanto falta (pela duração da publicação anterior) e recarrega
sozinha quando o app volta. O `scripts/deploy.sh` copia a página para a pasta do Apache e grava
o andamento em `status.json` a cada etapa. Configuração, uma vez (com `sudo`):

```sh
# pasta servida pelo Apache, gravável pelo antonio (o deploy escreve nela)
sudo mkdir -p /var/www/gestao5s-manutencao
sudo chown antonio:antonio /var/www/gestao5s-manutencao
cp /home/antonio/app_gestao-e-auditoria-5s/deploy/manutencao/* /var/www/gestao5s-manutencao/
```

No `<VirtualHost>` do app, **antes** do `ProxyPass /`:

```apache
Alias /manutencao /var/www/gestao5s-manutencao
<Directory /var/www/gestao5s-manutencao>
    Require all granted
</Directory>
ProxyPass /manutencao !
ErrorDocument 502 /manutencao/index.html
ErrorDocument 503 /manutencao/index.html
```

Depois `sudo apache2ctl configtest && sudo systemctl reload apache2`. Para ver a página sem
derrubar o app: abra `https://<endereço>/manutencao/`. Outra pasta: defina `MAINT_DIR` para o
deploy.

## Migração a partir do Supabase (Lovable)

O backup do Supabase (`pg_dump` em formato custom, ex. `database/gestao-e-auditoria-5s_261105.backup`)
é a **única fonte** da migração: os exports CSV não trazem as contas de login com as senhas.
A importação mantém ids e senhas — cada pessoa continua entrando com a senha que já usava.

### Ensaio (repita quantas vezes quiser)

```sh
# 1. Banco novo com o schema
createdb gestao5s
DATABASE_URL=postgres://.../gestao5s npm run db:setup

# 2. Staging com o backup completo (erros sobre extensões/papéis do Supabase são esperados)
createdb supabase_dump
pg_restore --no-owner --no-privileges -d supabase_dump database/gestao-e-auditoria-5s_261105.backup

# 3. Copiar os dados (confere a contagem de cada tabela no fim)
SOURCE_DATABASE_URL=postgres://.../supabase_dump DATABASE_URL=postgres://.../gestao5s \
  npm run db:migrate-from-supabase            # use -- --replace para importar de novo por cima

# 4. Fotos (precisa da chave de serviço do projeto antigo)
SOURCE_SUPABASE_URL=https://<projeto>.supabase.co SOURCE_SUPABASE_SERVICE_KEY=... \
  npm run storage:import                       # -- --dry-run só lista; pula as que já existem
```

O passo 4 baixa só as fotos que algum registro usa e lista as que falharem. Sem a chave de
serviço, o app funciona e as fotos antigas aparecem como indisponíveis; dá para copiá-las depois
(ou baixar pela tela antiga e colocar em `STORAGE_DIR/<bucket>/<storage_path>`).

Depois do ensaio: suba o app (`npm start`), entre com usuários reais, percorra as telas e faça uma
auditoria e uma nota de manutenção pelo QR num celular.

### Virada

1. Pare o uso do app no Lovable e gere um **backup novo** do Supabase.
2. Repita os passos 2–4 no banco de produção (`--replace` se ele já tiver o ensaio).
3. Aponte o DNS de `PUBLIC_ORIGIN` para o servidor.
4. Se o domínio mudou, **reimprima os QR codes** (telas QR Codes e Manutenção › QR Codes).

Até o passo 3 o app antigo continua intacto: para voltar atrás, basta não trocar o DNS.

## Backup

`scripts/backup.sh` copia o banco (`pg_dump`) e as fotos (`STORAGE_DIR`) e envia tudo para a nuvem
com o [rclone](https://rclone.org), que fala com Google Drive, OneDrive, S3 e outros.

| O quê | No servidor                                        | Na nuvem (`BACKUP_REMOTE`)                          |
| ----- | -------------------------------------------------- | --------------------------------------------------- |
| Banco | `~/backups/gestao5s/gestao5s-<data>.dump`, 14 dias | `banco/`, um arquivo por dia, 90 dias               |
| Fotos | a própria `STORAGE_DIR`                            | `fotos/`, só as novas a cada dia; nada é apagado lá |

Um backup antigo só é apagado depois de o novo estar salvo. Sem `BACKUP_REMOTE`, o script avisa e
guarda só o banco no próprio servidor, o que não protege contra a perda do servidor.

### Tela "Backup" (Administração › Backup, só administradores)

Mostra a situação (em dia, atrasado, falhou, nunca feito), o histórico das últimas execuções e o
botão **Fazer backup agora**. Também ajusta o horário do backup diário, o destino na nuvem, os
prazos de retenção e o e-mail de alerta; **Testar acesso à nuvem** confere se o servidor alcança a
conta. O que é salvo na tela fica em `~/backups/gestao5s/backup.conf` e vale mais que o
`/etc/gestao5s.env`.

Duas coisas continuam sendo feitas no servidor, abaixo, uma vez: autorizar a conta da nuvem
(`rclone config`) e criar a linha do cron. A tela avisa enquanto o cron não estiver chamando a
rotina. Restaurar também é só pelo servidor.

### Google Drive pela tela (sem `rclone config`)

O painel **Google Drive** da tela "Backup" recebe o link da pasta e uma credencial do Google, faz o
login pelo navegador e grava sozinho o remoto `gestao5s-drive` no arquivo do rclone
(`~/.config/rclone/rclone.conf`). O servidor só precisa ter o rclone instalado.

A credencial é criada uma vez em `console.cloud.google.com`, por qualquer conta Google:

1. Crie um projeto e ative a **Google Drive API** (APIs e serviços › Biblioteca).
2. Em **Tela de consentimento OAuth**: público **Interno** (Google Workspace) ou **Externo** com
   **Publicar app** (em "teste", o login vence a cada 7 dias).
3. Em **Credenciais › Criar credenciais › ID do cliente OAuth**, tipo **Aplicativo da Web**. Em
   "URIs de redirecionamento autorizados", cadastre o endereço que a tela mostra
   (`<PUBLIC_ORIGIN>/api/backup/google/callback`).
4. Cole na tela o **ID do cliente** e a **Chave secreta**, junto com o link da pasta, e clique em
   **Conectar ao Google Drive**. Entre com a conta que tem permissão de editor na pasta.

O ID e a chave só são pedidos na primeira conexão: depois ficam guardados no arquivo do rclone e a
tela pede apenas o link da pasta (para trocar de pasta ou de conta). Para a tela nunca pedir, defina
`GOOGLE_OAUTH_CLIENT_ID` e `GOOGLE_OAUTH_CLIENT_SECRET` no `/etc/gestao5s.env` e reinicie o app.

O Google só aceita o retorno do login em endereço `https` com domínio: o `PUBLIC_ORIGIN` precisa
ser assim. O backup vai para a subpasta `gestao5s` da pasta do link (`banco/` e `fotos/`).

### Ligar no servidor (uma vez)

Para outra nuvem que não o Google Drive pela tela, o remoto é criado à mão:

```sh
sudo apt install rclone
rclone config                 # crie um remoto, ex. "gdrive" (Google Drive, OneDrive, S3...)
rclone lsd gdrive:            # confere o acesso
```

O servidor não tem navegador: no Google Drive e no OneDrive, responda **n** em "Use auto config?" e
rode no seu PC o comando `rclone authorize` que ele mostrar. Rode o `rclone config` como o usuário
do cron (`antonio`).

Informe o destino e o e-mail de alerta na tela "Backup" ou em `/etc/gestao5s.env` (as demais opções
estão no [.env.example](.env.example)):

```sh
BACKUP_REMOTE=gdrive:backups/gestao5s
BACKUP_ALERT_EMAIL=voce@empresa.com.br     # recebe um e-mail se o backup falhar (precisa do SMTP)
```

Rode uma vez à mão e depois crie a linha do cron:

```sh
bash scripts/backup.sh
rclone ls gdrive:backups/gestao5s | head     # o .dump e as fotos devem aparecer
(crontab -l 2>/dev/null; echo '*/10 * * * * bash /home/antonio/app_gestao-e-auditoria-5s/scripts/backup.sh --agendado >> /home/antonio/backup.log 2>&1') | crontab -
```

O cron chama a rotina a cada 10 minutos, mas com `--agendado` ela só faz o backup uma vez por dia,
na primeira chamada a partir do horário escolhido na tela "Backup" (ou `BACKUP_TIME`; padrão 02:30,
no relógio do servidor). Trocar o horário não exige mexer no cron. Se o servidor estava desligado
na hora, o backup do dia roda quando ele voltar. Se o backup agendado falhar, a próxima tentativa
automática é no dia seguinte; antes disso, use o botão da tela ou `bash scripts/backup.sh`.

Conferir: `tail ~/backup.log` (cada execução termina com `backup concluído` ou `BACKUP FALHOU`).

O backup tem hashes de senha e CPFs: use uma pasta da nuvem que só a TI acessa. Para guardá-lo
cifrado, crie no `rclone config` um remoto do tipo `crypt` sobre o primeiro e aponte o
`BACKUP_REMOTE` para ele; guarde a senha do `crypt` fora do servidor, sem ela o backup não abre.

O `/etc/gestao5s.env` **não** entra no backup. Guarde uma cópia dele num cofre de senhas.

### Restaurar

```sh
sudo systemctl stop gestao5s
bash scripts/restore.sh                  # backup mais recente da nuvem: banco e fotos
npm run db:setup
sudo systemctl start gestao5s
```

`bash scripts/restore.sh caminho/arquivo.dump` restaura um dia específico (baixe antes com
`rclone copy gdrive:backups/gestao5s/banco/<arquivo> .`), `--so-banco` não mexe nas fotos. O script
mostra o banco de destino e pede para digitar `RESTAURAR`. A restauração do banco é uma transação
só: se falhar, o banco fica como estava.

**Servidor novo:** instale Node, PostgreSQL e rclone, clone o projeto, recrie o `/etc/gestao5s.env`
e o remoto do rclone, crie o banco vazio (`createdb gestao5s`, usuário dono do banco e com
`CREATEROLE`) e siga os passos acima.

**Voltar a um backup anterior a uma mudança de schema** (uma versão do app que criou tabelas):
restaure num banco novo e vazio, não por cima do atual, porque o que foi criado depois do backup
não é removido.

Teste a restauração de tempos em tempos num banco de ensaio
(`DATABASE_URL=postgres://.../ensaio STORAGE_DIR=/tmp/fotos bash scripts/restore.sh`): backup que
nunca foi restaurado não é garantia.

## Operação

- `.env` e `database/` estão no `.gitignore`: o backup tem hashes de senha e segredos.
