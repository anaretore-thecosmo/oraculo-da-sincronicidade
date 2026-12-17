# Decisões e Tradeoffs — Camada 6 do Oráculo

## Priorização ICE

Impacto × Confiança × Facilidade, cada um de 1 a 10. Facilidade é invertida: 10 é trivial.

| # | Recomendação | I | C | F | Score | Quando |
|---|---|---|---|---|---|---|
| 1 | Subir `oraculo-api` com a chave no servidor | 10 | 9 | 8 | **720** | 🟢 Agora |
| 2 | Corrigir `proxy_pass` de 3001 para 3985 | 9 | 10 | 9 | **810** | 🟢 Agora |
| 3 | Trocar a chamada do front por `fetch` no endpoint | 10 | 9 | 8 | **720** | 🟢 Agora |
| 4 | Erro com rosto na tela em vez de troca silenciosa de estado | 8 | 10 | 9 | **720** | 🟢 Agora |
| 5 | Rate-limit no Nginx e no serviço | 8 | 10 | 9 | **720** | 🟢 Agora |
| 6 | Rotacionar o token do GitHub exposto | 9 | 10 | 8 | **720** | 🟢 Agora (ação da Ana) |
| 7 | Migrar o `SYSTEM_INSTRUCTION` para o servidor | 7 | 10 | 8 | **560** | 🟡 Junto com o item 3 |
| 8 | Headers de segurança no Nginx | 5 | 10 | 10 | **500** | 🟡 Junto com o item 2 |
| 9 | Limpar os 9 bundles acumulados em `dist/assets` | 4 | 10 | 10 | **400** | 🟡 Junto com o build |
| 10 | Sessão de voz com token efêmero | 6 | 6 | 3 | **108** | 🔴 Fase 2, depois que a leitura estiver de pé |
| 11 | Dockerizar o Oráculo e o serviço | 6 | 8 | 4 | **192** | 🔴 Quando houver tráfego real |
| 12 | CI no GitHub Actions para build e deploy | 6 | 8 | 4 | **192** | 🔴 Junto com o item 11 |

Os itens de 1 a 9 são **uma única sessão de trabalho**. Eles se sustentam mutuamente: subir o serviço sem corrigir a rota não entrega nada, corrigir a rota sem o front não entrega nada.

---

## Decisões, e o porquê de cada uma

### 1. A chave vai para o servidor, não para uma tela mais bonita de pedir chave

O caminho barato seria mostrar a tela de API Key em vez de voltar em silêncio. Isso conserta o sintoma e mantém o absurdo: um produto de consumo pedindo que a consulente crie conta no Google AI Studio antes de tirar três cartas.

**Tradeoff assumido:** o custo da IA passa a ser da Ana. Por isso o rate-limit entra na mesma leva, não depois. Sem limite, uma pessoa com um script drena a cota em minutos.

### 2. Serviço próprio na 3985, e não um endpoint no backend do Portal Reset

A rota `/api/` do Oráculo já aponta para o `portal-reset-api-v2`. Seria tentador aproveitar o que já existe ali.

**Decisão: não.** O outro ecossistema não se mistura com The Cosmo, e Portal Reset não se mistura com Oráculo. Compartilhar backend significa que um deploy do Portal Reset pode derrubar o Oráculo, e que uma falha em um vira incidente nos dois. Serviços separados, portas separadas, logs separados.

### 3. PM2 agora, Docker depois

A skill de arquitetura trata `git pull && pm2 restart` como anti-pattern, e trata com razão. Mas o Oráculo hoje tem zero usuários e uma leitura quebrada.

**Tradeoff assumido:** dockerizar agora adiciona uma camada de trabalho entre a Ana e o app voltando a funcionar. O serviço foi escrito para ser dockerizado sem reescrita (configuração toda por variável de ambiente, escuta em uma porta, healthcheck pronto). Docker entra quando houver tráfego, e vai ser um `Dockerfile` de dez linhas.

### 4. Sem banco de dados

O Oráculo não guarda histórico hoje. Adicionar banco nesta refatoração seria resolver um problema que ninguém pediu.

**Consequência conhecida:** não dá para saber quantas leituras uma pessoa fez ao longo do dia, só por minuto e por IP. Se aparecer abuso, aí sim entra sessão e contagem persistente.

### 5. Zod para validar ambiente e entrada

Uma dependência a mais, e ela ganha o lugar por duas razões: o serviço não sobe sem chave (em vez de subir e falhar em silêncio na primeira leitura), e a entrada do front é conferida antes de virar chamada paga ao Gemini.

### 6. Log em JSON no stdout, sem Pino

Pino é o padrão da skill e é melhor. Mas para um serviço de um endpoint, `console.log` com JSON estruturado e o PM2 gravando em arquivo resolve, sem dependência. Quando houver um segundo endpoint, troca por Pino.

### 7. A sessão de voz sai do ar temporariamente

É a decisão mais desconfortável do documento. A sessão de voz usa WebSocket direto do navegador para o Google e não atravessa proxy. Manter o botão ligado significa manter o pedido de chave para uma parte do app, e aí nada do resto faz sentido.

**Escolha:** botão escondido, fase 2 anotada com nome (token efêmero), leitura funcionando para todo mundo hoje.

---

## O que este documento não resolve

- **Modelo de IA a usar.** Há três nomes diferentes circulando no código. O serviço tem um endpoint que pergunta à API quais existem. Não vou chutar nome de modelo.
- **Quem paga a conta.** Com a chave no servidor, cada leitura é custo. Não sei o volume esperado nem o teto aceitável. O limite de 10 por minuto por IP é um começo defensivo, não um plano de custo.
- **Cadastro e histórico.** Se o Oráculo virar produto com login, o desenho muda: sessão, cota por pessoa, leituras salvas. O serviço criado aqui é a base disso, não o impedimento.
