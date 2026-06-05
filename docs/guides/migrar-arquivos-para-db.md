# Runbook autônomo: migrar v0.2.0 (file-based) → v1.0.0 (MySQL)

> **Para quem lê isto:** este guia é um **runbook para o agente (Claude Code)**, não para o
> humano. O usuário fez `git pull`, abriu o Claude Code na raiz do repo e disse algo como
> *"rode o guide de migração"*. A partir daqui **você** (agente) executa tudo de ponta a
> ponta: instala dependências, sobe Docker + MySQL, cria o banco, aplica migrations e
> converte o estado de `data/*.json` → MySQL via backfill. O usuário senta e espera.
>
> **Contrato de autonomia:** faça tudo que for seguro e determinístico sem perguntar.
> **Pare e pergunte ao usuário SÓ** nos 3 pontos marcados com 🛑 (segredo não-derivável,
> aprovação do gate de reconciliação, e o `mv` irreversível). Tudo que for idempotente,
> rode sem pedir. Se um passo falhar, **pare, mostre o erro cru e diagnostique** — não
> mascare nem invente número (REGRAS 3/5 do `CLAUDE.md`).

---

## Modelo mental (leia antes de começar)

- **Arquitetura-alvo:** MySQL 8 é a **fonte única** de estado (cutover DB-only). O bot e o
  dashboard fazem `SELECT 1` no boot e morrem se o banco não estiver de pé e migrado. Logo
  a ordem é rígida: **banco no ar → migrado → backfill → só então subir bot/dashboard**.
- **O que o backfill faz** (`src/db/backfill.ts`, `npm run db:backfill`): (1) importa
  `trades.json`+`trades.jsonl`, `positions.json`, `seen.json`, `pnl-history.jsonl`,
  `redeem-skip.json` para o MySQL (idempotente, `ON DUPLICATE KEY`); (2) **descarta os
  redeems do arquivo** e os **reconstrói da atividade on-chain autoritativa** (Bullpen CLI),
  recriando winners/perdas/abertas — inclusive as **perdas que não geram evento on-chain**
  (corrige o viés de sobrevivência). Imprime um relatório de reconciliação e **PARA**.
  **Não dispara trade.**
- **Idempotência:** migrations e a maior parte do backfill são idempotentes (IDs
  determinísticos, `ON DUPLICATE KEY`/`INSERT IGNORE`). **Exceção:** `pnl-history` é append
  puro — re-rodar o backfill **duplica a série** de snapshots. Se precisar re-rodar o
  backfill por completo, **trunque a tabela `pnl_snapshots` antes** (instrução no passo 8).
- **Onde está o estado antigo:** os arquivos `data/*.json` da instalação v0.2.0. Pode ser o
  `data/` deste mesmo checkout (se o usuário deu `git pull` por cima da instalação antiga)
  ou uma pasta separada apontada por `DATA_DIR`. Você vai localizar isso no passo 6.

---

## Passo 0 — Preflight: detectar o ambiente

Rode e **interprete** a saída antes de seguir. Não instale o que já existe.

```bash
node -v                 # precisa >= 20 (engines do package.json)
npm -v
docker --version        # precisa do Docker Engine
docker compose version  # precisa do plugin compose v2
bullpen status          # precisa estar "Logged in" com wallet ativa
git rev-parse --show-toplevel   # confirme que está na raiz do repo
```

Decisão:

- **Node < 20 ou ausente** → pare e avise o usuário (não troque a versão de Node dele à
  revelia; sugira `nvm install 20`).
- **Docker ausente** → no macOS, peça para o usuário instalar/abrir o **Docker Desktop**
  (não dá pra `apt install` no Mac). Em Linux/VPS, o guia `mysql-setup.md` tem o
  `apt install -y docker.io docker-compose-plugin`. Não tente instalar Docker no macOS via
  shell — 🛑 avise e pare.
- **Docker instalado mas daemon não está rodando** (`Cannot connect to the Docker daemon`)
  → peça para abrir o Docker Desktop e aguarde; reteste com `docker info`.
- **`bullpen` ausente ou não-logado** → o backfill **precisa** da Bullpen CLI autenticada
  (lê a atividade on-chain read-only). Se faltar, siga `README.md` §1–2
  (`npm i -g @bullpenfi/cli` + `bullpen setup`) — mas isso exige interação do usuário (login
  no browser), então 🛑 pare e instrua.

---

## Passo 1 — Instalar dependências do projeto

```bash
npm install          # instala mysql2, tsx, etc. (idempotente)
```

Esperado: termina sem erro. `npm ci` também serve se já houver `package-lock.json` íntegro
e você quiser um install limpo.

---

## Passo 2 — Garantir o `.env` com segredos

O `.env` é **gitignored**. Crie a partir do exemplo se não existir, e preencha o que falta
**sem sobrescrever** valores já presentes.

```bash
cp -n .env.example .env   # -n: não sobrescreve um .env existente
chmod 600 .env            # o painel reclama se estiver world-readable
```

Agora garanta as chaves abaixo. **Gere senhas fortes você mesmo** (são internas ao Docker +
app, não precisa perguntar ao usuário):

- `DB_PASSWORD` — senha do usuário `oracle` do app. Se estiver vazia, gere com
  `openssl rand -base64 24` e grave.
- `MYSQL_ROOT_PASSWORD` — senha do root (usada só pelo compose). Idem: gere se vazia.
- `DB_HOST=127.0.0.1`, `DB_PORT=3306`, `DB_USER=oracle`, `DB_NAME=the_oracle_bot` — já vêm
  do exemplo; confirme.

> ⚠ **Ordem importa:** se o volume `oracle-mysql-data` **já existe** de uma tentativa
> anterior, o MySQL **ignora** `MYSQL_*` do compose (só aplica na 1ª inicialização do
> volume). Se você gerar uma senha nova agora mas o volume for antigo, a conexão vai falhar
> com `Access denied`. Cheque com `docker volume ls | grep oracle-mysql-data`. Se existir e
> você não souber a senha antiga, ou recupere-a, ou (com 🛑 confirmação do usuário, pois
> **apaga dados do banco**) faça `docker compose -f infra/docker-compose.mysql.yml down -v`
> para recriar limpo. **Nunca** rode `down -v` sem confirmação explícita.

Para preencher uma chave vazia preservando o resto do arquivo, edite a linha
correspondente (ex.: `DB_PASSWORD=` → `DB_PASSWORD=<gerado>`). Não reescreva o `.env`
inteiro às cegas.

---

## Passo 3 — Subir o MySQL

A partir da **raiz do repo** (o compose lê o `.env` da raiz):

```bash
docker compose -f infra/docker-compose.mysql.yml up -d
docker compose -f infra/docker-compose.mysql.yml ps    # aguarde STATUS "healthy"
```

O container cria automaticamente o banco `DB_NAME` e o usuário `DB_USER` com privilégios
só nesse banco (inclui CREATE/ALTER → roda migrations). **Espere o healthcheck** antes de
seguir — não basta "Up", precisa "healthy". Se demorar, veja os logs até
`ready for connections`:

```bash
docker compose -f infra/docker-compose.mysql.yml logs --tail=30 mysql
```

Falhas comuns: `MYSQL_ROOT_PASSWORD`/`DB_PASSWORD` vazios (o compose falha de propósito) →
volte ao passo 2.

---

## Passo 4 — Aplicar as migrations

```bash
npm run db:migrate    # aplica migrations/*.sql na ordem (0001 → 0004)
npm run db:migrate    # RODE 2x: a 2ª deve dizer "Nada a aplicar" (prova idempotência)
```

Confira o schema (use a `DB_PASSWORD` do `.env`):

```bash
docker exec -i oracle-mysql sh -c \
  'exec mysql -uoracle -p"$MYSQL_PASSWORD" the_oracle_bot -e "SHOW TABLES;"'
```

Deve listar: `markets, operations, positions, pnl_snapshots, bot_events, seen, redeem_skip,
deposits, deposits_scan_state, immediate_state, schema_migrations` (o que importa é que
`SHOW TABLES` retorna o conjunto completo e não erra).
Se faltar tabela, **pare** e mostre a saída do `db:migrate`.

---

## Passo 5 — Sanidade do código (rápida, opcional mas recomendada)

```bash
npm run typecheck     # tsc --noEmit — deve passar
```

Não rode `npm run lint` (quebrado repo-wide, não é gate). `npm test` se auto-pula sem
`DB_TEST_URL`, então não prova nada do DB aqui — pule ou rode só se quiser.

---

## Passo 6 — Localizar os arquivos legados (`data/*.json`)

O backfill lê de `DATA_DIR` (default `./data`). Determine onde está o estado da v0.2.0:

```bash
ls -la data/trades.json data/trades.jsonl data/positions.json \
       data/seen.json data/pnl-history.jsonl data/redeem-skip.json 2>/dev/null
```

- **Se os arquivos existem em `./data`** → ótimo, `DATA_DIR` default serve. Siga.
- **Se `./data` está vazio/ausente** → a instalação antiga está em outra pasta. 🛑
  **Pergunte ao usuário o caminho absoluto da instalação v0.2.0** (você usará
  `DATA_DIR=/caminho/antigo/data` nos comandos abaixo). Confirme listando os arquivos lá
  antes de prosseguir.
- **Se não há arquivos legados em lugar nenhum** → o usuário nunca rodou a v0.2.0; não há
  o que migrar. Avise que basta usar o banco recém-criado e **pule** os passos 7–9.

> Daqui em diante, onde aparecer `DATA_DIR=…`, use `./data` se os arquivos estão aqui, ou o
> caminho que o usuário deu. Para encurtar, exporte: `export DATA_DIR=/caminho/antigo/data`.

---

## Passo 7 — Configurar o backfill no `.env`

Garanta no `.env`:

- `BACKFILL_WALLET` — a carteira Polymarket do usuário (a mesma do bot). **Sem ela o
  backfill não puxa atividade on-chain.** Tente derivar automaticamente:

  ```bash
  bullpen polymarket wallet-audit --output json 2>/dev/null   # procure o endereço da wallet
  # ou: bullpen status
  ```

  Se conseguir extrair o endereço (`0x…`), grave em `BACKFILL_WALLET`. Se **não** conseguir
  com confiança, 🛑 **pergunte ao usuário o endereço da carteira**. Não chute.
- `BACKFILL_APORTE_USD` — deixe `0` (default). Na release pública `KNOWN_DEPOSITS` está
  vazio em `backfill.ts`, então o seed de depósitos é no-op e o guard anti-drift passa
  (soma 0 == aporte 0). O cross-check patrimônio−aporte do relatório usará 0 como aporte;
  é informativo, não bloqueia.
- `BACKFILL_DB_URL` / `DB_TEST_URL` — **deixe vazios** para gravar no banco de produção
  (`config.db` → `the_oracle_bot`). Só preencha se o usuário pedir explicitamente para
  ensaiar num banco isolado primeiro.

---

## Passo 8 — Backfill em DRY-RUN (não grava, não conecta no DB)

Rode primeiro o ensaio. Ele puxa on-chain, lê os arquivos e **projeta** o resultado sem
tocar no banco:

```bash
DATA_DIR=${DATA_DIR:-./data} npm run db:backfill -- --dry-run
```

Leia o relatório inteiro. Você precisa conferir, em ordem:

1. **Cabeçalho** — `Wallet` correta e `Banco-alvo: —` (dry-run não conecta).
2. **WINNERS / PERDAS reconstruídas / ABERTAS** — números plausíveis; perdas reconstruídas
   aparecendo (esse é o ponto: o arquivo enviesado não as tinha).
3. **CANDIDATOS DE BAIXA CONFIANÇA (sinalizados, NÃO gravados)** — cada `⚠` é um caso que o
   backfill se recusou a gravar (BUY sem `condition_id`, REDEEM sem BUY para derivar custo,
   SELL on-chain que quebra a premissa de perda-a-zero, posição aberta sem custo). **Para
   cada um, entenda o porquê.** Se houver muitos ou algo estranho, investigue antes de
   gravar — não é normal ter dezenas.
4. **Tabela RECONCILIAÇÃO arquivo-vs-DB** — compare as colunas. Diferenças esperadas:
   `losers`/`closedTrades` maiores no DB (perdas reconstruídas), `winners` batendo.
5. 🛑 **GATE DE RECONCILIAÇÃO (REGRA 4) — este é o ponto de parada obrigatório.** No bloco
   *"P&L RECONCILIADO — dois métodos"*, a linha **`Divergência entre métodos`** deve ser
   **`✓ < $5`**. Se for **`✗ ≥ $5`**, **não grave**: pare, mostre o relatório ao usuário e
   investiguem juntos. A linha *"Realizado vs relatório 2026-05-28 (−18 a −21)"* é uma banda
   **específica do autor** (douglas) — para outro usuário ela vai mostrar "fora da banda" e
   **isso é esperado/irrelevante**; ignore-a. O que vale é a divergência < $5 e os flagged
   entendidos.

**Apresente ao usuário um resumo do dry-run** (winners, perdas reconstruídas, abertas,
divergência, e os flagged) e **peça aprovação explícita para gravar**. Só siga ao passo 9
com o "ok".

> Se for necessário **re-rodar o backfill por completo** depois (não só dry-run), lembre:
> `pnl_snapshots` é append puro. Antes de um segundo write real, trunque-a:
> ```bash
> docker exec -i oracle-mysql sh -c \
>   'exec mysql -uoracle -p"$MYSQL_PASSWORD" the_oracle_bot -e "TRUNCATE TABLE pnl_snapshots;"'
> ```
> As demais tabelas são idempotentes (IDs determinísticos) — re-rodar não duplica.

---

## Passo 9 — Backfill REAL (grava no MySQL)

Só após o 🛑 ok do gate. Mesmo comando, **sem** `--dry-run`:

```bash
DATA_DIR=${DATA_DIR:-./data} npm run db:backfill
```

Esperado: `Banco-alvo : 127.0.0.1:3306/the_oracle_bot (config.db)`, depois
`→ Importando arquivos → DB…`, `→ Gravando reconstrução…`, e por fim
`BACKFILL concluído.`. Reconfira a divergência no relatório final (agora os números do DB
são reais, não projetados).

---

## Passo 10 — Verificar no banco e no dashboard

Confira que o estado entrou:

```bash
docker exec -i oracle-mysql sh -c \
  'exec mysql -uoracle -p"$MYSQL_PASSWORD" the_oracle_bot \
   -e "SELECT side, status, COUNT(*) n, ROUND(SUM(pnl_realized_usd),2) pnl
       FROM operations GROUP BY side, status ORDER BY n DESC;"'
```

(O nome exato da coluna de PnL pode variar — se a query errar, faça `SHOW COLUMNS FROM
operations;` e ajuste.) Os totais devem casar com o relatório do backfill.

Suba o dashboard só para conferir o P&L (read-only; o dashboard **não** negocia):

```bash
npm run dev:theoracle:db    # painel no banco de produção; ele NÃO sobe o bot sozinho
```

Abra a URL que ele imprimir (default `http://localhost:3000`) e confira winners/perdas/P&L
contra o relatório. **Não suba o bot** como parte da migração — subir o bot é decisão
separada do usuário (dinheiro real). Encerre o dashboard (Ctrl-C) quando terminar a
conferência.

---

## Passo 11 — Aposentar a instalação antiga (🛑 irreversível, só com confirmação)

Depois que o usuário validou o P&L no dashboard e está satisfeito, a instalação v0.2.0 pode
ser aposentada para evitar que alguém rode o bot antigo por engano. **É uma operação manual
e difícil de reverter** — 🛑 **confirme explicitamente com o usuário antes**, e só faça se a
pasta antiga for diferente do checkout atual:

```bash
mv /caminho/da/instalacao-antiga /caminho/da/instalacao-antiga-legacy
```

Se o `git pull` foi feito por cima da mesma pasta (não há instalação separada), **não há
nada para renomear** — apenas confirme que o runtime agora lê só do MySQL (cutover já está
no código) e que os `data/*.json` legados podem ficar onde estão como histórico.

---

## Checklist final (relate ao usuário)

- [ ] Docker + MySQL `healthy` em `127.0.0.1:3306`
- [ ] Migrations aplicadas; 2ª passada disse "Nada a aplicar"
- [ ] Dry-run revisado: divergência **< $5**, flagged entendidos
- [ ] Backfill real concluído; números do DB batem com o relatório
- [ ] P&L conferido no dashboard
- [ ] (se aplicável) instalação antiga renomeada para `-legacy`

Ao final, **resuma para o usuário**: quantos winners/perdas/abertas entraram, o P&L
realizado, a divergência do gate, e qualquer candidato sinalizado que ficou de fora. Não
afirme "migração concluída" se algum gate falhou — relate o estado real.

---

### Referências
- `README.md` §"Migrando da v0.2.0 (file-based)" e §1–6 (setup)
- [`docs/guides/mysql-setup.md`](mysql-setup.md) — Docker/MySQL em detalhe, backup, túnel SSH
- [`src/db/backfill.ts`](../../src/db/backfill.ts) — lógica do backfill e do relatório
- `CLAUDE.md` — REGRAS 3 (viés de sobrevivência), 4 (gate < $5), 5 (não fabricar número)
