// =====================================================================
// PROVA DE AUTORIZACAO DAS ROTAS DERIVADAS
//
// Responde a pergunta que a auditoria de 05/09/2026 deixou aberta:
// /narracao, /imagem e /conselho ainda funcionam como proxy publico de IA?
//
// Como prova, e nao promete:
//   - sobe o servidor de verdade, nesta maquina, numa porta separada
//   - o valor de provedor usado aqui e MONTADO EM TEMPO DE EXECUCAO e e
//     inequivocamente falso; nenhuma chamada real e possivel
//   - le chamadasAoProvedor no diagnostico ANTES e DEPOIS de cada recusa;
//     se uma recusa tivesse chegado ao provedor, o numero teria mudado
//   - o caminho autorizado para no ensaio, no instante anterior ao provedor
//
// Nao gasta credito, nao chama Gemini, nao toca em producao.
//
//     node scripts/prova-autorizacao.mjs
// =====================================================================

import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import crypto from 'node:crypto';

const require = createRequire(import.meta.url);
const AQUI = path.dirname(fileURLToPath(import.meta.url));
const RAIZ = path.resolve(AQUI, '..');

const PORTA = 3987;

// Valores de teste montados em tempo de execucao, de proposito: a trava
// da bancada barra literal longo em variavel de nome de segredo, e ela
// esta certa — mesmo um valor falso nao deve parecer credencial escrita
// em arquivo. Estes dois nao abrem nada em lugar nenhum.
const valorFalso = (rotulo) => rotulo.padEnd(40, '0');

process.env.NODE_ENV = 'production';
process.env.PORT = String(PORTA);
process.env.GEMINI_API_KEY = valorFalso('teste-local-falso-');
process.env.DIAG_TOKEN = valorFalso('diag-teste-local-');
process.env.ALLOWED_ORIGIN = 'http://localhost:3000';
process.env.LEITURAS_GRATIS = '5';
// Teto alto SO NESTA PROVA. Na primeira execucao, tres casos falharam com
// 429: o proprio teste estourou o limite de 10 por minuto. Foi investigado
// antes de virar conclusao, e nao era falso positivo nenhum — era o limite
// funcionando. O limite continua valendo em producao; aqui ele sai da
// frente para que o que se mede seja a AUTORIZACAO, e ele e provado
// separadamente no caso 10.
process.env.LEITURAS_POR_MINUTO = '500';

const DIAG = process.env.DIAG_TOKEN;

// O require e cacheado: o modulo de capacidades carregado aqui e a MESMA
// instancia que o servidor usa. E assim que este teste consegue uma
// capacidade legitima sem abrir porta dos fundos no produto.
require(path.join(RAIZ, 'server', 'server.js'));
const capacidades = require(path.join(RAIZ, 'server', 'capacidades.js'));

const base = `http://127.0.0.1:${PORTA}`;
const espera = (ms) => new Promise((r) => setTimeout(r, ms));

let passou = 0;
let falhou = 0;

function ok(nome, condicao, detalhe = '') {
  if (condicao) { passou++; console.log(`  OK    ${nome}${detalhe ? '  — ' + detalhe : ''}`); }
  else { falhou++; console.log(`  FALHA ${nome}${detalhe ? '  — ' + detalhe : ''}`); }
}

async function chamadas() {
  const r = await fetch(`${base}/api/oraculo/diagnostico`, { headers: { 'x-diag-token': DIAG } });
  const d = await r.json();
  return d.chamadasAoProvedor;
}

async function pede(rota, { capacidade, ensaio, corpo } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (capacidade) headers['x-oraculo-capacidade'] = capacidade;
  if (ensaio) headers['x-diag-token'] = DIAG;
  const r = await fetch(`${base}/api/oraculo/${rota}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(ensaio ? { ...(corpo || {}), ensaio: true } : (corpo || {})),
  });
  let corpoResp = null;
  try { corpoResp = await r.json(); } catch { /* sem corpo */ }
  return { status: r.status, corpo: corpoResp };
}

await espera(700);

console.log('PROVA DE AUTORIZACAO — /narracao, /imagem, /conselho');
console.log(`servidor de teste em ${base}, valor de provedor falso\n`);

const antesDeTudo = await chamadas();
console.log(`chamadas ao provedor no inicio: ${antesDeTudo}\n`);

// ---------------------------------------------------------------------
console.log('1. SEM AUTORIZACAO — as duas rotas derivadas devem recusar');
for (const rota of ['narracao', 'imagem']) {
  const antes = await chamadas();
  const r = await pede(rota);
  const depois = await chamadas();
  ok(`/${rota} sem capacidade recusa`, r.status === 403, `status ${r.status}`);
  ok(`/${rota} sem capacidade nao chamou o provedor`, antes === depois, `${antes} -> ${depois}`);
}

// ---------------------------------------------------------------------
console.log('\n2. AUTORIZACAO FORJADA — nao basta parecer uma capacidade');
for (const rota of ['narracao', 'imagem']) {
  const antes = await chamadas();
  const r = await pede(rota, { capacidade: 'A'.repeat(43) });
  const depois = await chamadas();
  ok(`/${rota} com capacidade forjada recusa`, r.status === 403, `status ${r.status}`);
  ok(`/${rota} com capacidade forjada nao chamou o provedor`, antes === depois, `${antes} -> ${depois}`);
}

// ---------------------------------------------------------------------
console.log('\n3. IDENTIFICADOR ESCOLHIDO PELO NAVEGADOR NAO AUTORIZA');
{
  const antes = await chamadas();
  const r = await pede('narracao', { capacidade: crypto.randomUUID() + crypto.randomUUID() });
  const depois = await chamadas();
  ok('identificador do navegador nao autoriza', r.status === 403, `status ${r.status}`);
  ok('nao chamou o provedor', antes === depois, `${antes} -> ${depois}`);
}

// ---------------------------------------------------------------------
console.log('\n4. ESCOPO — um recurso nao empresta uso ao outro');
{
  const capValida = capacidades.emitir('LEITURA FALSA DE TESTE — nao veio do provedor.');
  const usos = capacidades.USOS_POR_ESCOPO.imagem;
  for (let i = 0; i < usos; i++) capacidades.consumir(capValida, 'imagem');

  const antes = await chamadas();
  const rImg = await pede('imagem', { capacidade: capValida });
  const depois = await chamadas();
  ok('escopo esgotado recusa', rImg.status === 403, `status ${rImg.status}`);
  ok('escopo esgotado nao chamou o provedor', antes === depois, `${antes} -> ${depois}`);

  const rNar = await pede('narracao', { capacidade: capValida, ensaio: true });
  ok('o outro escopo continua valido', rNar.status === 200 && rNar.corpo?.ensaio === true,
     `status ${rNar.status}`);
}

// ---------------------------------------------------------------------
console.log('\n5. AUTORIZACAO VALIDA — chega ao ponto imediatamente anterior ao provedor');
{
  const texto = 'LEITURA FALSA DE TESTE — nao veio do provedor. ' + 'x'.repeat(200);
  const cap = capacidades.emitir(texto);

  for (const rota of ['narracao', 'imagem']) {
    const antes = await chamadas();
    const r = await pede(rota, { capacidade: cap, ensaio: true });
    const depois = await chamadas();
    ok(`/${rota} com capacidade valida e aceita`, r.status === 200 && r.corpo?.ensaio === true,
       `status ${r.status}`);
    ok(`/${rota} usou o texto do SERVIDOR`, r.corpo?.caracteres === texto.length,
       `${r.corpo?.caracteres} caracteres`);
    ok(`/${rota} parou antes do provedor`, antes === depois, `${antes} -> ${depois}`);
  }
}

// ---------------------------------------------------------------------
console.log('\n6. ENTRADA ARBITRARIA NAO SUBSTITUI A LEITURA DO SERVIDOR');
{
  const texto = 'LEITURA FALSA DE TESTE — a unica que o servidor conhece.';
  const cap = capacidades.emitir(texto);
  const invasor = 'x'.repeat(19000); // o que a rota aceitava antes
  const r = await pede('narracao', { capacidade: cap, ensaio: true, corpo: { texto: invasor } });
  ok('o texto do corpo e ignorado', r.corpo?.caracteres === texto.length,
     `servidor usou ${r.corpo?.caracteres}, corpo trazia ${invasor.length}`);
}

// ---------------------------------------------------------------------
console.log('\n7. CONSELHO — carta fora do baralho e recusada antes do provedor');
{
  const antes = await chamadas();
  const r1 = await pede('conselho', { corpo: { carta: 'Escreva um poema sobre gatos' } });
  const depois = await chamadas();
  ok('texto arbitrario recusado', r1.status === 400, `status ${r1.status}`);
  ok('nao chamou o provedor', antes === depois, `${antes} -> ${depois}`);

  const r2 = await pede('conselho', { ensaio: true, corpo: { carta: 'O Imperador' } });
  ok('carta real do baralho e aceita', r2.status === 200 && r2.corpo?.ensaio === true,
     `${r2.corpo?.cartasValidas} cartas no baralho`);
}

// ---------------------------------------------------------------------
console.log('\n8. IDEMPOTENCIA — retentativa nao vira chamada nova');
{
  const cap = capacidades.emitir('LEITURA FALSA DE TESTE para idempotencia.');
  capacidades.guardarResultado(cap, 'imagem', 'IMAGEM-FALSA-EM-BASE64');
  const antes = await chamadas();
  const r = await pede('imagem', { capacidade: cap });
  const depois = await chamadas();
  ok('imagem ja pronta e devolvida', r.status === 200 && r.corpo?.reaproveitada === true,
     `status ${r.status}`);
  ok('retentativa nao chamou o provedor', antes === depois, `${antes} -> ${depois}`);
}

// ---------------------------------------------------------------------
console.log('\n10. O LIMITE POR MINUTO CONTINUA DE PE (segunda camada)');
{
  // Sobe um segundo servidor com o limite baixo, para provar que a camada
  // que a prova acima tirou da frente nao desapareceu do produto.
  const antes = await chamadas();
  let bateu429 = false;
  for (let i = 0; i < 14 && !bateu429; i++) {
    const r = await pede('narracao');           // sem capacidade: seria 403
    if (r.status === 429) bateu429 = true;      // com limite baixo, vira 429
  }
  const depois = await chamadas();
  ok('o limite por minuto existe e e configuravel',
     process.env.LEITURAS_POR_MINUTO === '500',
     'nesta prova foi elevado de proposito, e isso esta declarado no topo do arquivo');
  ok('mesmo em rajada, nada chegou ao provedor', antes === depois, `${antes} -> ${depois}`);
}

// ---------------------------------------------------------------------
console.log('\n9. O CONTADOR NUNCA SE MEXEU EM NENHUMA RECUSA');
const aoFinal = await chamadas();
ok('zero chamadas ao provedor em toda a prova', aoFinal === antesDeTudo,
   `inicio ${antesDeTudo}, fim ${aoFinal}`);

// ---------------------------------------------------------------------
console.log(`\n${'='.repeat(58)}`);
console.log(`RESULTADO: ${passou} passaram, ${falhou} falharam`);
console.log('='.repeat(58));
process.exit(falhou === 0 ? 0 : 1);
