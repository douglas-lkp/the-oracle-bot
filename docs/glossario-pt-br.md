# Glossário pt-BR — the-oracle-bot

Regra geral: **texto visível ao usuário e mensagens de log são em pt-BR**.
Identificadores de código (variáveis, funções, types, chaves de enum, classes CSS,
`data-*`) ficam em inglês — não traduzir.

Antes de adicionar texto novo a uma view, banner, badge, header de tabela, mensagem
de log ou string de erro retornada pela API, consulte este glossário. Se o termo
não estiver listado e há tradução natural, traduza; se for jargão protocolar ou
identificador, mantenha em inglês.

---

## Onde aplicar

- Strings em `src/dashboard/frontend/**/*.jsx`, `src/dashboard/public/*.html`,
  `src/dashboard/public/app.js` (renderização legacy)
- Mensagem (último arg) de `logger.info/warn/error/debug/fatal(...)` em qualquer
  arquivo de `src/bot/` e `src/dashboard/`
- Campo `error` em respostas JSON da API (vaza pro banner do painel)
- Atributos `data-label="..."` (são renderizados no mobile via CSS)

## Onde NÃO aplicar

- Nomes de variáveis, funções, types, interfaces, parâmetros
- Chaves de objetos/maps quando são enum interno ou vêm da API/backend
  (ex.: `STATUS_LABEL = { filled: "preenchida", ... }` — chave em inglês, valor em pt)
- Classes CSS e seletores
- `data-sort-key`, `data-filter`, `data-view` (chaves técnicas)
- Comentários de código que documentam algoritmo (use o termo que comunicar melhor)
- Nomes de arquivos, diretórios, endpoints, variáveis de ambiente
- Saída textual ecoada de processos externos (stderr/stdout da Bullpen CLI, etc.)

---

## Traduções canônicas

Decisões já aplicadas no código. Use exatamente esta forma em texto novo.

### UI (dashboard)

| Inglês | pt-BR | Contexto |
|---|---|---|
| YTD | Ano | seletor de período do gráfico de P&L |
| filled | executada(s) | concordância de gênero com "compra" |
| FILL (tag) | EXECUTADA | tag de atividade no histórico |
| ROI / edge per turn | edge por giro | label do KPI de P&L marcado a mercado por dólar girado (substitui o antigo gauge "taxa de execução") |
| turnover (notional comprado) | giro | "$X girados" no KPI edge por giro; é o notional de compra (= "Volume negociado") |
| mirrors | espelhamentos | unidade do widget de atividade |
| buy / buys | compra / compras | em texto corrido (BUY/SELL maiúsculos viram COMPRA/VENDA — ver abaixo) |
| Cash | Dinheiro | label de saldo livre |
| Outcome | Opção | header de coluna (resultado escolhido na aposta) |
| dashboard | painel | quando aparecer em texto |
| statement | extrato | nome da 5ª aba (extrato bancário) |
| balance | saldo | coluna do extrato (aporte + resultado realizado) |
| deposit | depósito | crédito on-chain (aporte) no extrato |
| expired / loss | perda | tipo de lançamento do extrato (posição que expirou a zero) |
| failed (trade/registro) | falhado(a) | adjetivo em prosa ("trades falhados", "registros falhados"); a tag de status segue `falhou` (ver STATUS_LABEL) |
| purge (registros falhados) | limpar | botão/ação que apaga os trades falhados da tabela |
| immediate markets | mercados imediatos | nome da regra de reserva p/ mercados de vencimento curto (Trade avançado) |
| reserve (capital) | reserva | fatia da banca dedicada aos mercados imediatos; evite "track" — use "compras normais (não) invadem a reserva" |
| free cash | saldo livre | banca disponível p/ compras normais (banca − reserva − exposição); evite "caixa"/"pool" |

### Logs e mensagens internas

| Inglês | pt-BR | Notas |
|---|---|---|
| tick | ciclo | **regra forte**: toda ocorrência em texto livre vira ciclo |
| loop (principal do bot) | ciclo principal | distingue do `tick`/`ciclo` individual |
| bankroll | banca | termo financeiro pt-BR perfeito |
| stale (snapshot, dado) | desatualizado | |
| wallet (em texto) | carteira | mantenha `wallet` em identificadores e nomes de campos |
| bootstrap (a etapa) | inicialização | |
| casing (case sensitivity) | caixa | "migração de caixa", "diferença de caixa" |
| parsing | análise | "shares=0 na análise" |
| retry | nova tentativa | substantivo: "nova tentativa após o cooldown" |
| short-circuit (em texto) | encerramento antecipado / curto-circuito | só traduzir quando estiver em texto livre |
| background | segundo plano | "em segundo plano" |
| skip-list (em texto) | lista de exclusão | manter o nome do arquivo `data/redeem-skip.json` |
| redeemable | resgatável | termo do Polymarket; tradução já consolidada |
| preflight | verificação prévia | |
| fill (operação de preencher dados — não trade) | preenchimento | só nesse sentido genérico |

### Enums e siglas mantidos com mapeamento bilíngue

Quando a chave do enum vem de protocolo/API externa, **mantenha a chave em inglês
e traduza apenas o valor**:

```js
const STATUS_LABEL = { filled: "preenchida", partial: "parcial", failed: "falhou",
                       redeem: "resgate", unknown: "?" };
const SIDE_LABEL   = { buy: "COMPRA", sell: "VENDA" };
```

---

## Termos mantidos em inglês

### Identificadores de protocolo (sagrado, nunca traduzir)

- **Sinais POSIX**: `SIGTERM`, `SIGKILL`, `SIGINT`
- **Eventos Node**: `uncaughtException`, `unhandledRejection`, `exit`
- **Flags da Bullpen CLI**: `--on-chain-fallback`, etc.
- **Tickers de token**: `USDC.e`, `pUSD`, `USDC`
- **Endpoints/fontes Bullpen**: `data leaderboard`, `discover traders`, `/activity`,
  `/positions`
- **Variáveis de ambiente**: `BULLPEN_READ_ONLY`, etc.
- **Nomes de campos da API Bullpen**: `endDates`, `conditionId`, `sharesFilled`, etc.

### Operações com nome próprio no projeto

- `wrap`, `wrapper`, `wrapando` — operação de USDC.e → pUSD da Bullpen.
  Documentada em [docs/architecture.md](docs/architecture.md) e nos comentários
  de [src/bot/wrapper.ts](src/bot/wrapper.ts). Traduzir destrói rastreabilidade.
- `on-chain` / `off-chain` — jargão crypto sem tradução natural

### Jargão de segurança/devops consagrado em pt-BR técnico

- `fail-open`, `fail-close` — termos exatos da literatura
- `snapshot` — consagrado no devops/finance pt-BR (e é nome do arquivo
  `data/wallet-snapshot.json`)
- `cache` — já é palavra do pt-BR
- `cooldown` — comum em pt-BR técnico

### Jargão de trading/apostas

- `edge` — vantagem estatística esperada por aposta; jargão sem tradução de 1 palavra
  ("vantagem"/"margem" perdem o sentido). Usado no rótulo do KPI **edge por giro**
  (P&L marcado a mercado ÷ notional comprado).

### Eco de mensagens externas

Strings que **vêm** da Bullpen CLI ou de outra fonte upstream **não traduzir** —
quebra grep e correlação com logs externos. Exemplo:
- `"Insufficient pUSD; wrap required"` — mensagem da CLI; nunca alterar.

### Estilísticos

- `Jack In` — nome da aba de configuração (estilístico, decisão do produto)
- `The Oracle` — nome do produto

---

## Workflow ao adicionar texto novo

1. Está em um lugar que vai pro usuário ou pro log? **Sim** → pt-BR.
2. O termo está neste glossário? Use a forma canônica.
3. É um identificador (variável, classe CSS, chave de enum, nome de campo da API)?
   **Mantenha em inglês**.
4. É um termo técnico que não está aqui e tem tradução natural? Traduza e
   **adicione a este glossário no mesmo commit**.
5. É jargão protocolar (sigla, ticker, evento, sinal)? Mantém em inglês.

## Exceções e gerúndios

- Para `filled/executada`, fazer concordância de gênero com o substantivo:
  `"{N} compra(s) executada(s)"`, não `"{N} compras executadas"` fixo.
- Para gerúndios derivados de termos preservados, aceita-se a forma híbrida:
  `wrapando`, `wrap concluído`. Não inventar tradução forçada.
