// =====================================================================
// EMBARALHAMENTO — Fisher-Yates com fonte criptografica
//
// Este arquivo existe separado por um motivo de prova, nao de estilo:
// e a MESMA funcao que roda em producao e que o script de prova mede.
// Uma copia "bonita" dentro do teste provaria a copia, nao o produto.
//
// -----------------------------------------------------------------
// O QUE HAVIA ANTES, e por que foi trocado
//
//     const shuffled = [...deck].sort(() => 0.5 - Math.random());
//
// Comparador aleatorio dentro do sort nao produz permutacao uniforme: o
// resultado depende do algoritmo de ordenacao do motor. Medido em
// 05/09/2026, 200.000 rodadas por baralho:
//
//   Arcanos Menores  a 1a carta saia em 1o lugar 10.803 vezes contra
//                    3.571 esperadas — 202,5% acima
//   qui-quadrado     32.841 com 55 graus de liberdade, onde um sorteio
//                    honesto fica perto de 55
//
// Nenhuma carta se perdia nem duplicava: era problema de JUSTICA do
// sorteio, nao de identidade da carta. Num oraculo, a carta que sai e o
// produto — entao justica do sorteio nao e detalhe.
//
// -----------------------------------------------------------------
// POR QUE crypto E NAO Math.random
//
// Math.random com Fisher-Yates ja resolveria o vies medido. A fonte
// criptografica acrescenta outra coisa: o sorteio deixa de ser previsivel
// mesmo para quem conhece o codigo. Num produto que vende justamente a
// carta que saiu, isso deixa de ser detalhe tecnico e vira o que se pode
// afirmar para quem paga.
//
// -----------------------------------------------------------------
// POR QUE A REJEICAO, e nao um resto simples
//
// `valor % limite` parece inofensivo e nao e: se o intervalo do gerador
// nao for multiplo exato do limite, os primeiros indices ficam mais
// provaveis que os ultimos. E o vies de modulo — menor que o do sort,
// mas da mesma familia, e trocar um vies por outro menor nao e corrigir.
//
// Aqui o intervalo e cortado no maior multiplo do limite e os valores
// acima disso sao DESCARTADOS. O laco repete ate cair na faixa limpa.
// Termina rapido: a chance de descarte e sempre menor que 1 em 2.
// =====================================================================

/**
 * Devolve a fonte de aleatoriedade, ou falha alto.
 *
 * Nao ha volta silenciosa para Math.random: um oraculo que sorteia com
 * fonte pior sem avisar e exatamente o defeito que esta correcao veio
 * consertar. Se nao da para sortear direito, nao se sorteia.
 */
function fonteSegura() {
  const c = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (!c || typeof c.getRandomValues !== 'function') {
    throw new Error(
      'Fonte de aleatoriedade segura indisponivel (crypto.getRandomValues). ' +
      'O embaralhamento NAO foi feito: melhor falhar do que sortear pior sem avisar.'
    );
  }
  return c;
}

/**
 * Inteiro uniforme em [0, limite), sem vies de modulo.
 * @param {number} limite  quantidade de valores possiveis, maior que zero
 * @returns {number}
 */
export function indiceAleatorio(limite) {
  if (!Number.isInteger(limite) || limite <= 0) {
    throw new Error(`limite invalido para sorteio: ${limite}`);
  }
  if (limite === 1) return 0;

  const c = fonteSegura();
  const buf = new Uint32Array(1);

  // Maior multiplo de `limite` que cabe no intervalo do gerador.
  // Tudo acima disso e descartado, e e isso que remove o vies.
  const teto = Math.floor(0x1_0000_0000 / limite) * limite;

  let v;
  do {
    c.getRandomValues(buf);
    v = buf[0];
  } while (v >= teto);

  return v % limite;
}

/**
 * Fisher-Yates. Devolve um baralho novo; nao altera o que recebeu.
 *
 * Percorre de tras para frente trocando cada posicao por uma sorteada
 * entre as que ainda nao foram fixadas. Cada permutacao tem exatamente a
 * mesma probabilidade — que e o que o sort nunca deu.
 *
 * @template T
 * @param {readonly T[]} baralho
 * @returns {T[]}
 */
export function embaralhar(baralho) {
  if (!Array.isArray(baralho)) {
    throw new Error('embaralhar espera uma lista');
  }
  const a = [...baralho];
  for (let i = a.length - 1; i > 0; i--) {
    const j = indiceAleatorio(i + 1);
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a;
}
