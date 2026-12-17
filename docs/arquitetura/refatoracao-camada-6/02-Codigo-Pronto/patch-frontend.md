# Patch do front — trocar chamada direta ao Gemini por chamada ao serviço

Arquivo: `/var/www/oraculo/src/App.tsx` (e a cópia no repo `oraculo-da-sincronicidade`).

---

## 1. O bloco que quebra hoje (linhas 740 a 790, aproximadamente)

Substitua todo o `try` que monta o `GoogleGenAI` e chama `chat.sendMessage` por isto:

```ts
try {
  const resposta = await fetch('/api/oraculo/leitura', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      pergunta: currentInput,
      modo: readingMode,
      profundidade: depth,
      arcanosMaiores: major,
      arcanosMenores: minor,
      baralhoCigano: gypsy,
    }),
  });

  const dados = await resposta.json();

  if (!resposta.ok) {
    // O serviço sempre devolve { erro: "..." } em texto de gente.
    throw new Error(dados.erro || 'Não foi possível completar a leitura agora.');
  }

  const assistantMessage: Message = {
    role: 'assistant',
    content: dados.leitura,
    timestamp: new Date(),
  };

  setMessages(prev => [...prev, assistantMessage]);
  setAppState('reading');

} catch (err: any) {
  console.error('ERRO NA LEITURA DO ORÁCULO:', err);
  setError(err.message || 'Ocorreu um erro ao consultar o Oráculo. Tente novamente.');
  // Nunca mais voltar de estado em silêncio. Fica na tela, mostrando o porquê.
} finally {
  setIsLoading(false);
}
```

**A linha que some é esta, e é ela a causa do bug:**

```ts
if (!apiKey) {
  setAppState('auth');   // <- troca de tela sem avisar ninguém
  throw new Error("A conexão com o Oráculo não foi configurada (API Key ausente).");
}
```

---

## 2. Remover tudo que pede chave à visitante

| O que remover | Onde (linha aproximada) |
|---|---|
| `const [userApiKey, setUserApiKey] = useState(... localStorage.getItem('oracle_api_key') ...)` | 374 |
| `handleSaveApiKey` e o input de chave | 1108 a 1120 |
| Os blocos condicionais `{userApiKey && (...)}` | 1023, 1058 |
| O estado `'auth'` e a tela correspondente | onde `setAppState('auth')` aparecer |
| `import { GoogleGenAI } from '@google/genai'` | topo do arquivo |
| `@google/genai` das dependências do front | `package.json` |

Depois de remover, confirme que o bundle ficou limpo:

```bash
grep -c "GEMINI_API_KEY\|oracle_api_key" /var/www/oraculo/dist/assets/index-*.js
# tem que dar 0
```

---

## 3. Desligar o botão da sessão de voz

A sessão de voz (`ai.live.connect`, linha 138) abre WebSocket direto do navegador para o Google e não passa por proxy. Ela precisa de token efêmero, que é a fase 2.

Enquanto isso, esconda o botão. Oferecer o que não funciona é pior que não oferecer.

---

## 4. Migrar o prompt para o servidor

Hoje o `SYSTEM_INSTRUCTION` está a partir da linha 78 do `App.tsx`, o que significa que ele está **legível dentro do bundle público**. Qualquer pessoa abre o DevTools e lê a instrução inteira da Sacerdotisa.

Extraia com:

```bash
ssh USUARIO@IP_DA_VPS
sed -n '78,110p' /var/www/oraculo/src/App.tsx
```

Cole o conteúdo em `/var/www/oraculo-api/prompt.js`:

```js
// A instrução do Oráculo mora no servidor. Não no navegador de quem consulta.
const SYSTEM_INSTRUCTION = `
...conteúdo migrado do App.tsx...
`;

module.exports = { SYSTEM_INSTRUCTION };
```

E apague do `App.tsx`.

Esse ponto não é detalhe de segurança. É a engrenagem saindo da vitrine.

---

## 5. Build e deploy do front

```bash
cd /var/www/oraculo
npm run build          # gera dist/ novo
sudo systemctl reload nginx
```

Confirme que o `dist/index.html` aponta para o bundle recém-gerado. Hoje existem **9 bundles antigos acumulados** em `dist/assets/`, de builds diferentes. Limpe antes:

```bash
cd /var/www/oraculo && npm run clean && npm run build
```
