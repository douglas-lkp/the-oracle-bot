# Wordmark "The Oracle" — Topnav v3

Estilo "Matrix do filme": miolo branco-esverdeado com halo verde fósforo, fonte IBM Plex Sans, versão `vX.Y.Z` embaçada ao lado. Aparece em todas as telas (o topnav v3 vive fora das `.view`, é único).

## Tipografia

Carregada via Google Fonts no [src/dashboard/public/index.html](../../src/dashboard/public/index.html):

```html
<link rel="preconnect" href="https://fonts.googleapis.com" />
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
<link href="https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&display=swap" rel="stylesheet" />
```

Sem esse `<link>`, o wordmark cai pra `ui-monospace` (SF Mono) e perde a identidade. Foi exatamente isso que aconteceu na primeira implementação do v3 — o `<link>` previsto no plano nunca foi adicionado e o wordmark renderizava em mono.

## Estilo final

Definido em [src/dashboard/frontend/styles/v3.css](../../src/dashboard/frontend/styles/v3.css) (source) e espelhado em [src/dashboard/public/v3-bundle.css](../../src/dashboard/public/v3-bundle.css) (bundle servido):

```css
.ds-nav .brand .name {
  font-family: "IBM Plex Sans", -apple-system, system-ui, sans-serif;
  font-weight: 600;
  font-size: 22px;
  letter-spacing: .01em;
  color: #eaffea;                          /* miolo branco-esverdeado */
  text-shadow:
    0 0 2px  rgba(200,255,210,.95),        /* halo interno claro */
    0 0 6px  rgba(0,255,65,.85),           /* matrix vibrante */
    0 0 14px rgba(0,255,65,.55),           /* halo amplo */
    0 0 28px rgba(0,255,65,.22);           /* bloom externo */
}
.ds-nav .brand .name .v {
  font-family: "IBM Plex Sans", -apple-system, system-ui, sans-serif;
  color: #eaffea;
  opacity: .85;
  font-weight: 400;
  font-size: 9px;
  letter-spacing: 0;
  filter: blur(.7px);                      /* embaçada de verdade */
  text-shadow:
    0 0 1px  rgba(200,255,210,.9),
    0 0 4px  rgba(0,255,65,.75),
    0 0 10px rgba(0,255,65,.45),
    0 0 20px rgba(0,255,65,.2);
}
```

## Gotchas

- **Editar em dois lugares**: o `v3.css` é a fonte de verdade; o `v3-bundle.css` é o que o browser carrega. O bundle é minificado em uma linha. Mexer só num desloca os dois. O próximo `npm run build:frontend` regera o bundle a partir do source — então a fonte de verdade é o `v3.css`.
- **Wordmark se aplica só ao v3**: o legacy `<nav class="topnav">` em [src/dashboard/public/index.html](../../src/dashboard/public/index.html#L17-L32) tem outro `.brand` estilizado em [src/dashboard/public/styles.css](../../src/dashboard/public/styles.css#L39-L50). Fica escondido por `body > nav.topnav { display: none; }` em `v3-bundle.css`. Se o v3 não montar (erro JS, bundle 404), o legacy reaparece com aspecto diferente.

## Knobs pra recalibrar

| Knob | Onde | Efeito |
|---|---|---|
| `color` | `.name` e `.name .v` | sobe pra `#ffffff` = miolo mais branco; desce pra `#9fffb5` = miolo mais verde |
| 1ª camada do `text-shadow` | ambos | controla **nitidez** do halo interno |
| Camadas 2-4 do `text-shadow` | ambos | controlam **alcance e intensidade** do halo verde |
| `filter: blur()` | `.name .v` | sobe pra `1.1px` = mais embaçada; desce pra `.5px` = embaça menos (miolo aparece mais) |
| `font-size` | `.name` 22px, `.v` 9px | razão ~2.4:1 funciona; sair muito disso desequilibra |
