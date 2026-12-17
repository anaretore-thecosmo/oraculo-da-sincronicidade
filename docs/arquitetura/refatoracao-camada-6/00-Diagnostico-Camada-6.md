# Diagnóstico — Oráculo da Sincronicidade — Camada 6 (Concentre na Borda)

**Data:** 2026-08-16
**Modo:** 3 (Refatoração Cirúrgica)
**Camada-alvo:** 6 — Concentre na Borda (auth, segredo, rate-limit, headers)
**Dor que abriu o chamado:** a leitura não abre. Clica em REVELAR DESTINO e o app volta para a tela da pergunta, em silêncio.

---

## Calibração do App

**App:** Oráculo da Sincronicidade
**URL:** https://oraculo.portalthecosmo.com
**Pasta na VPS:** `/var/www/oraculo` (front estático servido de `dist/`)
**Repo:** `anaretore-thecosmo/oraculo-da-sincronicidade` (público)
**O que faz:** leitura de tarot e baralho cigano interpretada por IA, com tiragens de 3 cartas, Cruz Cigana e Quadrado de 9.
**Quem usa:** público FEMININO, pessoas de fora. Não é ferramenta interna.
**Stack atual:** React 19 + Vite + TypeScript + Tailwind 4 + `@google/genai`. Sem processo Node próprio. Nginx serve o `dist/` direto. Node v22 disponível na VPS.
**Usuários simultâneos hoje:** praticamente zero, o app está quebrado.
**Multi-tenant:** não.

**Porte identificado:** **2 (Apps Internos), com hook explícito para o Porte 4 (Escala Público)**

**Justificativa:** hoje o Oráculo tem infraestrutura de app interno (uma VPS, um Nginx, sem container, sem processo próprio), mas o público-alvo é aberto e o app consome IA paga por chamada. Assim que entrar tráfego real, ele salta direto para os problemas do Porte 4: abuso de cota, custo por consulta e vazamento de segredo. Por isso as recomendações abaixo são de Porte 2 no esforço e de Porte 4 na postura de segurança e de limite de uso.

**Evolução esperada:** Porte 4 no momento em que houver anúncio ou divulgação. A camada construída aqui é a mesma que sustenta esse salto.

---

## Mini-Diagnóstico da Camada 6

| # | Pergunta | Resposta | Peso |
|---|----------|----------|------|
| 1 | Auth é centralizada em um lugar entre os apps? | **NÃO.** Não existe auth. Qualquer pessoa consulta. O "segredo" é a chave do Gemini que a própria visitante precisa colar. | 0 |
| 2 | Rate-limit é configurado no Nginx ou na borda? | **NÃO** para o Oráculo. As zonas `limit_req_zone` que existem no `nginx.conf` são do ASTRA e não estão aplicadas aqui. | 0 |
| 3 | SSL gerenciado em um lugar? | **SIM.** Certbot com Let's Encrypt, renovação automática, redirect 80 para 443 funcionando. | 2 |
| 4 | Headers de segurança padronizados (HSTS, CSP, X-Frame-Options)? | **NÃO.** Nenhum `add_header` de segurança no `nginx.conf` nem no server block do Oráculo. Só os headers de cache no `index.html`. | 0 |
| 5 | Logs agregados em um lugar? | **NÃO.** Sendo estático, só existe o access log do Nginx. Não há log de negócio nenhum, e é por isso que a falha da leitura foi silenciosa. | 0 |

**Nota da Camada 6: 2/10 — 🔴 Crítico**

---

## Análise

O Oráculo não tem borda. Ele tem uma porta de entrada (Nginx com HTTPS) e nada atrás dela. Toda a lógica que deveria morar no servidor mora no navegador de quem consulta: a chamada à IA, a chave que autoriza essa chamada e a decisão de quantas leituras cada pessoa pode fazer.

A consequência prática é a dor que abriu o chamado. O código faz assim (`src/App.tsx:741-745`):

```js
const apiKey = userApiKey;
if (!apiKey) {
  setAppState('auth');
  throw new Error("A conexão com o Oráculo não foi configurada (API Key ausente).");
}
```

`userApiKey` vem de `localStorage.getItem('oracle_api_key')` (linha 374). Ou seja: **a visitante precisa ter uma conta no Google AI Studio, gerar uma chave própria e colar no app para receber a leitura.** Sem isso, o app troca de estado e engole o erro. Confirmado no navegador: fluxo inteiro funciona até REVELAR DESTINO, e ali volta para a tela da pergunta sem nenhuma mensagem, sem nenhum erro de console.

Isso não é um bug de uma linha. É a arquitetura pedindo para ser corrigida. Um produto de consumo não pode exigir que a consulente traga a própria chave de IA. E mesmo se ela trouxesse, a chave ficaria exposta no navegador dela, sem limite de uso e sem qualquer controle.

Em cima disso, dois problemas estruturais apareceram na varredura, ambos independentes da chave.

---

## 🚨 Anti-Patterns Detectados

| # | Anti-Pattern | Risco | Onde | Como corrigir |
|---|--------------|-------|------|---------------|
| 2 | Segredo exposto | **CRÍTICO** | Token do GitHub em texto puro no remote git de `/var/www/oraculo` (`git remote -v` devolve a credencial completa) | Rotacionar o token no GitHub e trocar o remote para SSH. **Ação da Ana, não faço sem autorização.** |
| — | Rota cruzada entre ecossistemas | **ALTO** | `/etc/nginx/sites-available/oraculo` faz `proxy_pass http://localhost:3001`, que é o `portal-reset-api-v2`. Toda chamada a `/api/` do Oráculo bate no backend do Portal Reset (devolve 401) | Apontar `/api/` para o serviço próprio do Oráculo (proposto: porta 3985) |
| 10 | Modificação manual em produção | MÉDIO | `git status` em `/var/www/oraculo` mostra `index.html` modificado e `assets/` sem versionar. O `src/` da VPS chama `gemini-3-flash-preview`, o `dist/` servido foi buildado com `gemini-2.5-flash`. Código-fonte e produção são versões diferentes | Build por CI, deploy sobrescrevendo `dist/`, nunca editar no servidor |
| 11 | Sem rate-limit | **ALTO** | Nenhuma zona aplicada ao Oráculo | `limit_req` no Nginx + limite por IP no serviço |
| 12 | Sem healthcheck | MÉDIO | Não há o que monitorar num app estático | `GET /api/oraculo/health` no serviço novo |
| 6 | Sem log de negócio | MÉDIO | Falha da leitura não deixou rastro em lugar nenhum | Log estruturado no serviço, com motivo do erro |
| 14 | CORS a definir | MÉDIO | Não existe hoje porque não existe API. Vai existir amanhã | Origem fixa no serviço novo, nunca `*` |

---

## O que muda de verdade

A correção não é "mostrar a tela de chave em vez de voltar em silêncio". Isso só deixaria o pedido absurdo mais explícito.

A correção é **mover a chave para o servidor** e transformar o Oráculo em front + serviço próprio. O Nginx já tem o bloco `/api/` desenhado. Ele só está apontando para o app errado. Metade do caminho já está no lugar.

---

## Ações para subir a nota

1. Subir o serviço `oraculo-api` na porta 3985, com a chave do Gemini no `.env` do servidor.
2. Corrigir o `proxy_pass` do Nginx de 3001 para 3985.
3. Trocar as chamadas diretas ao `@google/genai` no front por `fetch` no endpoint próprio.
4. Aplicar `limit_req` no bloco `/api/` do Oráculo.
5. Adicionar os headers de segurança no server block.
6. Rotacionar o token do GitHub e trocar o remote para SSH.

Detalhamento em `03-Plano-Migracao.md`. Código em `02-Codigo-Pronto/`.
