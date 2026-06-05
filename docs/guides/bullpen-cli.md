# Bullpen CLI — Guia de Implementação Técnica

> Guia interno (para Claude) sobre como usar o **Bullpen CLI** em conjunto com o projeto **The Oracle Bot**.
> Fontes oficiais:
> - https://docs.bullpen.fi/bullpen-cli/overview
> - https://docs.bullpen.fi/bullpen-cli/ai-agent-skills
> - https://docs.bullpen.fi/bullpen-cli/markets-and-trading

---

## 1. Visão geral

Bullpen CLI é uma ferramenta de terminal para **descoberta de mercados, entrada de ordens, portfólio e dados de smart money** em mercados de previsão (foco em **Polymarket**).

Funcionalidades:

- **Markets** — discover, search, price, history, holders, trades
- **Trading** — market/limit buy/sell, cancel, redeem
- **Smart Money** — top traders por P&L
- **Portfolio** — overview por blockchain, atividade
- **Bridge / Points** — utilidades on-chain
- **Scripting** — saída `--output json` para automações
- **AI Agent Skills** — camada que traduz linguagem natural → comandos CLI (integra com **Claude Code** e **Codex CLI**)

Status: **Beta**.

---

## 2. Requisitos e instalação

| SO       | Versão suportada              |
|----------|-------------------------------|
| macOS    | 12+                           |
| Linux    | Ubuntu 20.04+ / Debian 10+    |
| Windows  | 11 via WSL2                   |

### Métodos de instalação

```bash
# Homebrew (recomendado em macOS — este projeto)
brew install BullpenFi/tap/bullpen

# npm global
npm install -g @bullpenfi/cli

# Shell script
curl -fsSL https://cli.bullpen.fi/install.sh | sh
```

Atualização: `bullpen upgrade` (atualiza CLI **e** skills juntos).

Desinstalação: remove `~/.bullpen/` (skills, binário, dados).

---

## 3. Setup e autenticação

### Caminho rápido

```bash
bullpen setup           # wizard integrado: config + login + approvals
bullpen status          # verifica autenticação + saldos
```

### Caminho passo-a-passo

```bash
bullpen config init                    # cria ~/.bullpen/config.toml
bullpen login                          # autentica sessão
bullpen polymarket approve --yes       # approvals ERC-1155 + USDC em Polygon (gasless)
bullpen polymarket approve --check     # confere status das approvals
```

### Modos de uso

```bash
bullpen                                # UI full-screen
bullpen shell                          # REPL interativo
bullpen completion zsh >> ~/.zshrc     # tab completion
```

Arquivo de configuração: `~/.bullpen/config.toml` (visualizar com `bullpen config show`).

---

## 4. AI Agent Skills

### O que são

Extensões que permitem ao **Claude Code** e ao **Codex CLI** mapear pedidos em linguagem natural para comandos do Bullpen CLI. Cada operação roda na **sessão autenticada do usuário** — não há credenciais separadas para o agente.

### Instalação

```bash
brew install bullpenfi/tap/bullpen      # pré-requisito
bullpen skill install                   # instala as skills
bullpen login                           # autentica
# >>> reiniciar Claude Code / Codex CLI após instalar <<<
```

### Capacidades reconhecidas (exemplos de prompt → ação)

| Pedido em linguagem natural                                       | Operação CLI equivalente            |
|-------------------------------------------------------------------|-------------------------------------|
| "Buy $10 of Yes on will-bitcoin-hit-100k"                         | `polymarket buy <slug> Yes 10`      |
| "Show me trending crypto prediction markets"                      | `polymarket discover crypto`        |
| "What are my open positions and P&L?"                             | `polymarket positions`              |
| "Set a limit order to sell my Trump shares at 65 cents"           | `polymarket limit-sell ... --price 0.65` |
| "Cancel all my open orders"                                       | `polymarket orders --cancel-all`    |

### Troubleshooting

| Sintoma                                | Ação                                                          |
|----------------------------------------|---------------------------------------------------------------|
| Assistente não reconhece comandos      | Reiniciar Claude Code / Codex CLI após `skill install`        |
| `Not authenticated`                    | `bullpen login`                                               |
| `Market not found`                     | Obter slug exato via `bullpen polymarket search "<termo>"`    |

> ⚠️ A doc pública **não expõe** schema YAML/JSON para criar skills custom — tratar como interface fechada por enquanto. Se for preciso compor skills próprias, inspecionar `~/.bullpen/` após `skill install`.

---

## 5. Markets — descoberta e pesquisa

### Listagem

```bash
bullpen polymarket discover                          # trending geral
bullpen polymarket discover crypto --limit 10
bullpen polymarket discover sports
bullpen polymarket discover traders --limit 10       # top traders por P&L (smart money)
```

### Busca

```bash
bullpen polymarket search "bitcoin"
bullpen polymarket markets --active --sort volume
```

**Sort:** `volume`, `volume24h`, `liquidity`, `newest`, `ending-soon`
**Filtros:** `--min-liquidity`, `--min-volume`, `--min-odds`, `--status`, `--category`

### Detalhe de mercado

```bash
bullpen polymarket event <slug>                      # visão geral do evento
bullpen polymarket price <slug>                      # bid / ask / mid em tempo real
bullpen polymarket trades <slug> --limit 20
bullpen polymarket holders <slug> --limit 10
bullpen polymarket price-history <slug>              # intervalos: 1h, 6h, 1d, 1w
```

Slugs **ou** URLs completas do Polymarket são aceitos.

---

## 6. Trading

### Ordem a mercado

```bash
bullpen polymarket buy  <slug> <outcome> <amount_usd> --preview
bullpen polymarket buy  <slug> <outcome> <amount_usd> --yes
bullpen polymarket sell <slug> <outcome> <shares>     --yes
```

**`<outcome>` aceito:** `Yes`, `No`, `Y`, `N`, `True`, `False`, `1`, `0`, ou texto completo em mercados multi-resultado.

**Flags universais:**
- `--preview` → simula sem enviar
- `--yes` → pula confirmação interativa (essencial para scripting)

### Ordens limitadas

```bash
bullpen polymarket limit-buy  <slug> <outcome> --price 0.55 --shares 50 --yes
bullpen polymarket limit-sell <slug> <outcome> --price 0.70 --shares 15 --yes
```

| Parâmetro       | Valores                                       |
|-----------------|-----------------------------------------------|
| `--price`       | `0.01`–`0.99` (centavos por share)            |
| `--shares`      | quantidade de shares                          |
| `--expiration`  | `gtc` (padrão), `gtd`, `fok`, `fak`           |
| `--post-only`   | rejeita preenchimento imediato (maker only)   |

### Gestão de ordens abertas

```bash
bullpen polymarket orders                            # abertas
bullpen polymarket orders --history                  # histórico
bullpen polymarket orders --cancel <id>
bullpen polymarket orders --cancel-all --yes
```

### Posições

```bash
bullpen polymarket positions                         # ativas + P&L
bullpen polymarket positions --closed
bullpen polymarket positions --redeemable            # mercados resolvidos prontos p/ coleta
```

### Resgate (gasless)

```bash
bullpen polymarket redeem --condition-ids id1,id2,id3 --yes
```

### Portfólio e atividade

```bash
bullpen portfolio overview                           # valor total + P&L por chain
bullpen polymarket activity --type trade
bullpen polymarket activity --side buy \
    --start 2026-02-01 --end 2026-02-28
```

---

## 7. Scripting / automação

- Em comandos de **leitura**, usar `--output json` para parse estruturado.
- Para qualquer comando que escreve estado (`buy`, `sell`, `limit-*`, `cancel*`, `redeem`, `approve`), sempre passar `--yes` em scripts não-interativos.
- Combinar com `bullpen shell` quando preciso encadear muitas chamadas com baixa latência (REPL persistente).

### Padrões úteis (receitas para mim)

**Snapshot rápido de um mercado**
```bash
bullpen polymarket price <slug> --output json
bullpen polymarket price-history <slug> --output json
```

**Pipeline preview → execute**
```bash
bullpen polymarket buy <slug> Yes 10 --preview --output json   # validar slippage/preço
bullpen polymarket buy <slug> Yes 10 --yes                     # executar se OK
```

**Limpar exposição antes de mudar de tese**
```bash
bullpen polymarket orders --cancel-all --yes
bullpen polymarket positions --output json   # decidir o que vender
```

**Coleta de payout pós-resolução**
```bash
bullpen polymarket positions --redeemable --output json
bullpen polymarket redeem --condition-ids <ids> --yes
```

---

## 8. Como o Bullpen se encaixa em **The Oracle Bot**

O Bullpen CLI é o **único** caminho de execução do bot: toda interação com a Polymarket (leaderboard, activity, positions, buy, sell, redeem) passa por subprocesso via [src/bullpen/exec.ts](../../src/bullpen/exec.ts) (`runBullpen`, usando `execa`), com responses validados por zod em [src/bullpen/schemas.ts](../../src/bullpen/schemas.ts). Não há cliente CLOB/SDK próprio — essa é a arquitetura intencional (mantém o bot alinhado a qualquer evolução do Bullpen sem reescrever código).

Além do hot path do bot, a CLI também serve para:

1. **Operação manual paralela** — inspecionar mercados/posições sem rodar o bot.
2. **Sanity check** — comparar preços/posições reportados pelo painel vs Bullpen.
3. **Recovery manual** — cancelar ordens, resgatar payouts, mover saldo sem editar código.
4. **Smart money discovery** — `polymarket discover traders` é o fallback de leaderboard em `src/bot/leaderboard.ts`.

Custo conhecido: ~22s por compra (overhead de spawn + HTTPS) — aceito em troca da simplicidade. Ver [../architecture.md](../architecture.md).

---

## 9. Cheat-sheet final

```bash
# Setup
brew install BullpenFi/tap/bullpen && bullpen setup && bullpen skill install

# Descoberta
bullpen polymarket discover crypto --limit 10
bullpen polymarket search "bitcoin"
bullpen polymarket price <slug>

# Trade
bullpen polymarket buy  <slug> Yes 10 --preview
bullpen polymarket buy  <slug> Yes 10 --yes
bullpen polymarket sell <slug> Yes 50 --yes
bullpen polymarket limit-buy <slug> Yes --price 0.55 --shares 50 --yes

# Manutenção
bullpen polymarket orders
bullpen polymarket orders --cancel-all --yes
bullpen polymarket positions --redeemable
bullpen polymarket redeem --condition-ids <ids> --yes

# Status
bullpen status
bullpen portfolio overview
bullpen upgrade
```
