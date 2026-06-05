# Setup do MySQL 8.0 (VPS) — the-oracle-bot

Guia passo a passo para provisionar o banco na **VPS** e aplicar as migrations. Dev local
conecta por **túnel SSH** — não precisa de MySQL no Mac.

Decisão de arquitetura: o MySQL é a **fonte única** de estado/journal (cutover DB-only);
banco roda na VPS, bind em `127.0.0.1` (sem auth exposta na rede, mesmo modelo do
dashboard), via Docker Compose (reproduzível).

---

## Estado provisionado (referência)

Configuração de infra esperada na VPS — registro do que deve estar de pé, com
placeholders no lugar de dados do host real:

- **Host:** `<SERVER_HOST>` (VPS pequena, ex.: 4 GB RAM / 1 vCPU). Recomendado ter swap.
- **Swapfile** persistente (`/swapfile` em `/etc/fstab`, `vm.swappiness=10` em
  `/etc/sysctl.d/99-swap.conf`). Rede de segurança contra OOM — sem ele, um pico de RAM
  podia matar o bot (dinheiro real) ou o mysqld. Confirme com `free -h && swapon --show`.
- **Docker instalado** e o **MySQL rodando** via o compose deste repo: `mysqld` com as
  flags esperadas (utf8mb4 / `utf8mb4_0900_ai_ci` / `+00:00` /
  `STRICT_ALL_TABLES,NO_ENGINE_SUBSTITUTION`), escutando em `127.0.0.1:3306`.
- **Usuário do app adicionado ao grupo `docker`** para usar `docker` sem `sudo`.
  ⚠ Só vale em **sessão nova** — relogar o SSH (ou `newgrp docker`).

**Performance Docker vs MySQL nativo:** desprezível pro volume deste bot (poucos trades por
ciclo). O `mysqld` roda no container mas os dados ficam num **volume Docker no disco real**
(`oracle-mysql-data` → `/var/lib/mysql`), persistente a `down`/`up` do container; só somem
com `down -v`.

---

## 1. Pré-requisito: Docker na VPS (uma vez)

```bash
# Ubuntu/Debian
sudo apt update && sudo apt install -y docker.io docker-compose-plugin
sudo systemctl enable --now docker
# (opcional) rodar docker sem sudo:
sudo usermod -aG docker "$USER"   # depois reabra a sessão SSH
docker --version && docker compose version
```

## 2. Configurar segredos no `.env` (na VPS, raiz do repo)

O `.env` é **gitignored** — segredos nunca vão pro repo. Copie do exemplo e preencha:

```bash
cp -n .env.example .env   # se ainda não existir
```

Defina senhas fortes (ex.: `openssl rand -base64 24`):

```ini
DB_HOST=127.0.0.1
DB_PORT=3306
DB_USER=oracle
DB_PASSWORD=<senha-forte-do-app>
DB_NAME=the_oracle_bot
DB_CONNECTION_LIMIT=10
MYSQL_ROOT_PASSWORD=<senha-forte-do-root>   # usada só pelo compose
```

> O container cria automaticamente o banco `DB_NAME` e o usuário `DB_USER` com
> privilégios **somente** nesse banco (inclui CREATE/ALTER/REFERENCES → roda migrations).
> A app nunca usa root.

## 3. Subir o MySQL (a partir da RAIZ do repo)

```bash
docker compose -f infra/docker-compose.mysql.yml up -d
docker compose -f infra/docker-compose.mysql.yml ps      # aguarde STATUS healthy
docker compose -f infra/docker-compose.mysql.yml logs -f mysql   # Ctrl-C ao ver "ready for connections"
```

## 4. Rodar as migrations

```bash
npm ci          # garante mysql2 instalado
npm run db:migrate
```

Esperado na 1ª vez: `→ aplicando: 0001_init.sql` / `✓ aplicada`. **Rode de novo** para
confirmar idempotência:

```bash
npm run db:migrate    # deve dizer "Nada a aplicar"
```

Conferir o schema:

```bash
docker exec -it oracle-mysql mysql -uoracle -p"$DB_PASSWORD" the_oracle_bot \
  -e "SHOW TABLES; SHOW CREATE TABLE operations\G"
```

Deve listar: `markets, operations, positions, pnl_snapshots, bot_events, seen,
redeem_skip, deposits, deposits_scan_state, immediate_state, schema_migrations`.
Confirme nas `CREATE TABLE`: `ENGINE=InnoDB`, `utf8mb4`, colunas `DECIMAL`,
`DATETIME(6)`, e as FKs `fk_ops_market`/`fk_pos_market`.

## 5. Dev local (Mac) — túnel SSH

Sem MySQL no Mac: encaminhe a porta do banco da VPS para o localhost.

```bash
ssh -L 3306:127.0.0.1:3306 <vps>     # deixe aberto em um terminal
```

No `.env` local, `DB_HOST=127.0.0.1` / `DB_PORT=3306` já apontam para o túnel.
(Alternativa offline: subir o mesmo compose no Mac com Docker Desktop.)

### 5.1. Testar o dashboard local apontando no banco dev/teste da VPS

Procedimento padrão para validar uma mudança no painel rodando o **código local**, sem
mexer no PRD. Útil quando a porta 3000 já está ocupada pelo túnel da **UI do PRD**
(`ssh -N -L 3000:localhost:3000 <vps>`).

1. Terminal 1 — túnel SSH só do MySQL (deixe o túnel do PRD em paz):

   ```bash
   ssh -N -L 3306:127.0.0.1:3306 <vps>
   ```

2. Terminal 2 — dashboard local na porta **3001**, no banco de teste. O script
   `dev:theoracle:test` já força `DB_NAME=the_oracle_bot_test` + `BULLPEN_READ_ONLY=1`;
   só falta trocar a porta:

   ```bash
   DASHBOARD_PORT=3001 npm run dev:theoracle:test
   ```

3. Abra **http://localhost:3001**.

Por que é seguro:

- `DASHBOARD_PORT=3001` na linha de comando vence o `.env` (dotenv não sobrescreve env já
  setado) → sem conflito com o túnel do PRD na 3000.
- `:test` aponta no banco isolado `the_oracle_bot_test` (nunca toca prod) e liga
  `BULLPEN_READ_ONLY=1` (guard contra qualquer comando mutating da Bullpen CLI).
- O dashboard sozinho **não** negocia — só o processo do bot negocia, e ele só sobe se você
  clicar para subir na UI. Não suba o bot.

## 6. Backup (recomendado antes do cutover das Fases 5/6)

```bash
# dump pontual
docker exec oracle-mysql sh -c \
  'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction --routines the_oracle_bot' \
  > backup-the_oracle_bot-$(date +%F).sql

# cron diário (crontab -e): 03:15 todo dia
# 15 3 * * * cd /caminho/do/repo && docker exec oracle-mysql sh -c 'exec mysqldump -uroot -p"$MYSQL_ROOT_PASSWORD" --single-transaction the_oracle_bot' > backups/the_oracle_bot-$(date +\%F).sql
```

## 7. Operação

```bash
docker compose -f infra/docker-compose.mysql.yml stop     # parar (mantém dados)
docker compose -f infra/docker-compose.mysql.yml up -d     # subir de novo
docker compose -f infra/docker-compose.mysql.yml down      # remover container (volume PERSISTE)
# ⚠ destrói os dados — só com confirmação explícita:
# docker compose -f infra/docker-compose.mysql.yml down -v
```

---

### Notas de segurança
- Porta publicada só em `127.0.0.1` → não acessível pela internet. Acesso externo só via
  túnel SSH. **Não** mude para `0.0.0.0` sem firewall + senha forte.
- Segredos só no `.env` (gitignored). O compose falha de propósito se
  `MYSQL_ROOT_PASSWORD`/`DB_PASSWORD` estiverem vazios.
- O bot e o dashboard leem/escrevem **só no MySQL** (cutover DB-only): o banco precisa
  estar de pé e migrado antes de subir qualquer um dos dois — o bot faz `SELECT 1` no
  boot e sai com erro se o banco estiver inacessível.
