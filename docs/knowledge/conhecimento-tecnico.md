# Conhecimento Técnico — The Oracle Bot

> Base de conhecimento técnico e prático do projeto. Este documento é alimentado de forma incremental com informações relevantes para automação de trading na Polymarket via Bullpen CLI e Claude Code.

---

## Índice

1. [Visão Geral](#1-visão-geral)
2. [Fundamentos da Bullpen CLI](#2-fundamentos-da-bullpen-cli)
3. [Integração com Agentes de IA (Claude Code)](#3-integração-com-agentes-de-ia-claude-code)
4. [Desenvolvimento de Bots de Copy Trading](#4-desenvolvimento-de-bots-de-copy-trading)
5. [Operação de Mercado e Comandos Técnicos](#5-operação-de-mercado-e-comandos-técnicos)
6. [Prompt de Referência (Tutorial Bullpen)](#6-prompt-de-referência-tutorial-bullpen)
7. [Checklist Pós-Criação (Execução Manual)](#7-checklist-pós-criação-execução-manual)
8. [Riscos e Segurança](#8-riscos-e-segurança)
9. [Perguntas Frequentes (FAQ)](#9-perguntas-frequentes-faq)

---

## 1. Visão Geral

Este projeto reúne conhecimento técnico e prático sobre **automação de trading na Polymarket** utilizando a **Bullpen CLI** em conjunto com o assistente de IA **Claude Code**.

O foco central é demonstrar como usuários — mesmo sem experiência prévia em programação — podem construir sistemas complexos de **copy trading** e gerenciar portfólios de previsão diretamente pelo terminal ou através de comandos em linguagem natural.

**Combinação-chave:** Bullpen CLI (execução) + Claude Code (orquestração via IA) = automação de trading acessível e poderosa.

---

## 2. Fundamentos da Bullpen CLI

### 2.1 Instalação e Requisitos

A Bullpen CLI possui suporte multiplataforma:

- **macOS** — instalação via Homebrew ou script shell
- **Linux** — instalação via npm ou script shell
- **Windows** — suportado através de **WSL2** (Windows Subsystem for Linux 2)

Métodos de instalação disponíveis:

- **Homebrew** (recomendado para macOS)
- **npm** (Node Package Manager)
- **Scripts shell** (instalador direto)

### 2.2 Configuração Inicial

Após a instalação, o fluxo obrigatório é:

1. **Login** — autenticação inicial na CLI
2. **Autenticação de carteira** — vinculação da wallet ao ambiente
3. **Preflight** — verificações obrigatórias antes de operar
4. **Aprovação de transações** — comando essencial:

```bash
bullpen polymarket approve --yes
```

> ⚠️ Sem a etapa de `approve`, o bot não conseguirá executar ordens reais no mercado.

---

## 3. Integração com Agentes de IA (Claude Code)

### 3.1 AI Agent Skills

A Bullpen CLI permite a instalação de **"AI Agent Skills"** — extensões que dão ao Claude Code a capacidade de executar comandos de trading de forma autônoma e contextualizada.

### 3.2 Prompts Eficazes

Padrões de prompt validados para garantir que a IA construa ferramentas precisas e personalizadas:

- **Clareza progressiva:**
  > *"use ask user question until you reach clarity"*

  Esse prompt força o Claude a fazer perguntas iterativas até ter certeza total dos requisitos antes de gerar código — evita suposições e retrabalho.

---

## 4. Desenvolvimento de Bots de Copy Trading

### 4.1 Estratégia: Identificação de Smart Money

A base do copy trading é identificar carteiras de alta performance:

- **Leaderboard de P&L semanal** (lucro/prejuízo) — fonte principal para detectar "smart money"
- Filtragem por categorias específicas (ex: crypto, esportes, política)
- Análise de consistência ao longo do tempo, não apenas picos pontuais

### 4.2 Arquitetura do Bot

Componentes essenciais de um bot de copy trading:

| Componente | Descrição |
|------------|-----------|
| **Monitoramento contínuo** | Polling do trader-alvo a cada **30 segundos** |
| **Ordens de compra fixas** | Valor pré-definido por trade (controle de exposição) |
| **Vendas proporcionais** | Saída proporcional ao tamanho da venda do trader copiado |

### 4.3 Recursos Avançados

- **Dashboard local** — monitoramento em tempo real de win rate e P&L
- **Auto-redeem** — coleta automática de ganhos quando mercados resolvem
- **Filtros por categoria** — seguir apenas traders de nichos específicos
- **Saída automática** — vender posição quando o trader original sair do mercado

---

## 5. Operação de Mercado e Comandos Técnicos

### 5.1 Pesquisa e Análise

- Pesquisa de mercados por **categorias**: crypto, esportes, política, eventos atuais
- Análise de **histórico de preços** de cada mercado
- Consulta ao **leaderboard de traders** filtrável por período e categoria

### 5.2 Tipos de Ordem

- **Ordens de mercado** — execução imediata ao preço atual
- **Ordens limitadas** — execução condicionada a um preço-alvo
- **Gerenciamento de posições abertas** — visualização, ajuste e fechamento

---

## 6. Prompt de Referência (Tutorial Bullpen)

Este é o **prompt estruturado completo** usado no tutorial em vídeo da Bullpen para construir o bot exatamente como demonstrado. O segredo é fornecer **instruções granulares** e usar a frase *"use ask user question until you reach clarity"* para impedir que a IA tome decisões precipitadas.

### 6.1 Prompt Completo (copy-paste)

```text
I want to build a Polymarket copy trading bot exactly as described in
the Bullpen tutorial. Please follow these steps and use ask user
question until you reach clarity before executing major code changes.

1. Setup & Discovery:
   First, ensure bullpen CLI and ai-agent-skills are installed and I am
   logged in.
   Identify the top 10 most active traders by P&L this week using the
   command bullpen polymarket data leaderboard --period week.
   Filter for those with actual trading volume.

2. Bot Architecture:
   Build the bot using TypeScript and Node.js on my Desktop.
   The bot must poll the recent trades of these 10 traders every 30
   seconds.
   On the first startup, it must mark all existing trades as 'seen' so
   it doesn't retroactively copy old positions.

3. Trading Logic:
   Buy Orders: For every new trade, extract the market slug and outcome
   (Yes/No). Execute a fixed $5 copy trade.
   Sell Orders: If a followed trader sells, the bot must execute a
   proportional sell. (e.g., if they sell 50% of their shares, the bot
   sells 50% of its shares).
   Error Handling: If a trade fails, log the error and keep the loop
   running.
   Auto-Redeem: Include a function to automatically redeem winnings
   from resolved markets to free up capital.

4. Logging & Dashboard:
   Log all activity to copybot.log and save detailed trade data
   (P&L, status, market) to a trades.json file.
   Create a separate local dashboard app (standalone) with a built-in
   server that reads trades.json.
   The dashboard must display: Total P&L, Win Rate, Total Trades,
   Winners vs. Losers, and an auto-refreshing trade log (every 5
   seconds).
   Include a Start/Stop toggle on the dashboard that fully controls
   the bot process.

Please verify each step with me as you build.
```

### 6.2 Especificações Técnicas Resumidas

| Item | Especificação |
|------|---------------|
| **Stack** | TypeScript + Node.js |
| **Local de execução** | Desktop do usuário |
| **Universo monitorado** | Top 10 traders por P&L semanal |
| **Filtro inicial** | Apenas traders com volume real de trading |
| **Intervalo de polling** | 30 segundos |
| **Bootstrap** | Marcar todos os trades existentes como `seen` na primeira execução |
| **Tamanho da ordem (buy)** | Fixo em **$5** por trade copiada |
| **Lógica de venda** | **Proporcional** ao % vendido pelo trader original |
| **Tolerância a falhas** | Loga erro e mantém o loop rodando |
| **Auto-redeem** | Coleta automática de ganhos em mercados resolvidos |
| **Log textual** | `copybot.log` |
| **Log estruturado** | `trades.json` (P&L, status, mercado) |
| **Dashboard** | App standalone com servidor embutido lendo `trades.json` |
| **Métricas exibidas** | Total P&L, Win Rate, Total Trades, Winners vs. Losers, trade log |
| **Auto-refresh do dashboard** | A cada 5 segundos |
| **Controle do processo** | Toggle Start/Stop no próprio dashboard |

### 6.3 Comando-Chave de Descoberta

```bash
bullpen polymarket data leaderboard --period week
```

Retorna o leaderboard semanal por P&L — ponto de partida para identificar smart money.

---

## 7. Checklist Pós-Criação (Execução Manual)

Antes de clicar em **Start** no dashboard, **dois comandos são obrigatórios** no terminal para evitar que as transações falhem:

### 7.1 Aprovação de Permissões (uma única vez)

```bash
bullpen polymarket approve --yes
```

Aprova as permissões de compra da Polymarket na sua carteira. **Executado uma única vez** por wallet.

### 7.2 Verificação de Saúde (preflight)

```bash
bullpen polymarket preflight
```

Check-up completo:

- Verifica saldo da conta
- Valida conexões ativas (RPC, API)
- Confirma que o ambiente está pronto para operar

> ✅ Só dê **Start** no dashboard depois que esses dois comandos rodarem com sucesso.

---

## 8. Riscos e Segurança

### 8.1 Risco Intrínseco do Copy Trading

> ⚠️ **O copy trading envolve riscos diretos** — você está espelhando as decisões de terceiros. Se o trader copiado perder, você perde proporcionalmente.

### 8.2 Boas Práticas Mínimas

- **Tamanho fixo de ordem** ($5 no tutorial) limita exposição por trade
- **Diversificação** entre 10 traders dilui o risco de um único mau operador
- **Filtro de volume real** evita carteiras infladas por wash trading
- **Logs persistentes** (`copybot.log` + `trades.json`) permitem auditoria pós-evento
- **Stop manual** disponível no dashboard para parada de emergência

### 8.3 Disclaimer

Respostas geradas por IA (Claude Code, NotebookLM) **podem conter erros**. Sempre revise o código gerado e os comandos antes de executar em ambiente com capital real.

---

## 9. Perguntas Frequentes (FAQ)

Tópicos que este conhecimento ajuda a responder:

- **Instalação e configuração:** "Como faço para instalar e autenticar a Bullpen CLI no meu computador?"
- **Comandos de execução:** "Quais são os comandos para pesquisar os traders mais lucrativos da semana ou ver o preço de um mercado específico?"
- **Construção com IA:** "Qual é o prompt ideal para pedir ao Claude Code que crie um bot que copia apenas traders de uma categoria específica?"
- **Gestão de risco:** "Quais são os riscos envolvidos no copy trading e como posso monitorar o desempenho do meu bot?"
- **Automação avançada:** "Como configurar o bot para vender automaticamente uma posição quando o trader que estou seguindo sair do mercado?"
- **Troubleshooting:** "O que fazer se o bot estiver falhando por falta de permissões ou saldo insuficiente?"

---

*Documento vivo — será expandido conforme novas informações forem agregadas.*
