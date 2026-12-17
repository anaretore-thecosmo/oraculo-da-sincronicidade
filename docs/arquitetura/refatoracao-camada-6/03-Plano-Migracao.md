# Plano de Migração — sem derrubar o que está no ar

O Oráculo já está quebrado para quem chega de fora, então não há tráfego a proteger. Mesmo assim o plano sobe o serviço **em paralelo** e só troca a rota quando o novo caminho já estiver respondendo. É o padrão, e vale manter o hábito.

---

## Fase 0 — Antes de tocar em qualquer coisa

| # | Ação | Comando |
|---|---|---|
| 0.1 | Backup do Nginx atual | `cp /etc/nginx/sites-available/oraculo /pasta/de/backup/backup-nginx-oraculo-2026-08-16` |
| 0.2 | Backup do `dist` atual | `tar czf /pasta/de/backup/backup-oraculo-dist-2026-08-16.tgz -C /var/www/oraculo dist` |
| 0.3 | Confirmar que 3985 continua livre | `ss -tlnp \| grep 3985` deve voltar vazio |

Regra da casa: migrar, jamais deletar. Nada é removido nesta refatoração, só substituído com cópia guardada.

---

## Fase 1 — Serviço no ar, ninguém usando ainda

| # | Ação |
|---|---|
| 1.1 | `mkdir -p /var/www/oraculo-api /var/log/oraculo-api` |
| 1.2 | Copiar `server.js`, `package.json`, `ecosystem.config.js`, `.env.example` de `02-Codigo-Pronto/` |
| 1.3 | Criar `prompt.js` com o `SYSTEM_INSTRUCTION` migrado do `App.tsx` |
| 1.4 | `cd /var/www/oraculo-api && npm install` |
| 1.5 | `cp .env.example .env` e preencher `GEMINI_API_KEY` e `DIAG_TOKEN` |
| 1.6 | `chmod 600 .env` |
| 1.7 | `pm2 start ecosystem.config.js && pm2 save` |

**Validação da fase 1** (ainda direto na VPS, sem passar pelo Nginx):

```bash
curl -s localhost:3985/api/oraculo/health
# esperado: {"ok":true,"app":"oraculo-api","modelo":"gemini-2.5-flash"}
```

Se o serviço não subir, `pm2 logs oraculo-api` diz o motivo em uma linha. Ele foi feito para não subir calado.

---

## Fase 2 — Confirmar o modelo, sem chutar

Esse passo existe porque hoje há três nomes de modelo diferentes em jogo: o `src` da VPS pede `gemini-3.1-pro-preview`, o bundle no ar foi feito com `gemini-2.5-flash`, e a sessão de voz pede um preview de setembro de 2025. Nome de modelo errado derruba a leitura inteira e o erro é genérico.

```bash
curl -s -H "x-diag-token: SEU_DIAG_TOKEN" localhost:3985/api/oraculo/modelos  # gitleaks:allow (exemplo, não é chave)
```

Escolha na lista que voltou e ajuste `GEMINI_MODEL` no `.env`. Depois `pm2 restart oraculo-api`.

---

## Fase 3 — Testar a leitura pelo serviço, ainda sem mexer no front

```bash
curl -s -X POST localhost:3985/api/oraculo/leitura \
  -H "Content-Type: application/json" \
  -d '{
    "pergunta":"teste de leitura",
    "modo":"3-cards",
    "profundidade":500,
    "arcanosMaiores":["O Mago","A Estrela","O Sol"],
    "arcanosMenores":["Ás de Copas","Três de Paus","Dez de Ouros"],
    "baralhoCigano":["Estrela","Caminho","Sol"]
  }'
```

Tem que voltar `{"leitura":"..."}` com texto de verdade. **Só avance quando este passo passar.** Se ele não passar, o problema está entre o serviço e o Google, e não adianta mexer no front.

---

## Fase 4 — Trocar a rota do Nginx

Aqui é o único momento de risco, e ele é pequeno.

| # | Ação |
|---|---|
| 4.1 | Adicionar `limit_req_zone $binary_remote_addr zone=oraculo_ia:10m rate=10r/m;` no bloco `http` de `/etc/nginx/nginx.conf`, junto das zonas do ASTRA (linhas 14 a 17) |
| 4.2 | Substituir `/etc/nginx/sites-available/oraculo` pelo arquivo de `02-Codigo-Pronto/nginx-oraculo.conf` |
| 4.3 | `nginx -t` |
| 4.4 | `systemctl reload nginx` |

**Rollback**, se `nginx -t` reclamar ou o site cair:

```bash
cp /pasta/de/backup/backup-nginx-oraculo-2026-08-16 /etc/nginx/sites-available/oraculo
nginx -t && systemctl reload nginx
```

Volta ao estado de hoje em menos de um minuto.

**Validação da fase 4:**

```bash
curl -s https://oraculo.portalthecosmo.com/api/oraculo/health
# antes: 401 (era o backend do Portal Reset)
# depois: {"ok":true,...}
```

Confirme também que o Portal Reset continua intacto, já que ele divide o 3001 com essa rota errada:

```bash
curl -sI https://app.oportalreset.com/ | head -1
```

---

## Fase 5 — Front

Seguir `02-Codigo-Pronto/patch-frontend.md` na ordem: trocar a chamada, remover o pedido de chave, esconder o botão de voz, migrar o prompt, limpar o `dist` e buildar.

**Validação da fase 5:** a checklist inteira de `04-Testes-Validacao.md`.

---

## Fase 6 — Fechar os buracos que apareceram no caminho

Estes três não são da camada 6, mas foram encontrados na varredura e ficam listados para decisão da Ana. **Não executo nenhum sem autorização.**

| # | O quê | Por quê |
|---|---|---|
| 6.1 | Rotacionar o token do GitHub que está em texto puro no remote de `/var/www/oraculo`, e trocar o remote para SSH | Credencial ativa exposta no servidor. Qualquer acesso ao servidor lê e escreve nos repos |
| 6.2 | Versionar o que está solto: `index.html` modificado e `assets/` não rastreado em `/var/www/oraculo` | Produção e código-fonte estão em versões diferentes |
| 6.3 | Decidir o destino do `.env.example` herdado do AI Studio, que fala em injeção automática de segredo que não existe nesta VPS | Documentação que descreve uma infra que não é a sua confunde quem for mexer depois |

---

## Riscos

| Risco | Probabilidade | Mitigação |
|---|---|---|
| Modelo escolhido não atende a chave | Média | Fase 2 pergunta à API em vez de chutar |
| Custo de IA sem controle assim que abrir | Média | `limit_req` no Nginx e limite no serviço, ambos em 10 por minuto por IP |
| Rota `/api/` do Oráculo derrubar o Portal Reset | Baixa | A mudança tira tráfego do 3001, não adiciona. Validação explícita na fase 4 |
| Alguém rebuildar o front sem limpar o `dist` | Alta | `npm run clean` antes do build, já está no patch |

---

## Critério de sucesso

Uma pessoa que nunca ouviu falar de API abre o site, escreve a pergunta, escolhe três cartas e **recebe a leitura**. Sem colar nada. E se algo falhar, ela lê na tela o que houve, e a Ana lê no log o porquê.
