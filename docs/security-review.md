# Varredura de segurança — The Oracle Bot

> Data da varredura: 2026-05-23 · Escopo: código do bot, dashboard e wrapper do Bullpen.
> Contexto: ferramenta local single-user que **movimenta dinheiro real** via Bullpen CLI.
> O usuário pretende publicar numa **VPS** no futuro — itens marcados **[VPS]** viram
> obrigatórios antes desse passo.
>
> **Status na v0.8.0:** vários itens [VPS] desta varredura já foram implementados — proteção
> CSRF por `Origin` allowlist, **rate-limit** (token bucket) nos endpoints, **whitelist de
> env** no spawn do bot, headers de segurança (CSP/X-Frame-Options/…) e aviso de permissão do
> `.env`. Marcados com ✅ abaixo. O gate que **continua aberto** é autenticação + TLS antes de
> expor o painel além do loopback.

## O que está seguro

- **Sem segredos no repo.** Não há chave privada/seed/token em código rastreado. A auth com a Polymarket é toda do binário `bullpen` (externo). `.env` (com segredos) e `data/` são gitignorados e nunca foram commitados. `.env.example` é template limpo.
- **Sem injeção de shell.** `runBullpen` (`src/bullpen/exec.ts:66`) usa `execa(bin, args)` com **array de argumentos e sem `shell`** — metacaracteres (`;`, `$()`, `|`) não são interpretados. Responses externos são validados por zod (`src/bullpen/schemas.ts`).
- **Travas de valor server-side.** A aposta recebida em `POST /api/start` é clampada a `[0.25, 5]` no servidor (`src/dashboard/server.ts`), independente do front.

## Achados

### HIGH — Dashboard sem autenticação exposto na rede  ✅ CORRIGIDO nesta revisão
- **Onde:** `src/dashboard/server.ts` (`app.listen`).
- **Antes:** escutava em `0.0.0.0` (todas as interfaces) **sem autenticação**. Qualquer dispositivo na rede local podia chamar `POST /api/start` / `POST /api/stop` (sobem/derrubam o bot = dinheiro real) e ler carteira/posições/logs via `GET /api/stats`, `/api/positions`, `/api/log`, `/api/activity`. Sem auth, CORS ou CSRF.
- **Correção aplicada:** bind agora usa `config.dashboardHost` (env `DASHBOARD_HOST`), **default `127.0.0.1`** — fechado para a rede por padrão, sem perda de uso na máquina local. Um `logger.warn` dispara se o host não for loopback.
- **[VPS] Pendente:** numa VPS, **não** basta trocar para `0.0.0.0`. Antes de expor é obrigatório: (a) autenticação (token/bearer) nos endpoints, e (b) TLS + reverse proxy (Caddy/nginx) **ou** acesso só via túnel SSH. Sem isso, a API de dinheiro fica aberta à internet.

### LOW/MED — Argument injection no Bullpen (não é shell injection)
- **Onde:** args vindos de dados externos (wallet do leaderboard, `slug`, `outcome`, `condition_id`) entram em `runBullpen([...])` em `src/bot/{trades,copier,redeemer}.ts`.
- **Risco:** sem shell, o pior caso é um valor começando com `--` ser interpretado como flag pelo parser do bullpen. Baixo (dados vêm da API da Polymarket, semi-confiável, e são strings validadas por zod), mas é defesa-em-profundidade.
- **Recomendação [VPS]:** validar wallet com `^0x[a-fA-F0-9]{40}$` e rejeitar `slug`/`outcome`/`condition_id` com caracteres inesperados antes de passar ao bullpen.

### LOW — Higiene (aceitável para uso local; revisar antes de VPS)
- **Env herdado pelo filho:** ✅ **CORRIGIDO (v0.8.0)** — `process-manager.ts` agora filtra o ambiente do bot por uma **whitelist** (`BOT_ENV_WHITELIST`) antes do spawn, em vez de repassar todo `process.env`.
- **Modo de arquivos:** `data/bot.pid` e snapshots gravados com 0644. Considerar `0600` para o que tiver dado de carteira. **[VPS]** (parcial: o dashboard já **avisa** se o `.env` estiver com permissão > 0600.)
- **Log de args:** `exec.ts` faz `logger.debug({ args })` — em nível debug, wallets aparecem no log. Off por padrão; evitar logar args sensíveis.
- **Sem rate-limit:** ✅ **CORRIGIDO (v0.8.0)** — token bucket por IP nos endpoints (POSTs e os GETs de log/activity/leaders); `/api/stop` é isento (kill switch).
- **CSRF:** ✅ **ADICIONADO (v0.8.0)** — POST/PUT/PATCH/DELETE exigem header `Origin` na allowlist (loopback + `DASHBOARD_ALLOWED_ORIGINS`), senão `403`.
- **Bot não re-valida envs:** confia em `COPY_AMOUNT_USD`/`MAX_MARKET_DURATION_DAYS` recebidos. O dashboard clampa antes; reforçar clamp no `config.ts` é defesa-em-profundidade.

## Checklist antes da VPS
- [ ] Autenticação nos endpoints (token) + TLS (reverse proxy) **ou** túnel SSH; só então `DASHBOARD_HOST=0.0.0.0`.
- [ ] Validar wallet/slug/outcome antes do bullpen.
- [x] ✅ Whitelist de env no spawn do bot (v0.8.0). Modos `0600` em pid/snapshot: pendente.
- [x] ✅ Rate-limit nos endpoints (v0.8.0).
- [x] ✅ Proteção CSRF por `Origin` allowlist nos POSTs (v0.8.0).
