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
 * Variante de uso único: faz fetch(url) UMA vez no mount e nunca mais (sem
 * setInterval). Mesmo shape de retorno do usePoll ({ data, error, loading }).
 * Para telas estáticas onde polling não faz sentido — ex.: o Extrato, que só
 * muda quando uma posição resolve e fica montado o tempo todo.
 */
export function useFetchOnce(url, adapter) {
  const [state, setState] = useState({ data: null, error: null, loading: true });
  const aliveRef = useRef(true);

  useEffect(() => {
    aliveRef.current = true;
    (async () => {
      try {
        const raw = await fetchJSON(url);
        if (!aliveRef.current) return;
        setState({ data: adapter ? adapter(raw) : raw, error: null, loading: false });
      } catch (err) {
        if (!aliveRef.current) return;
        setState((s) => ({ data: s.data, error: String(err?.message ?? err), loading: false }));
      }
    })();
    return () => {
      aliveRef.current = false;
    };
  }, [url]);

  return state;
}
