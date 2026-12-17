# Antes e Depois — Camada 6 do Oráculo

## ANTES (o que existe hoje)

```mermaid
flowchart TD
    V["Visitante<br/>(navegador)"]
    N["Nginx :443<br/>oraculo.portalthecosmo.com"]
    D["/var/www/oraculo/dist<br/>arquivos estáticos"]
    LS["localStorage<br/>oracle_api_key<br/>VAZIO"]
    G["Google Gemini API"]
    PR["portal-reset-api-v2 :3001<br/>OUTRO ECOSSISTEMA"]

    V -->|"GET /"| N
    N --> D
    D -->|"bundle React"| V
    V -->|"lê a chave"| LS
    LS -.->|"chave ausente<br/>setAppState('auth')<br/>erro engolido"| V
    V -.->|"chamada que nunca acontece"| G
    N -->|"location /api/<br/>proxy_pass :3001"| PR
    PR -.->|"401"| V

    classDef quebrado fill:#701616,stroke:#B8924A,color:#F2EDE5
    classDef errado fill:#4a3010,stroke:#B8924A,color:#F2EDE5
    class LS,G quebrado
    class PR errado
```

**Leitura do diagrama:**
- A chave da IA precisa vir do navegador da visitante. Não vem. A leitura morre ali.
- O bloco `/api/` do Nginx existe, mas aponta para o backend do Portal Reset. Ecossistema errado.
- Nenhum limite de uso, nenhum log, nenhum header de segurança.

---

## DEPOIS (estado-alvo)

```mermaid
flowchart TD
    V["Visitante<br/>(navegador)"]
    N["Nginx :443<br/>headers de segurança<br/>limit_req 10r/m"]
    D["/var/www/oraculo/dist<br/>arquivos estáticos"]
    API["oraculo-api :3985<br/>PM2"]
    ENV[".env no servidor<br/>GEMINI_API_KEY<br/>chmod 600"]
    G["Google Gemini API"]
    L["Log estruturado<br/>/var/log/oraculo-api"]

    V -->|"GET /"| N
    N --> D
    D -->|"bundle React<br/>SEM chave"| V
    V -->|"POST /api/oraculo/leitura<br/>pergunta + cartas"| N
    N -->|"proxy_pass :3985"| API
    API -->|"lê no start<br/>fail fast"| ENV
    API -->|"chamada autenticada"| G
    G -->|"texto da leitura"| API
    API -->|"JSON"| V
    API --> L

    classDef ok fill:#1F2B45,stroke:#B8924A,color:#F2EDE5
    classDef seguro fill:#686F3C,stroke:#B8924A,color:#F2EDE5
    class API,G ok
    class ENV seguro
```

**O que muda na prática:**

| Aspecto | Antes | Depois |
|---|---|---|
| Chave do Gemini | no navegador de cada visitante | no `.env` do servidor, `chmod 600` |
| Quem pode consultar | só quem tem conta no Google AI Studio | qualquer pessoa que abrir o site |
| Limite de uso | nenhum | 10 leituras por minuto por IP, no Nginx e no serviço |
| Quando falha | volta em silêncio | mensagem na tela e linha no log |
| Rota `/api/` | backend do Portal Reset | serviço próprio do Oráculo |
| Custo | da visitante | da Ana, e por isso precisa de limite |

---

## O ponto honesto sobre a sessão de voz

O app tem quatro caminhos que chamam o Gemini:

| Caminho | Onde no código | Dá para mover para o servidor? |
|---|---|---|
| Leitura das cartas (texto) | `App.tsx:749` | **Sim.** É o que está nesta refatoração. |
| Chat de continuação | `App.tsx:929` | **Sim.** Mesmo endpoint, mesma abordagem. |
| Áudio da leitura (TTS) | `App.tsx:869` | **Sim.** Serviço devolve o áudio pronto. |
| Sessão de voz ao vivo | `App.tsx:138` | **Não com proxy simples.** Usa `ai.live.connect`, que é WebSocket direto do navegador para o Google. |

A sessão de voz exige **token efêmero** (a API do Gemini emite um token de curta duração que o servidor gera e entrega ao navegador). É um trabalho separado e maior.

**Escopo desta refatoração: os três primeiros caminhos.** A sessão de voz fica desligada até a fase 2, e o botão dela deve sair da interface enquanto isso, para não oferecer o que não funciona.
