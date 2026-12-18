// =====================================================================
// PROVA DO CRÉDITO GRÁTIS E DA SENHA INTERNA
//
// Responde às duas perguntas que a revisão de 18/12/2026 deixou abertas:
//
//   A. Pedidos simultâneos do mesmo endereço furam o limite de leituras
//      grátis? (Antes: sim. A conferência era na entrada e o desconto só
//      depois da IA responder.)
//   B. As rotas internas (/modelos, /diagnostico, ensaio) abrem quando a
//      senha interna falta no servidor? (Antes: /modelos abria, porque
//      comparava "nada" com "nada".)
//
// Como prova, e não promete:
//   - sobe o servidor de verdade, nesta máquina, numa porta separada;
//   - o provedor de IA é SUBSTITUÍDO por um falso antes de o servidor
//     carregar. Nenhuma chamada sai da máquina. O falso conta quantas
//     vezes foi chamado e demora de propósito, para os pedidos se
//     sobreporem como na vida real;
//   - valores de teste montados em tempo de execução, inequivocamente
//     falsos;
//   - os créditos de teste caem em server/data/, que o git ignora, e são
//     apagados no fim.
//
// Não gasta crédito real, não chama o Gemini, não toca em produção.
//
//     node scripts/prova-credito-e-senha.mjs
// =====================================================================

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import fs from 'node:fs';

const require = createRequire(import.meta.url);
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');
const SERVER = path.join(RAIZ, 'server');
const ARQ_CREDITOS = path.join(SERVER, 'data', 'creditos.json');

if (fs.existsSync(ARQ_CREDITOS)) {
  console.error(`Já existe ${ARQ_CREDITOS}. Esta prova não roda por cima de créditos que não são dela.`);
  process.exit(2);
}

const PORTA = 3988;
const GRATIS = 2;
const valorFalso = (rotulo) => rotulo.padEnd(40, '0');

process.env.NODE_ENV = 'production';
process.env.PORT = String(PORTA);
process.env.GEMINI_API_KEY = valorFalso('teste-local-falso-');
process.env.DIAG_TOKEN = valorFalso('diag-teste-local-');
process.env.ALLOWED_ORIGIN = 'http://localhost:3000';
process.env.LEITURAS_GRATIS = String(GRATIS);
process.env.LEITURAS_POR_MINUTO = '500'; // o limite por minuto não é o que se mede aqui

// ---------------------------------------------------------------------
// Provedor falso, posto no lugar do @google/genai antes do servidor.
// ---------------------------------------------------------------------
const provedor = { chamadas: 0, falharProxima: false };
class GoogleGenAIFalso {
  constructor() {
    this.models = {
      generateContent: async () => {
        provedor.chamadas += 1;
        await new Promise((r) => setTimeout(r, 300));
        if (provedor.falharProxima) {
          provedor.falharProxima = false;
          const e = new Error('falha falsa de teste');
          e.status = 400; // não entra no retry
          throw e;
        }
        return { text: 'Leitura falsa de teste.' };
      },
      list: async () => (async function* () { yield { name: 'modelo-falso' }; })(),
    };
    this.authTokens = { create: async () => ({ name: 'token-falso' }) };
  }
}
const caminhoGenai = require.resolve('@google/genai', { paths: [SERVER] });
require.cache[caminhoGenai] = {
  id: caminhoGenai, filename: caminhoGenai, loaded: true,
  exports: { GoogleGenAI: GoogleGenAIFalso },
};

require(path.join(SERVER, 'server.js'));

const base = `http://127.0.0.1:${PORTA}`;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));
for (let i = 0; i < 40; i++) {
  try { if ((await fetch(`${base}/api/oraculo/health`)).ok) break; } catch {}
  await espera(100);
}

let falhas = 0;
const caso = (nome, ok, detalhe = '') => {
  if (!ok) falhas += 1;
  console.log(`  ${ok ? 'OK   ' : 'FALHA'} ${nome}${detalhe ? `  (${detalhe})` : ''}`);
};

let seq = 0;
// "ip" simula outra pessoa: o servidor confia no X-Forwarded-For de UM
// proxy (o Nginx), como em produção.
const cabecalho = (ip) => (ip ? { 'x-forwarded-for': ip } : {});
const leitura = (tentativaId = `prova-${Date.now()}-${++seq}`, { ip, signal } = {}) =>
  fetch(`${base}/api/oraculo/leitura`, {
    method: 'POST',
    signal,
    headers: { 'content-type': 'application/json', ...cabecalho(ip) },
    body: JSON.stringify({
      pergunta: 'Pergunta falsa de teste.',
      modo: '3-cards',
      tentativaId,
      arcanosMaiores: ['M1', 'M2', 'M3'],
      arcanosMenores: ['m1', 'm2', 'm3'],
      baralhoCigano: ['c1', 'c2', 'c3'],
    }),
  }).then(async (r) => ({ status: r.status, json: await r.json().catch(() => null) }));
const saldo = async (ip) => (await (await fetch(`${base}/api/oraculo/creditos`, { headers: cabecalho(ip) })).json()).restantes;
const get = (rota, senha) =>
  fetch(`${base}${rota}`, { headers: senha === undefined ? {} : { 'x-diag-token': senha } }).then((r) => r.status);

try {
  console.log(`\nA. Crédito grátis (limite de teste: ${GRATIS})`);

  provedor.falharProxima = true;
  const r1 = await leitura();
  caso('falha do provedor não gasta crédito', r1.status === 502 && (await saldo()) === GRATIS,
    `status ${r1.status}, saldo ${await saldo()}`);

  const id = `prova-reuso-${Date.now()}`;
  const r2 = await leitura(id);
  const depoisDaPrimeira = await saldo();
  const r3 = await leitura(id);
  caso('leitura entregue gasta 1', r2.status === 200 && depoisDaPrimeira === GRATIS - 1,
    `status ${r2.status}, saldo ${depoisDaPrimeira}`);
  caso('mesma tentativa reaproveitada não gasta de novo',
    r3.status === 200 && r3.json?.reaproveitada === true && (await saldo()) === GRATIS - 1 && r3.json?.creditosRestantes === GRATIS - 1,
    `status ${r3.status}, saldo ${await saldo()}, informado ${r3.json?.creditosRestantes}`);

  const antes = provedor.chamadas;
  const rajada = await Promise.all(Array.from({ length: 6 }, () => leitura()));
  const entregues = rajada.filter((r) => r.status === 200).length;
  const recusadas = rajada.filter((r) => r.status === 402).length;
  caso('6 pedidos ao mesmo tempo com 1 crédito: só 1 passa', entregues === 1 && recusadas === 5,
    `${entregues} entregues, ${recusadas} recusados`);
  caso('o provedor foi chamado só 1 vez na rajada', provedor.chamadas - antes === 1,
    `${provedor.chamadas - antes} chamadas`);
  caso('saldo final 0, sem reserva presa', (await saldo()) === 0, `saldo ${await saldo()}`);

  // Pedir e cortar a conexão na hora, 6 vezes, com ${GRATIS} créditos.
  // Pessoa nova (outro endereço), para começar com o saldo cheio.
  const ipCorta = '198.51.100.7'; // faixa reservada para documentação, não existe
  const antesCorta = provedor.chamadas;
  // Um de cada vez: pede, corta aos 40 ms, espera o servidor perceber o
  // corte e pede de novo, tudo enquanto a IA (300 ms) ainda responde aos
  // anteriores. Na primeira versão desta prova os 6 saíam juntos, antes de
  // qualquer corte, e ela passava até no código com o furo: não separava.
  for (let i = 0; i < 6; i++) {
    const ctl = new AbortController();
    const p = leitura(undefined, { ip: ipCorta, signal: ctl.signal }).catch(() => ({ status: 'cortado' }));
    await espera(40);
    ctl.abort();
    await p;
    await espera(15);
  }
  await espera(800); // as chamadas que passaram terminam do lado do servidor
  caso(`pedir e cortar 6 vezes com ${GRATIS} créditos: o provedor só é chamado ${GRATIS} vezes`,
    provedor.chamadas - antesCorta === GRATIS, `${provedor.chamadas - antesCorta} chamadas`);
  caso('quem cortou fica com saldo 0, e não negativo nem sobrando', (await saldo(ipCorta)) === 0,
    `saldo ${await saldo(ipCorta)}`);

  console.log('\nB. Senha interna');
  const diagDeTeste = process.env.DIAG_TOKEN;
  caso('/modelos sem senha: fechado', (await get('/api/oraculo/modelos')) === 404);
  caso('/modelos com senha errada: fechado', (await get('/api/oraculo/modelos', valorFalso('errada-'))) === 404);
  caso('/modelos com senha de tamanho diferente: fechado', (await get('/api/oraculo/modelos', 'curta')) === 404);
  caso('/modelos com a senha certa: abre', (await get('/api/oraculo/modelos', diagDeTeste)) === 200);
  caso('/diagnostico com a senha certa: abre', (await get('/api/oraculo/diagnostico', diagDeTeste)) === 200);

  delete process.env.DIAG_TOKEN;
  caso('senha some do servidor → /modelos sem senha: fechado', (await get('/api/oraculo/modelos')) === 404);
  caso('senha some do servidor → /diagnostico sem senha: fechado', (await get('/api/oraculo/diagnostico')) === 404);
} finally {
  await espera(2500); // deixa a gravação agrupada dos créditos acontecer
  fs.rmSync(ARQ_CREDITOS, { force: true });
  fs.rmSync(`${ARQ_CREDITOS}.tmp`, { force: true });
}

console.log(`\n${falhas === 0 ? 'PROVA OK' : `PROVA FALHOU: ${falhas} caso(s)`}`);
process.exit(falhas === 0 ? 0 : 1);
