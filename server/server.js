// =====================================================================
// ORACULO-API — serviço da borda do Oráculo da Sincronicidade
// =====================================================================
// Destino na VPS: /var/www/oraculo-api/server.js
// Porta: 3985 (verificada livre em 16/08/2026)
// Processo: PM2, nome "oraculo-api"
//
// O que ele resolve:
//   - a chave do Gemini sai do navegador da visitante e passa a viver aqui
//   - o prompt do sistema sai do bundle público e passa a viver aqui
//   - limite de uso por IP, para a cota não ser drenada por bot
//   - log com motivo do erro, para falha nunca mais ser silenciosa
//
// Dependências:
//   npm i express cors dotenv zod express-rate-limit @google/genai
// =====================================================================

require('dotenv').config();

const express = require('express');
const cors = require('cors');
const rateLimit = require('express-rate-limit');
const { z } = require('zod');
const crypto = require('crypto');
const { GoogleGenAI } = require('@google/genai');

const { SYSTEM_INSTRUCTION, VOZ_INSTRUCAO_EXTRA } = require('./prompt');
const capacidades = require('./capacidades');

// ---------------------------------------------------------------------
// 1. Validação de ambiente — fail fast
//    Se faltar chave, o app NÃO sobe. Melhor não subir do que subir quebrado.
// ---------------------------------------------------------------------
const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'production']).default('production'),
  PORT: z.coerce.number().int().positive().default(3985),
  GEMINI_API_KEY: z.string().min(20, 'GEMINI_API_KEY ausente ou curta demais'),
  GEMINI_MODEL: z.string().default('gemini-3.5-flash'),
  GEMINI_TTS_MODEL: z.string().default('gemini-2.5-flash-preview-tts'),
  GEMINI_IMAGE_MODEL: z.string().default('gemini-2.5-flash-image'),
  GEMINI_VOZ_MODEL: z.string().default('gemini-2.5-flash-native-audio-latest'),
  ALLOWED_ORIGIN: z.string().url().default('https://oraculo.portalthecosmo.com'),
  LEITURAS_POR_MINUTO: z.coerce.number().int().positive().default(10),
  LEITURAS_GRATIS: z.coerce.number().int().min(0).default(5),
  LINK_COMPRA: z.string().default(''),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error('\nORACULO-API não subiu. Ambiente inválido:\n');
  parsed.error.errors.forEach((e) => console.error(`  - ${e.path.join('.')}: ${e.message}`));
  console.error('\nCorrija o .env e tente de novo.\n');
  process.exit(1);
}
const env = parsed.data;

// ---------------------------------------------------------------------
// 2. Log estruturado mínimo, sem dependência extra
// ---------------------------------------------------------------------
function log(nivel, evento, dados = {}) {
  console.log(JSON.stringify({
    ts: new Date().toISOString(),
    nivel,
    app: 'oraculo-api',
    evento,
    ...dados,
  }));
}

// ---------------------------------------------------------------------
// 3. App
// ---------------------------------------------------------------------
const app = express();
app.set('trust proxy', 1); // está atrás do Nginx, precisa do IP real
app.use(express.json({ limit: '64kb' }));
app.use(cors({ origin: env.ALLOWED_ORIGIN, methods: ['GET', 'POST'] }));

const ai = new GoogleGenAI({ apiKey: env.GEMINI_API_KEY });

// ---------------------------------------------------------------------
// 3b. Retry para picos de demanda do Gemini
//     503 UNAVAILABLE e 429 do lado do Google são temporários e passam em
//     segundos. Sem retry, um soluço de dois segundos vira "em manutenção"
//     na tela de quem estava consultando. Só repete o que vale repetir:
//     404 de modelo inexistente e 401 de chave inválida não melhoram com
//     insistência, então falham na hora.
// ---------------------------------------------------------------------
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------------------------------------------------------------------
// 3b-bis. Contador de chamadas ao provedor
//
//     Existe para que "a recusa nao chegou ao Gemini" seja uma MEDICAO e
//     nao uma promessa. Toda chamada ao provedor passa por comRetry, e
//     so por ele. O numero e lido pelo ensaio de autorizacao.
//
//     Conta tentativas, nao operacoes: tres retentativas de uma leitura
//     sao tres chamadas, porque tres foram pagas.
// ---------------------------------------------------------------------
let chamadasAoProvedor = 0;

async function comRetry(fn, rotulo, tentativas = 3) {
  let ultimoErro;
  for (let i = 1; i <= tentativas; i++) {
    try {
      chamadasAoProvedor += 1;
      return await fn();
    } catch (err) {
      ultimoErro = err;
      const status = err.status ?? (String(err.message).match(/"code":\s*(\d+)/)?.[1] | 0);
      const vaiPassar = status === 503 || status === 429 || status === 500;
      if (!vaiPassar || i === tentativas) throw err;
      const pausa = i * 1500;
      log('aviso', 'retry', { rotulo, tentativa: i, status, pausa_ms: pausa });
      await espera(pausa);
    }
  }
  throw ultimoErro;
}

// ---------------------------------------------------------------------
// 3c. Créditos de leitura gratuita
//     Cada pessoa tem LEITURAS_GRATIS leituras por conta da casa. Depois
//     disso, o oráculo pede a passagem.
//
//     A contagem é por IP e mora NO SERVIDOR, em disco. Contador no
//     navegador seria apagado com um Ctrl+Shift+Del, e aí não seria
//     limite nenhum: seria enfeite.
//
//     Limitações conhecidas, assumidas de propósito:
//       - quem troca de rede ganha 5 leituras novas
//       - quem divide a rede (escritório, faculdade) divide as 5
//     Resolver isso de verdade exige identificar a pessoa, com e-mail ou
//     conta, e isso é a próxima fase. Para segurar o custo hoje, o IP
//     resolve, e resolve sem pedir nada de ninguém.
//
//     Só desconta quando a leitura foi ENTREGUE. Falha nossa não gasta
//     crédito de quem veio consultar.
// ---------------------------------------------------------------------
const fs = require('fs');
const path = require('path');

const ARQUIVO_CREDITOS = path.join(__dirname, 'data', 'creditos.json');

// ---------------------------------------------------------------------
// Menor privilegio para o arquivo de creditos.
//
// A chave deste arquivo e um ENDERECO IP, que e dado pessoal. Ate
// 05/09/2026 ele nascia 644 — legivel por qualquer usuario da maquina —
// porque o processo roda com umask 0022 e ninguem tinha dito o contrario.
//
// Nao basta corrigir com chmod uma vez: a gravacao cria um arquivo
// TEMPORARIO novo a cada vez e o renomeia por cima. O rename leva o modo
// do temporario junto. Se o temporario nascer 644, a protecao se desfaz
// sozinha na primeira gravacao — e ninguem repara.
//
// Por isso o modo e declarado nos tres lugares: na criacao da pasta, na
// criacao do temporario, e num ajuste explicito antes do rename (que
// cobre o caso do temporario ja existir de uma execucao interrompida).
// ---------------------------------------------------------------------
const MODO_ARQUIVO = 0o600;  // so o dono le e escreve
const MODO_PASTA = 0o700;    // so o dono entra

let creditos = {};

try {
  fs.mkdirSync(path.dirname(ARQUIVO_CREDITOS), { recursive: true, mode: MODO_PASTA });
  // recursive nao aplica o modo a uma pasta que ja existia: garante aqui.
  fs.chmodSync(path.dirname(ARQUIVO_CREDITOS), MODO_PASTA);

  if (fs.existsSync(ARQUIVO_CREDITOS)) {
    creditos = JSON.parse(fs.readFileSync(ARQUIVO_CREDITOS, 'utf8'));
    fs.chmodSync(ARQUIVO_CREDITOS, MODO_ARQUIVO);
  }
} catch (err) {
  log('erro', 'creditos_nao_carregaram', { msg: err.message });
}

// Escrita atomica que PRESERVA o modo: escreve no temporario ja
// protegido, confirma o modo, e so entao troca por cima. Usada tanto no
// caminho normal quanto no encerramento com graca.
function gravarCreditosAgora() {
  const temp = `${ARQUIVO_CREDITOS}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(creditos), { mode: MODO_ARQUIVO });
  // writeFileSync so aplica o modo quando CRIA. Se o temporario sobrou de
  // uma execucao interrompida, ele conserva o modo antigo — este chmod e
  // o que fecha essa fresta.
  fs.chmodSync(temp, MODO_ARQUIVO);
  fs.renameSync(temp, ARQUIVO_CREDITOS); // troca atomica, leva o modo junto
}

let gravacaoPendente = null;
function gravarCreditos() {
  // Agrupa gravações: muitas leituras seguidas não viram muitas escritas.
  if (gravacaoPendente) return;
  gravacaoPendente = setTimeout(() => {
    gravacaoPendente = null;
    try {
      gravarCreditosAgora();
    } catch (err) {
      log('erro', 'creditos_nao_gravaram', { msg: err.message });
    }
  }, 2000);
}

const identifica = (req) => req.ip || 'desconhecido';

function usadas(req) {
  return creditos[identifica(req)]?.usadas || 0;
}

// Créditos reservados por pedidos em andamento. Antes, a conferência
// acontecia na entrada e o desconto só depois da IA responder: pedidos
// simultâneos do mesmo IP passavam todos pela conferência e furavam o
// limite. Agora a entrada reserva (síncrono, então não há corrida no
// Node) e a reserva vira uso no desconto, ou se desfaz quando o PRÓPRIO
// servidor termina a resposta sem desconto (falha, reaproveitamento).
//
// Não se desfaz quando quem pediu corta a conexão: a chamada à IA segue
// em andamento e ainda vai descontar. Soltar ali reabria o furo por outro
// caminho (pedir e cortar, várias vezes). Teto de 5 minutos para a
// reserva não ficar presa se um caminho esquecer de responder.
const RESERVA_TETO_MS = 5 * 60 * 1000;
const emAndamento = new Map();

function reservados(req) {
  return emAndamento.get(identifica(req)) || 0;
}

function restantes(req) {
  return Math.max(0, env.LEITURAS_GRATIS - usadas(req) - reservados(req));
}

function reservarCredito(req, res) {
  const id = identifica(req);
  emAndamento.set(id, (emAndamento.get(id) || 0) + 1);
  req.reservaCredito = true;
  const endOriginal = res.end;
  res.end = function (...args) {
    liberarReserva(req);
    return endOriginal.apply(this, args);
  };
  setTimeout(() => liberarReserva(req), RESERVA_TETO_MS).unref();
}

function liberarReserva(req) {
  if (!req.reservaCredito) return;
  req.reservaCredito = false;
  const id = identifica(req);
  const n = (emAndamento.get(id) || 0) - 1;
  if (n > 0) emAndamento.set(id, n); else emAndamento.delete(id);
}

function consumirCredito(req) {
  liberarReserva(req);
  const id = identifica(req);
  const atual = creditos[id] || { usadas: 0, primeira: new Date().toISOString() };
  atual.usadas += 1;
  atual.ultima = new Date().toISOString();
  creditos[id] = atual;
  gravarCreditos();
}

// Ensaio de leitura: percorre TODO o caminho válido — schema, alias,
// normalização, contagem, definição das posições, formação das tríades e
// montagem do prompt — e para no instante anterior a chamar o Gemini.
//
// Existe porque em 02/09/2026 uma queda de produção passou por build, três
// travas e health 200: o /health não toca a rota da leitura, e a consulta
// inválida não percorre o caminho válido inteiro. Agora o deploy percorre.
//
// Só é honrado com o x-diag-token correto. Sem token, o campo é ignorado e
// a consulta segue como leitura normal. Não consome crédito, não exige
// crédito e nunca chega ao provedor.
// Conferente único da senha interna. Fecha quando ela falta no servidor
// ou no pedido (antes, /modelos comparava undefined com undefined e
// abriria se o DIAG_TOKEN sumisse do .env). Compara em tempo constante.
function tokenDiagConfere(req) {
  const esperado = process.env.DIAG_TOKEN;
  const dado = req.get('x-diag-token');
  if (!esperado || !dado) return false;
  const a = Buffer.from(String(dado));
  const b = Buffer.from(String(esperado));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function ehEnsaio(req) {
  return req.body?.ensaio === true && tokenDiagConfere(req);
}

// ---------------------------------------------------------------------
// 3c-bis. Trava de autorizacao dos recursos derivados da leitura
//
//     Antes de 05/09/2026, /narracao e /imagem chamavam o provedor sem
//     exigir nada: bastava saber o endereco. Agora exigem a capacidade
//     emitida pelo servidor no momento em que a leitura foi entregue.
//
//     A validacao acontece ANTES de qualquer chamada ao provedor — o
//     contador chamadasAoProvedor prova isso, e e por isso que ele existe.
//
//     O motivo da recusa NAO vai para a pessoa em detalhe (nao se ensina
//     a forjar) nem para o log junto da capacidade (o segredo nunca e
//     registrado). O log recebe so o escopo e o motivo.
// ---------------------------------------------------------------------
function exigirCapacidade(escopo) {
  return (req, res, next) => {
    const cap = capacidades.doPedido(req);
    const v = capacidades.validar(cap, escopo);

    if (!v.ok) {
      log('aviso', 'capacidade_recusada', { escopo, motivo: v.motivo });
      return res.status(403).json({
        erro: 'Este recurso só existe a partir de uma leitura entregue por este oráculo.',
        autorizacaoInvalida: true,
      });
    }

    // O texto vem do servidor, nunca do navegador. Era exatamente isso
    // que fazia da rota um proxy de texto livre.
    req.capacidade = cap;
    req.textoDaLeitura = v.texto;
    req.jaPronto = v.jaPronto;
    return next();
  };
}

function exigirCredito(req, res, next) {
  if (ehEnsaio(req)) return next();
  if (restantes(req) > 0) {
    reservarCredito(req, res);
    return next();
  }

  log('info', 'creditos_esgotados', { usadas: usadas(req) });
  return res.status(402).json({
    erro: 'Suas leituras gratuitas se completaram.',
    creditosEsgotados: true,
    gratisTotal: env.LEITURAS_GRATIS,
    linkCompra: env.LINK_COMPRA || null,
  });
}

// ---------------------------------------------------------------------
// 4. Rate-limit — segunda camada, o Nginx é a primeira
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// 3d. Leituras já concluídas, por tentativa
//
//     O caso que isto resolve: a leitura termina aqui, o crédito é
//     descontado, e a resposta não chega ao navegador — rede caiu, aba
//     fechou, tempo estourou no caminho. A pessoa aperta "tentar de novo"
//     e, sem esta memória, pagaria de novo por um trabalho já feito.
//
//     Guarda em memória, não em disco: é proteção para minutos, não para
//     dias. Reinício do processo esvazia, e o pior caso volta a ser o de
//     hoje. Teto de 50 para não crescer sem limite.
// ---------------------------------------------------------------------
const TENTATIVAS_TTL_MS = 30 * 60 * 1000;
const TENTATIVAS_MAX = 50;
const tentativas = new Map();

function lembrarTentativa(id, texto) {
  if (!id) return;
  tentativas.set(id, { texto, quando: Date.now() });
  while (tentativas.size > TENTATIVAS_MAX) {
    tentativas.delete(tentativas.keys().next().value);
  }
}

function tentativaJaConcluida(id) {
  if (!id) return null;
  const t = tentativas.get(id);
  if (!t) return null;
  if (Date.now() - t.quando > TENTATIVAS_TTL_MS) {
    tentativas.delete(id);
    return null;
  }
  return t.texto;
}

const limiteLeitura = rateLimit({
  windowMs: 60 * 1000,
  max: env.LEITURAS_POR_MINUTO,
  standardHeaders: true,
  legacyHeaders: false,
  message: { erro: 'O oráculo pede uma pausa. Tente novamente em um minuto.' },
});

// ---------------------------------------------------------------------
// 5. Contrato de entrada
// ---------------------------------------------------------------------
// As tiragens vêm do MESMO arquivo que o front usa, por server/tiragens.js.
// Nome de casa, número de posições e relações não se escrevem aqui: até
// 31/08/2026 este trecho dizia apenas "as 6 posições da Cruz Cigana", sem
// nome nem função, e a tela dizia "Posição 1" — dois lugares falando da
// mesma coisa sem se conhecer. Agora só existe uma fonte.
const {
  TIRAGEM_POR_ID,
  ALIAS_LEGADO,
  IDS_ACEITOS,
  montaMensagem,
} = require('./tiragens');

const leituraSchema = z.object({
  pergunta: z.string().min(3).max(2000),
  modo: z
    .string()
    .refine((v) => IDS_ACEITOS.includes(v), { message: 'tiragem desconhecida' })
    .transform((v) => ALIAS_LEGADO.get(v) ?? v),
  profundidade: z.coerce.number().int().min(0).max(1000).default(500),
  // Identificador da TENTATIVA, não da pessoa. O navegador gera um por
  // leitura e reusa ao tentar de novo com as mesmas cartas. É o que
  // impede cobrar duas vezes quando a resposta conclui aqui e não chega
  // do outro lado. Opcional: quem não mandar continua funcionando.
  tentativaId: z.string().min(8).max(64).optional(),
  arcanosMaiores: z.array(z.string()).min(1).max(9),
  arcanosMenores: z.array(z.string()).min(1).max(9),
  baralhoCigano: z.array(z.string()).min(1).max(9),
});





// ---------------------------------------------------------------------
// 6. Healthcheck
// ---------------------------------------------------------------------
app.get('/api/oraculo/health', (req, res) => {
  res.json({ ok: true, app: 'oraculo-api', modelo: env.GEMINI_MODEL });
});

// ---------------------------------------------------------------------
// 6b. Quantas leituras ainda restam para quem está perguntando
// ---------------------------------------------------------------------
app.get('/api/oraculo/creditos', (req, res) => {
  res.json({
    restantes: restantes(req),
    total: env.LEITURAS_GRATIS,
    linkCompra: env.LINK_COMPRA || null,
  });
});

// ---------------------------------------------------------------------
// 7. Diagnóstico do modelo
//    Use uma vez, depois do deploy, para confirmar qual modelo a chave
//    realmente atende. Não invente nome de modelo: pergunte para a API.
//    Proteja com token para não expor publicamente.
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// 7b. Diagnostico de autorizacao — protegido por token
//
//     Existe para que "a recusa nao chegou ao provedor" seja uma medicao.
//     Devolve o contador de chamadas e quantas capacidades estao vivas.
//     NUNCA devolve capacidade, texto de leitura, IP ou pergunta.
// ---------------------------------------------------------------------
app.get('/api/oraculo/diagnostico', (req, res) => {
  if (!tokenDiagConfere(req)) {
    return res.status(404).end();
  }
  return res.json({
    chamadasAoProvedor,
    capacidades: capacidades.estado(),
  });
});

app.get('/api/oraculo/modelos', async (req, res) => {
  if (!tokenDiagConfere(req)) {
    return res.status(404).end();
  }
  try {
    const lista = [];
    for await (const m of await ai.models.list()) lista.push(m.name);
    res.json({ modelos: lista });
  } catch (err) {
    log('erro', 'listar_modelos_falhou', { msg: err.message });
    res.status(502).json({ erro: 'não foi possível listar os modelos' });
  }
});

// ---------------------------------------------------------------------
// 8. A leitura
// ---------------------------------------------------------------------
app.post('/api/oraculo/leitura', limiteLeitura, exigirCredito, async (req, res) => {
  const inicio = Date.now();
  const entrada = leituraSchema.safeParse(req.body);

  if (!entrada.success) {
    log('aviso', 'entrada_invalida', { erros: entrada.error.errors });
    return res.status(400).json({ erro: 'Os dados da consulta chegaram incompletos.' });
  }

  const d = entrada.data;

  // A contagem tem que fechar com a tiragem escolhida: uma carta de cada
  // sistema por posição, nem mais nem menos. Sem isto, uma Cruz Cigana
  // com 5 arcanos maiores entraria calada e a sexta tríade sairia sem
  // Arcano Maior — a IA preencheria o buraco sem avisar ninguém.
  const tiragemEscolhida = TIRAGEM_POR_ID.get(d.modo);
  const contagens = [d.arcanosMaiores.length, d.arcanosMenores.length, d.baralhoCigano.length];
  if (contagens.some((n) => n !== tiragemEscolhida.posicoes)) {
    log('aviso', 'contagem_nao_bate', {
      modo: d.modo,
      esperado: tiragemEscolhida.posicoes,
      recebido: contagens,
    });
    return res.status(400).json({
      erro: `${tiragemEscolhida.titulo} pede ${tiragemEscolhida.posicoes} cartas de cada baralho.`,
    });
  }

  const profundidadeTexto = d.profundidade < 300
    ? 'direta e prática'
    : d.profundidade > 700
      ? 'profunda, espiritual e cármica'
      : 'equilibrada';

  // A tiragem já foi validada acima: existe e as três listas têm
  // exatamente uma carta por posição.
  const tiragem = TIRAGEM_POR_ID.get(d.modo);

  // Esta tentativa já foi concluída antes? Devolve o que ficou guardado,
  // sem chamar o provedor e sem tocar no crédito.
  const jaFeita = tentativaJaConcluida(d.tentativaId);
  if (jaFeita) {
    liberarReserva(req);
    log('info', 'tentativa_reaproveitada', { modo: d.modo, restantes: restantes(req) });
    return res.json({
      leitura: jaFeita,
      creditosRestantes: restantes(req),
      reaproveitada: true,
      creditoConsumido: false,
      // Capacidade nova para a mesma leitura: quem reaproveita tambem
      // precisa poder pedir narracao e imagem. Nao vai para o log.
      capacidade: capacidades.emitir(jaFeita),
    });
  }

  const mensagem = montaMensagem(tiragem, d, profundidadeTexto);

  if (ehEnsaio(req)) {
    log('info', 'ensaio_de_leitura', { modo: d.modo, posicoes: tiragem.posicoes });
    return res.json({
      ensaio: true,
      modo: d.modo,
      titulo: tiragem.titulo,
      posicoes: tiragem.posicoes,
      prompt: mensagem,
    });
  }

  try {
    const resposta = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents: mensagem,
      config: { systemInstruction: SYSTEM_INSTRUCTION },
    }), 'leitura');

    const texto = resposta.text;
    if (!texto) {
      log('erro', 'resposta_vazia', { modo: d.modo });
      return res.status(502).json({ erro: 'O oráculo silenciou. Tente novamente.' });
    }

    consumirCredito(req);
    lembrarTentativa(d.tentativaId, texto);
    log('info', 'leitura_entregue', { modo: d.modo, ms: Date.now() - inicio, restantes: restantes(req) });
    // A capacidade nasce aqui e so aqui: e a prova de que ESTA leitura
    // saiu deste servidor. Vai na resposta, nunca no log.
    return res.json({
      leitura: texto,
      creditosRestantes: restantes(req),
      capacidade: capacidades.emitir(texto),
    });

  } catch (err) {
    // Aqui está a diferença central: o erro tem nome, tem log e chega na tela.
    log('erro', 'leitura_falhou', {
      modo: d.modo,
      ms: Date.now() - inicio,
      msg: err.message,
      status: err.status ?? null,
    });

    // Falha não consome crédito: consumirCredito() só roda depois de a
    // leitura ter sido entregue. O campo abaixo diz isso de forma
    // determinística, para a interface não precisar supor.
    const m = String(err.message || '');
    const semCredito = { creditoConsumido: false };

    if (m.includes('API key') || m.includes('API_KEY') || err.status === 401 || err.status === 403) {
      return res.status(500).json({ erro: 'O oráculo está temporariamente indisponível.', ...semCredito });
    }
    if (m.includes('model') || err.status === 404) {
      // Antes dizia "em manutenção", o que não era verdade: manutenção é
      // trabalho programado, e o que houve foi modelo indisponível.
      return res.status(502).json({ erro: 'O oráculo não conseguiu responder agora.', ...semCredito });
    }
    if (err.status === 429) {
      return res.status(429).json({ erro: 'O oráculo pede uma pausa. Tente em alguns minutos.', ...semCredito });
    }
    return res.status(502).json({ erro: 'Não foi possível completar a leitura agora.', ...semCredito });
  }
});

// ---------------------------------------------------------------------
// 9. Narração da leitura (TTS)
//    Devolve áudio PCM 16-bit em base64, que é o que o front já sabe tocar.
// ---------------------------------------------------------------------
// O corpo nao carrega mais o texto da leitura. Ele vem da capacidade,
// do lado de ca. Ate 05/09/2026 esta rota aceitava 20.000 caracteres
// livres do navegador e os reenviava ao provedor: era um proxy de IA
// com outro nome.
app.post('/api/oraculo/narracao', limiteLeitura, exigirCapacidade('narracao'), async (req, res) => {
  const entrada = { data: { texto: req.textoDaLeitura } };

  // Ensaio: prova que a autorizacao foi aceita e para no instante
  // anterior ao provedor. Nao gasta credito e nao gera audio.
  if (ehEnsaio(req)) {
    log('info', 'ensaio_narracao', { caracteres: entrada.data.texto.length });
    return res.json({ ensaio: true, escopo: 'narracao', caracteres: entrada.data.texto.length });
  }

  // Dois passos, e a ordem importa.
  //
  // O modelo de voz FALA o que recebe: ele não reescreve. Mandar para ele
  // "converta a leitura abaixo em versão narrada" fazia com que às vezes
  // ele respondesse em TEXTO, e o endpoint devolvia 502 sem áudio nenhum.
  // Intermitente, porque dependia de o modelo interpretar a instrução como
  // ordem ou como conteúdo a ser lido.
  //
  // Agora: o modelo de texto faz o roteiro, o modelo de voz só narra.
  const roteiroPrompt = `Você é uma Mentora Espiritual firme, segura e visionária.

Converta a leitura abaixo em uma versão falada, pronta para ser narrada em voz alta.

Diretrizes obrigatórias:
- Linguagem natural, fluida e magnética.
- Frases levemente mais curtas do que no texto escrito.
- Tom seguro, calmo e confiante.
- Não use emojis, não use listas, não use marcação.
- Não mencione nomes de seções.
- Narrativa contínua, do começo ao fim.

Encerre exatamente com:
"O que se revelou aqui é maior do que coincidência. É sincronicidade. Mas sincronicidade só prospera quando há coragem. Faça a sua parte com clareza e decisão, e o Universo sustenta o movimento. Você já viu o que precisava ver. Agora avance. Que assim seja."

Responda APENAS com o texto a ser narrado, sem comentários seus.

Leitura:
${entrada.data.texto}`;

  try {
    const roteiro = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents: roteiroPrompt,
    }), 'narracao-roteiro');

    const falar = roteiro.text;
    if (!falar) {
      log('erro', 'narracao_sem_roteiro');
      return res.status(502).json({ erro: 'A narração não pôde ser gerada agora.' });
    }

    // Agora sim: só o texto, sem instrução nenhuma junto.
    const r = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_TTS_MODEL,
      contents: [{ parts: [{ text: falar }] }],
      config: {
        responseModalities: ['AUDIO'],
        speechConfig: { voiceConfig: { prebuiltVoiceConfig: { voiceName: 'Kore' } } },
      },
    }), 'narracao-audio');

    const audio = r.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
    if (!audio) {
      // Registra o que veio no lugar do áudio. Sem isso, o diagnóstico
      // deste caso levou mais tempo do que devia.
      const parte = r.candidates?.[0]?.content?.parts?.[0];
      log('erro', 'narracao_sem_audio', {
        veio_texto: parte?.text ? parte.text.slice(0, 200) : null,
        finishReason: r.candidates?.[0]?.finishReason ?? null,
      });
      return res.status(502).json({ erro: 'A narração não pôde ser gerada agora.' });
    }
    capacidades.consumir(req.capacidade, 'narracao');
    log('info', 'narracao_entregue', { bytes: audio.length });
    return res.json({ audio });
  } catch (err) {
    log('erro', 'narracao_falhou', { msg: err.message, status: err.status ?? null });
    return res.status(502).json({ erro: 'A narração não pôde ser gerada agora.' });
  }
});

// ---------------------------------------------------------------------
// 10. Imagem simbólica da leitura
// ---------------------------------------------------------------------
// A rota mais cara do sistema, e a que estava mais desprotegida: duas
// chamadas ao provedor, uma delas de geracao de imagem, sem exigir nada.
app.post('/api/oraculo/imagem', limiteLeitura, exigirCapacidade('imagem'), async (req, res) => {
  const entrada = { data: { texto: req.textoDaLeitura } };

  if (ehEnsaio(req)) {
    log('info', 'ensaio_imagem', { caracteres: entrada.data.texto.length });
    return res.json({ ensaio: true, escopo: 'imagem', caracteres: entrada.data.texto.length });
  }

  // Idempotencia: se esta capacidade ja produziu uma imagem, devolve a
  // mesma. Retentativa nao vira chamada nova ao provedor em silencio —
  // e nem consome outro uso.
  if (req.jaPronto) {
    log('info', 'imagem_reaproveitada');
    return res.json({ imagem: req.jaPronto, reaproveitada: true });
  }

  try {
    const temas = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents: `Analise esta leitura de tarot e identifique as 3 cores vibrantes predominantes e os 2 símbolos arquetípicos centrais que representam essa energia. Responda apenas com as cores e símbolos: ${entrada.data.texto}`,
    }), 'imagem-temas');

    const paleta = temas.text || 'Ouro, Índigo, Violeta. Luz e Estrela.';

    const r = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_IMAGE_MODEL,
      contents: {
        parts: [{
          text: `Create a cinematic symbolic spiritual image representing the vibrational frequency revealed in this tarot reading.

Visual Themes & Palette:
${paleta}

Visual direction:
- Contemporary mystical aesthetic
- Poetic realism
- VIBRANT AND SATURATED COLORS reflecting the identified palette
- Atmospheric depth and cinematic lighting
- Cinematic composition
- Powerful spiritual symbolism
- No text, no watermark
- Vertical format (9:16)
- High detail, premium modern spiritual artwork

The image must feel:
- Visionary and Sacred
- Empowering and Vibrant
- Like destiny materializing in full color

Avoid:
- Traditional tarot card borders
- Text overlays
- Low saturation or dull colors`,
        }],
      },
      config: { imageConfig: { aspectRatio: '9:16' } },
    }), 'imagem');

    const partes = r.candidates?.[0]?.content?.parts || [];
    const img = partes.find((p) => p.inlineData)?.inlineData?.data;
    if (!img) {
      log('erro', 'imagem_sem_retorno');
      return res.status(502).json({ erro: 'A imagem não pôde ser gerada agora.' });
    }
    capacidades.consumir(req.capacidade, 'imagem');
    capacidades.guardarResultado(req.capacidade, 'imagem', img);
    log('info', 'imagem_entregue', { bytes: img.length });
    return res.json({ imagem: img });
  } catch (err) {
    log('erro', 'imagem_falhou', { msg: err.message, status: err.status ?? null });
    return res.status(502).json({ erro: 'A imagem não pôde ser gerada agora.' });
  }
});

// ---------------------------------------------------------------------
// 11. Conselho rápido da landing
// ---------------------------------------------------------------------
// ---------------------------------------------------------------------
// CONSELHO — o caso que NAO pode ser fechado nesta fase, e por que
//
// Esta rota e disparada na LANDING, antes de existir qualquer leitura.
// Nao ha leitura a que vincular uma capacidade, e exigir uma quebraria
// o caminho legitimo da interface — que a Fase 0A manda preservar.
//
// Fechar de verdade exige uma decisao comercial que Ana ainda nao tomou:
// o conselho rapido e cortesia de vitrine (e continua chamando o provedor
// sem credito) ou passa a exigir algo de quem chega? Isso e preco e
// oferta, nao tecnica. Registrado como conflito, NAO decidido aqui.
//
// O que da para fazer sem decidir nada, e foi feito:
// a carta passou a ser validada contra as 114 do baralho. Antes, o campo
// aceitava QUALQUER texto de 2 a 120 caracteres e o mandava para o
// provedor — isto e, a rota gerava texto sobre o que se pedisse. Agora o
// conjunto de entradas possiveis e fechado e conhecido.
//
// O que continua aberto, dito com todas as letras: a rota ainda chama o
// provedor sem exigir credito, limitada ao teto por minuto por endereco.
// ---------------------------------------------------------------------
const MANIFESTO_CARTAS = require('../src/cartas.json');

// 114 cartas, 110 NOMES distintos: "A Torre", "A Estrela", "A Lua" e
// "O Sol" existem nos Arcanos Maiores e tambem no Baralho Cigano. E o
// mesmo motivo pelo qual a arte e resolvida por baralho+nome, e nunca
// so por nome, em src/App.tsx.
//
// Aqui o conjunto de NOMES basta: o conselho rapido recebe um nome de
// carta, nao um baralho, e a pergunta que esta trava responde e apenas
// "isto e uma carta deste produto?".
const CARTAS_VALIDAS = new Set(MANIFESTO_CARTAS.cartas.map((c) => c.nome));

const conselhoSchema = z.object({
  carta: z
    .string()
    .min(2)
    .max(120)
    .refine((v) => CARTAS_VALIDAS.has(v), { message: 'carta desconhecida' }),
});

app.post('/api/oraculo/conselho', limiteLeitura, async (req, res) => {
  const entrada = conselhoSchema.safeParse(req.body);
  if (!entrada.success) {
    log('aviso', 'conselho_carta_invalida');
    return res.status(400).json({ erro: 'Carta não informada.' });
  }

  if (ehEnsaio(req)) {
    log('info', 'ensaio_conselho');
    return res.json({ ensaio: true, escopo: 'conselho', cartasValidas: CARTAS_VALIDAS.size });
  }

  try {
    const r = await comRetry(() => ai.models.generateContent({
      model: env.GEMINI_MODEL,
      contents: `Dê um conselho de uma frase curta e profunda baseado na carta de tarot "${entrada.data.carta}". Seja místico e direto. Responda em Português.`,
    }), 'conselho');
    return res.json({ conselho: r.text || 'A sincronicidade está em movimento.' });
  } catch (err) {
    log('erro', 'conselho_falhou', { msg: err.message });
    return res.status(502).json({ erro: 'Aguarde o momento certo para a revelação.' });
  }
});

// ---------------------------------------------------------------------
// 12. Token efêmero para a sessão de voz
//
//     A sessão de voz abre WebSocket direto do navegador para o Google.
//     Não passa por proxy: o áudio é bidirecional e em tempo real, e um
//     intermediário aqui só adicionaria atraso e ponto de falha.
//
//     Mas o navegador precisa de ALGUMA credencial para abrir esse canal.
//     A chave da casa não pode ir: ela é permanente e vale para tudo.
//     O token efêmero resolve: nasce aqui no servidor, vale para UMA
//     sessão, expira em minutos e só serve para o modelo de voz.
//
//     É a diferença entre emprestar a chave da casa e abrir a porta.
// ---------------------------------------------------------------------
app.post('/api/oraculo/token-voz', limiteLeitura, exigirCredito, async (req, res) => {
  try {
    const agora = Date.now();
    const token = await ai.authTokens.create({
      config: {
        uses: 1,                                                   // um único uso
        expireTime: new Date(agora + 30 * 60 * 1000).toISOString(), // sessão morre em 30min
        newSessionExpireTime: new Date(agora + 60 * 1000).toISOString(), // 1min para começar
        liveConnectConstraints: {
          model: env.GEMINI_VOZ_MODEL,
          config: {
            responseModalities: ['AUDIO'],
            systemInstruction: SYSTEM_INSTRUCTION + VOZ_INSTRUCAO_EXTRA,
          },
        },
        httpOptions: { apiVersion: 'v1alpha' },
      },
    });

    consumirCredito(req);
    log('info', 'token_voz_emitido', { restantes: restantes(req) });

    return res.json({
      token: token.name,
      modelo: env.GEMINI_VOZ_MODEL,
      creditosRestantes: restantes(req),
    });
  } catch (err) {
    log('erro', 'token_voz_falhou', { msg: err.message, status: err.status ?? null });
    return res.status(502).json({ erro: 'A sessão de voz não pôde ser aberta agora.' });
  }
});

// ---------------------------------------------------------------------
// 13. Sobe
// ---------------------------------------------------------------------
const servidor = app.listen(env.PORT, '127.0.0.1', () => {
  log('info', 'servico_no_ar', { porta: env.PORT, modelo: env.GEMINI_MODEL });
});

// ---------------------------------------------------------------------
// 14. Encerramento com graça
//
//     O processo morria sujo, e isso custava três coisas:
//
//     1. A gravação de créditos é agrupada com um setTimeout de 2s. Um
//        restart dentro dessa janela descartava o crédito que a pessoa
//        acabou de gastar. E restart não é hipótese remota: o teto de
//        memória é 300M e uma narração sozinha leva o processo de 81MB
//        para 129MB.
//     2. Requisição em voo morria no meio, sem explicação para quem
//        estava esperando.
//     3. O motivo de uma queda inesperada se perdia, porque não havia
//        onde registrar.
//
//     Auditoria arquitetural de 17/08/2026, item 2 do roadmap.
// ---------------------------------------------------------------------
let encerrando = false;

function encerraComGraca(sinal) {
  if (encerrando) return; // o PM2 manda SIGINT e SIGTERM; não fazer duas vezes
  encerrando = true;

  log('info', 'encerrando_com_graca', { sinal });

  // Grava o ledger AGORA. gravarCreditos() é debounced de propósito para o
  // caminho normal; aqui a escrita tem que ser imediata, com a mesma troca
  // atômica do original para nunca deixar arquivo pela metade.
  try {
    if (gravacaoPendente) {
      clearTimeout(gravacaoPendente);
      gravacaoPendente = null;
    }
    gravarCreditosAgora();
    log('info', 'creditos_gravados_no_encerramento', { ips: Object.keys(creditos).length });
  } catch (err) {
    log('erro', 'creditos_perdidos_no_encerramento', { msg: err.message });
  }

  // Para de aceitar conexão nova e deixa a que está em voo terminar.
  servidor.close(() => {
    log('info', 'servico_encerrado', { sinal });
    process.exit(0);
  });

  // Rede de segurança. Uma narração pode levar 150s e esperar isso travaria
  // o deploy; 20s cobre leitura e conselho. Narração longa ainda morre — e é
  // exatamente por isso que a narração assíncrona é o item 7 do roadmap:
  // depois dela não existe mais requisição longa para drenar.
  setTimeout(() => {
    log('aviso', 'encerramento_forcado', { sinal, espera_s: 20 });
    process.exit(0);
  }, 20_000).unref();
}

process.on('SIGTERM', () => encerraComGraca('SIGTERM'));
process.on('SIGINT', () => encerraComGraca('SIGINT'));

process.on('uncaughtException', (err) => {
  log('erro', 'excecao_nao_tratada', { msg: err.message, stack: err.stack });
  encerraComGraca('uncaughtException');
});

process.on('unhandledRejection', (motivo) => {
  log('erro', 'promessa_rejeitada', { msg: String(motivo) });
});
