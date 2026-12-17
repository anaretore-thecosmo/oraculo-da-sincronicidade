# Testes e Validação — Camada 6 do Oráculo

Nada é declarado pronto antes desta lista fechar.

---

## A. Serviço (antes de mexer no front)

| # | Teste | Como | Esperado |
|---|---|---|---|
| A1 | Fail fast sem chave | Apagar `GEMINI_API_KEY` do `.env` e `pm2 restart oraculo-api` | Processo NÃO sobe. Log diz `GEMINI_API_KEY ausente`. Devolver a chave depois |
| A2 | Healthcheck | `curl localhost:3985/api/oraculo/health` | `{"ok":true,...}` |
| A3 | Leitura direta | `curl` da fase 3 do plano | `{"leitura":"..."}` com texto de verdade |
| A4 | Entrada inválida | Mesmo `curl` sem o campo `pergunta` | HTTP 400, `{"erro":"Os dados da consulta chegaram incompletos."}` |
| A5 | Rate-limit | Rodar o `curl` da A3 doze vezes seguidas | Da 11ª em diante, HTTP 429 com a mensagem de pausa |
| A6 | Log de falha | Trocar `GEMINI_MODEL` por um nome inexistente e chamar a A3 | `pm2 logs oraculo-api` mostra `leitura_falhou` com o motivo. Desfazer depois |
| A7 | Serviço só escuta local | `curl http://IP_DA_VPS:3985/api/oraculo/health` de fora | Falha na conexão. O serviço escuta em 127.0.0.1, só o Nginx alcança |

---

## B. Borda

| # | Teste | Como | Esperado |
|---|---|---|---|
| B1 | Rota corrigida | `curl https://oraculo.portalthecosmo.com/api/oraculo/health` | `{"ok":true}`. Antes disso devolvia 401, que era o Portal Reset |
| B2 | Portal Reset intacto | `curl -sI https://app.oportalreset.com/ \| head -1` | 200, igual a antes |
| B3 | Headers de segurança | `curl -sI https://oraculo.portalthecosmo.com/ \| grep -i "strict-transport\|x-frame\|nosniff"` | As três linhas presentes |
| B4 | Limite na borda | 15 POSTs seguidos em `/api/oraculo/leitura` | HTTP 429 vindo do Nginx antes de chegar ao serviço |
| B5 | Timeout suficiente | Leitura de Quadrado de 9 com profundidade 900 | Resposta completa, sem corte em 60s |

---

## C. Fluxo real no navegador

Faça em **aba anônima**, com `localStorage` vazio. É esse o cenário de quem chega de fora.

| # | Passo | Esperado |
|---|---|---|
| C1 | Abrir https://oraculo.portalthecosmo.com | Landing carrega, botão ACESSAR ORÁCULO |
| C2 | Escolher 3 CARTAS | Tela ABRA SEU CORAÇÃO |
| C3 | Escrever a pergunta e CONSAGRAR PERGUNTA | Grade de cartas |
| C4 | Escolher três cartas | Marcadas com 1, 2, 3. Botão REVELAR DESTINO acende |
| C5 | **REVELAR DESTINO** | **A leitura aparece.** Este é o teste que hoje falha |
| C6 | Nenhum pedido de chave em nenhum momento | Nenhuma tela pedindo API Key existe mais |
| C7 | Console limpo | Nenhum erro do app. Erro da extensão do navegador não conta |
| C8 | Bundle sem segredo | DevTools, aba Sources, buscar `oracle_api_key` e `GEMINI_API_KEY` | Zero ocorrências |
| C9 | Prompt fora da vitrine | Buscar no bundle um trecho do `SYSTEM_INSTRUCTION` | Zero ocorrências |
| C10 | Falha com rosto | Parar o serviço (`pm2 stop oraculo-api`) e tentar uma leitura | Mensagem na tela explicando. **Não** volta para a tela da pergunta em silêncio. Religar depois |

---

## D. Métricas para observar nos primeiros sete dias

| Métrica | Onde | O que significa |
|---|---|---|
| `leitura_entregue` por dia | `grep leitura_entregue /var/log/oraculo-api/out.log \| wc -l` | Quantas leituras saíram. É também a conta do custo |
| `leitura_falhou` por dia | mesmo log, outro evento | Se passar de 5 por cento das entregues, investigar |
| Campo `ms` nas entregues | mesmo log | Se passar de 60000, o timeout de 120s está perto do limite |
| Contagem de 429 | `grep " 429 " /var/log/nginx/access.log` | Muitos 429 significa gente real esbarrando no limite, ou bot |

---

## E. Antes de considerar encerrado

- [ ] Todos os testes de A, B e C passaram
- [ ] `dist/assets/` tem **um** bundle JS, não nove
- [ ] `.env` do serviço está em `chmod 600`
- [ ] `.env` real não entrou no Git (`git check-ignore -v .env` confirma)
- [ ] Botão da sessão de voz escondido, com a fase 2 anotada
- [ ] Token do GitHub rotacionado, ou decisão consciente de adiar registrada aqui
