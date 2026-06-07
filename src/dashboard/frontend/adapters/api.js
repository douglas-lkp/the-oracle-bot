import { useEffect, useRef, useState } from "react";

export async function fetchJSON(url) {
  const r = await fetch(url, { headers: { Accept: "application/json" } });
  if (!r.ok) throw new Error(`HTTP ${r.status} em ${url}`);
  return r.json();
}

/**
 * Hook de polling reativo: faz fetch(url), passa pelo adapter, re-busca a cada
 * `intervalMs`. Devolve { data, error, loading, lastOkAt, errorSince }.
 *
 * `adapter` é puro e pode tomar (raw) ou (raw, prev) — o segundo argumento é o
 * estado anterior (útil pra calcular deltas tipo pnlRealizedPrev).
 *
 * `lastOkAt` (ms do último sucesso) e `errorSince` (ms do PRIMEIRO erro da
 * sequência atual de falhas; null enquanto saudável) expõem conectividade — base
 * pra detectar "servidor offline / túnel caído" mesmo com `data` antigo em tela
 * (o `data` é mantido no erro, então `!data` não serve como sinal de queda).
 */
export function usePoll(url, intervalMs, adapter) {
  const [state, setState] = useState({
    data: null,
    error: null,
    loading: true,
    lastOkAt: null,
    errorSince: null,
  });
  const prevRef = useRef(null);
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    async function tick() {
      try {
        const raw = await fetchJSON(url);
        if (!aliveRef.current) return;
        const next = adapter ? adapter(raw, prevRef.current) : raw;
        prevRef.current = next;
        setState({ data: next, error: null, loading: false, lastOkAt: Date.now(), errorSince: null });
      } catch (err) {
        if (!aliveRef.current) return;
        setState((s) => ({
          data: s.data,
          error: String(err?.message ?? err),
          loading: false,
          lastOkAt: s.lastOkAt,
          errorSince: s.errorSince ?? Date.now(),
        }));
      }
    }
    tick();
    const id = setInterval(tick, intervalMs);
    return () => {
      aliveRef.current = false;
      clearInterval(id);
    };
  }, [url, intervalMs]);

  return state;
}

/**
 * Variante sem polling em background: faz fetch(url) no mount e, se
 * `opts.viewSelector` for dado, revalida toda vez que aquela view legacy fica
 * ativa (transição inativo→ativo da classe .active) — stale-while-revalidate
 * sob demanda. Mesmo shape de retorno do usePoll ({ data, error, loading }).
 *
 * É exatamente o frescor que importa quando você OLHA: zero requisições
 * enquanto a aba está escondida; uma só ao entrar nela. Sem viewSelector, é o
 * antigo "busca uma vez e nunca mais". Para telas que só mudam quando uma
 * posição resolve e ficam montadas o tempo todo — ex.: o Extrato.
 *
 * A revalidação NÃO seta loading:true (preserva o snapshot em tela, não pisca
 * "Carregando…") e engole erro de rede transitório (não troca a tabela boa por
 * "Falha ao carregar"); só o fetch do mount expõe loading/erro.
 */
export function useFetchOnVisible(url, adapter, opts = {}) {
  const { viewSelector } = opts;
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;

    async function load(revalidate) {
      try {
        const raw = await fetchJSON(url);
        if (!aliveRef.current) return;
        setState({ data: adapter ? adapter(raw) : raw, error: null, loading: false });
      } catch (err) {
        if (!aliveRef.current) return;
        // Revalidação (aba reaberta): mantém o snapshot e ignora o erro — um
        // blip de rede não deve apagar os dados que já estão na tela.
        if (revalidate) return;
        setState((s) => ({ data: s.data, error: String(err?.message ?? err), loading: false }));
      }
    }

    load(false);

    let obs;
    if (viewSelector) {
      const el = document.querySelector(viewSelector);
      if (el) {
        let wasActive = el.classList.contains("active");
        obs = new MutationObserver(() => {
          const isActive = el.classList.contains("active");
          if (isActive && !wasActive) load(true);
          wasActive = isActive;
        });
        obs.observe(el, { attributes: true, attributeFilter: ["class"] });
      }
    }

    return () => {
      aliveRef.current = false;
      if (obs) obs.disconnect();
    };
  }, [url, viewSelector]);

  return state;
}
