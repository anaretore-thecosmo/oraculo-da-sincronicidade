// =====================================================================
// PROVA DE UNIFORMIDADE DO EMBARALHAMENTO
//
//   node scripts/prova-uniformidade.mjs            invariantes + estatistica
//   node scripts/prova-uniformidade.mjs --rapido   so as invariantes
//
// Mede a MESMA funcao que roda em producao: importa src/embaralhar.js,
// que e o arquivo que o App.tsx usa. Nao ha copia aqui — copia provaria
// a copia.
//
// -----------------------------------------------------------------
// DUAS PROVAS SEPARADAS, DE PROPOSITO
//
// 1. INVARIANTES (deterministicas)
//    Nenhuma carta some, nenhuma duplica, o tamanho nao muda, a origem
//    nao e alterada, o baralho continua sendo o mesmo conjunto. Isso vale
//    SEMPRE, em toda execucao, e falha aqui e defeito de verdade.
//
// 2. ESTATISTICA (probabilistica)
//    Qui-quadrado da distribuicao. Um teste estatistico honesto falha de
//    vez em quando por acaso — e um teste que falha sozinho de vez em
//    quando ensina o time a ignorar vermelho, que e pior que nao ter teste.
//
//    Por isso a estatistica NAO entra no prebuild, e a margem e frouxa de
//    proposito: reprova so em 0,1% (p < 0.001). Com 55 graus de liberdade
//    o corte fica em ~99, e o algoritmo antigo dava 32.841. A margem
//    distingue "enviesado" de "azar", que e o que interessa aqui.
// =====================================================================

import { embaralhar, indiceAleatorio } from '../src/embaralhar.js';

const RAPIDO = process.argv.includes('--rapido');
const RODADAS = 200_000;

// Tamanhos reais dos tres baralhos do produto.
const BARALHOS = [
  { nome: 'Arcanos Maiores', n: 22 },
  { nome: 'Arcanos Menores', n: 56 },
  { nome: 'Baralho Cigano', n: 36 },
];

// Corte do qui-quadrado a p < 0.001 (reprova so em 1 execucao em 1.000).
// Valores tabelados para os graus de liberdade que este produto usa.
const CORTE_0001 = { 21: 46.80, 55: 99.61, 35: 66.62 };

let passou = 0;
let falhou = 0;

function ok(nome, condicao, detalhe = '') {
  if (condicao) { passou++; console.log(`  OK    ${nome}${detalhe ? '  — ' + detalhe : ''}`); }
  else { falhou++; console.log(`  FALHA ${nome}${detalhe ? '  — ' + detalhe : ''}`); }
}

const baralhoDe = (n) => Array.from({ length: n }, (_, i) => `carta-${i}`);

// ---------------------------------------------------------------------
console.log('PROVA DE UNIFORMIDADE — funcao de producao (src/embaralhar.js)\n');
console.log('1. INVARIANTES — valem sempre, em toda execucao');

for (const { nome, n } of BARALHOS) {
  const original = baralhoDe(n);
  let perdidas = 0, duplicadas = 0, tamanhoErrado = 0, conjuntoDiferente = 0, mutouOrigem = 0;
  const referencia = original.join('|');

  for (let r = 0; r < 2_000; r++) {
    const s = embaralhar(original);
    if (s.length !== n) tamanhoErrado++;
    const set = new Set(s);
    if (set.size !== n) duplicadas++;
    for (const c of original) if (!set.has(c)) { perdidas++; break; }
    if ([...s].sort().join('|') !== [...original].sort().join('|')) conjuntoDiferente++;
    if (original.join('|') !== referencia) mutouOrigem++;
  }

  ok(`${nome}: nenhuma carta perdida`, perdidas === 0, `${perdidas} em 2.000`);
  ok(`${nome}: nenhuma carta duplicada`, duplicadas === 0, `${duplicadas} em 2.000`);
  ok(`${nome}: tamanho preservado`, tamanhoErrado === 0, `${n} cartas`);
  ok(`${nome}: mesmo conjunto`, conjuntoDiferente === 0);
  ok(`${nome}: nao altera a lista de origem`, mutouOrigem === 0);
}

// Independencia entre baralhos: embaralhar um nao mexe no outro.
{
  const a = baralhoDe(22);
  const b = baralhoDe(56);
  const bAntes = b.join('|');
  embaralhar(a);
  ok('embaralhar um baralho nao mexe no outro', b.join('|') === bAntes);
}

// Casos de borda.
{
  ok('baralho vazio devolve vazio', embaralhar([]).length === 0);
  ok('baralho de uma carta devolve a mesma', embaralhar(['unica'])[0] === 'unica');
  let falhouComoDevia = false;
  try { indiceAleatorio(0); } catch { falhouComoDevia = true; }
  ok('limite invalido falha alto, nao devolve zero calado', falhouComoDevia);
}

// A fonte e mesmo a criptografica, e nao ha volta silenciosa.
// Em Node 24 globalThis.crypto so tem getter, entao a troca e feita com
// defineProperty e desfeita no finally — o descritor original e guardado
// antes de qualquer coisa.
{
  const descritor = Object.getOwnPropertyDescriptor(globalThis, 'crypto');
  let falhouComoDevia = false;
  try {
    Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true });
    embaralhar(baralhoDe(10));
  } catch (e) {
    falhouComoDevia = String(e.message).includes('Fonte de aleatoriedade segura indisponivel');
  } finally {
    if (descritor) Object.defineProperty(globalThis, 'crypto', descritor);
  }
  ok('sem fonte segura, FALHA em vez de voltar para o algoritmo fraco', falhouComoDevia);
  // Confirma que a restauracao funcionou: o resto da prova depende disso.
  ok('a fonte segura voltou depois do teste', embaralhar(baralhoDe(5)).length === 5);
}

if (RAPIDO) {
  console.log(`\nRESULTADO (so invariantes): ${passou} passaram, ${falhou} falharam`);
  process.exit(falhou === 0 ? 0 : 1);
}

// ---------------------------------------------------------------------
console.log(`\n2. ESTATISTICA — ${RODADAS.toLocaleString('pt-BR')} rodadas por baralho`);
console.log('   corte a p < 0.001: reprova so em 1 execucao em 1.000\n');

for (const { nome, n } of BARALHOS) {
  const deck = baralhoDe(n);
  // primeira[i] = quantas vezes a carta de indice i saiu na posicao 0
  const primeira = new Array(n).fill(0);
  // posSoma[i] = soma das posicoes finais da carta i, para a media
  const posSoma = new Array(n).fill(0);
  const indiceDe = new Map(deck.map((c, i) => [c, i]));

  for (let r = 0; r < RODADAS; r++) {
    const s = embaralhar(deck);
    primeira[indiceDe.get(s[0])]++;
    for (let p = 0; p < n; p++) posSoma[indiceDe.get(s[p])] += p;
  }

  const esperado = RODADAS / n;
  const qui = primeira.reduce((acc, c) => acc + ((c - esperado) ** 2) / esperado, 0);
  const gl = n - 1;
  const corte = CORTE_0001[gl];
  const piorDesvio = Math.max(...primeira.map((c) => Math.abs(c - esperado) / esperado));
  const posIdeal = (n - 1) / 2;
  const piorPos = Math.max(...posSoma.map((s) => Math.abs(s / RODADAS - posIdeal)));

  console.log(`   ${nome} (n=${n}, gl=${gl})`);
  console.log(`     esperado por carta em 1o : ${esperado.toFixed(0)}`);
  console.log(`     observado min / max      : ${Math.min(...primeira)} / ${Math.max(...primeira)}`);
  console.log(`     pior desvio relativo     : ${(piorDesvio * 100).toFixed(2)}%`);
  console.log(`     qui-quadrado             : ${qui.toFixed(1)}   (corte ${corte})`);
  console.log(`     posicao media, pior desvio do ideal (${posIdeal.toFixed(1)}): ${piorPos.toFixed(3)}`);

  ok(`${nome}: qui-quadrado dentro do esperado`, qui < corte, `${qui.toFixed(1)} < ${corte}`);
  ok(`${nome}: nenhuma carta com desvio grosseiro`, piorDesvio < 0.10,
     `pior ${(piorDesvio * 100).toFixed(2)}%`);
  ok(`${nome}: posicao media proxima do centro`, piorPos < 0.5, `desvio ${piorPos.toFixed(3)}`);
  console.log('');
}

console.log(`${'='.repeat(58)}`);
console.log(`RESULTADO: ${passou} passaram, ${falhou} falharam`);
console.log('='.repeat(58));
process.exit(falhou === 0 ? 0 : 1);
