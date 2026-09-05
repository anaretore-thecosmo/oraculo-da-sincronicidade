// =====================================================================
// CAPACIDADES — autorizacao para os recursos derivados de uma leitura
//
// O problema que isto resolve, medido na auditoria de 05/09/2026:
//   /narracao, /imagem e /conselho chamavam o Gemini sem exigir nada
//   alem do limite por minuto. Qualquer pessoa, sem credito nenhum,
//   consumia a cota paga da casa — e /imagem e a chamada mais cara do
//   sistema. O produto era, na pratica, um proxy de IA gratuito.
//
// O que uma capacidade E:
//   um segredo opaco, gerado AQUI com crypto, que prova uma coisa so:
//   "esta leitura foi realmente entregue por este servidor".
//
// O que ela NAO e:
//   - nao e identidade de pessoa (o Oraculo nao tem conta)
//   - nao e credito, nao cobra nada, nao altera consumo
//   - nao e o tentativaId: aquele vem do navegador e nao prova nada.
//     Um identificador que o cliente escolhe nao autoriza o cliente.
//
// Por que o texto da leitura fica AQUI e nao viaja de volta:
//   antes, o navegador mandava ate 20.000 caracteres para o servidor
//   reenviar ao provedor. Isso e um proxy de texto livre com outro nome.
//   Agora o navegador manda a capacidade, e o servidor usa o texto que
//   ELE proprio produziu e guardou.
//
// Memoria, nao disco, de proposito: isto protege minutos, nao dias.
// Reinicio esvazia — e o pior caso de um reinicio e a pessoa precisar
// pedir a narracao de novo, nunca uma cobranca indevida.
// =====================================================================

'use strict';

const crypto = require('crypto');

// Quanto tempo a capacidade vale. Uma hora cobre com folga o caminho
// real: a pessoa le a leitura, pensa, e depois pede a narracao.
const TTL_MS = 60 * 60 * 1000;

// Teto de capacidades vivas. Cada uma guarda o texto de uma leitura;
// 200 delas sao alguns megabytes, bem abaixo do teto de 300M do processo.
const MAX_CAPACIDADES = 200;

// Quantas vezes cada recurso pode ser usado com a MESMA capacidade.
// Narracao repete porque ouvir de novo e legitimo. Imagem repete pouco
// porque o resultado e guardado e devolvido sem novo custo (ver abaixo).
const USOS_POR_ESCOPO = { narracao: 5, imagem: 2 };

const ESCOPOS = Object.keys(USOS_POR_ESCOPO);

const capacidades = new Map();

function agora() { return Date.now(); }

function expirada(reg) {
  return agora() - reg.criada > TTL_MS;
}

// Limpeza preguicosa: roda nas operacoes, sem temporizador proprio.
function limpar() {
  for (const [chave, reg] of capacidades) {
    if (expirada(reg)) capacidades.delete(chave);
  }
  while (capacidades.size > MAX_CAPACIDADES) {
    capacidades.delete(capacidades.keys().next().value);
  }
}

/**
 * Emite uma capacidade para uma leitura recem-entregue.
 * O valor devolvido e o unico lugar onde o segredo existe em claro:
 * daqui ele vai para a resposta HTTP e para a memoria do navegador.
 * NUNCA para log.
 */
function emitir(textoDaLeitura) {
  if (typeof textoDaLeitura !== 'string' || textoDaLeitura.length === 0) {
    return null;
  }
  limpar();

  // 32 bytes de crypto: 256 bits de entropia. Nao e adivinhavel, nao e
  // sequencial e nao carrega informacao nenhuma sobre a leitura.
  const capacidade = crypto.randomBytes(32).toString('base64url');

  capacidades.set(capacidade, {
    texto: textoDaLeitura,
    criada: agora(),
    usos: { ...USOS_POR_ESCOPO },
    // Resultado ja produzido, por escopo. E o que impede a retentativa
    // de virar chamada nova ao provedor sem ninguem perceber.
    pronto: {},
  });

  return capacidade;
}

/**
 * Valida uma capacidade para um escopo. NAO consome uso — quem consome
 * e o chamador, depois de a operacao dar certo.
 *
 * Devolve { ok: false, motivo } ou { ok: true, texto, jaPronto }.
 * O motivo e vocabulario interno, nunca vai para a pessoa nem para log
 * junto da capacidade.
 */
function validar(capacidade, escopo) {
  if (!ESCOPOS.includes(escopo)) {
    return { ok: false, motivo: 'escopo_desconhecido' };
  }
  if (typeof capacidade !== 'string' || capacidade.length < 32) {
    return { ok: false, motivo: 'ausente_ou_malformada' };
  }

  limpar();

  const reg = capacidades.get(capacidade);
  if (!reg) return { ok: false, motivo: 'desconhecida' };
  if (expirada(reg)) {
    capacidades.delete(capacidade);
    return { ok: false, motivo: 'expirada' };
  }
  if (reg.usos[escopo] <= 0) {
    return { ok: false, motivo: 'usos_esgotados' };
  }

  return {
    ok: true,
    texto: reg.texto,
    // Se ja existe resultado para este escopo, o chamador devolve isso
    // e nao toca no provedor: retentativa nao vira chamada nova.
    jaPronto: reg.pronto[escopo] ?? null,
  };
}

/** Consome um uso. So depois de a operacao ter dado certo. */
function consumir(capacidade, escopo) {
  const reg = capacidades.get(capacidade);
  if (!reg) return;
  if (reg.usos[escopo] > 0) reg.usos[escopo] -= 1;
}

/** Guarda o resultado para que a retentativa nao chame o provedor. */
function guardarResultado(capacidade, escopo, resultado) {
  const reg = capacidades.get(capacidade);
  if (!reg) return;
  reg.pronto[escopo] = resultado;
}

/**
 * Lê a capacidade do cabecalho. Cabecalho e nao corpo de proposito:
 * mantem o segredo fora do corpo que outras camadas costumam registrar.
 */
function doPedido(req) {
  return req.get('x-oraculo-capacidade') || '';
}

/** Numeros para diagnostico. NUNCA devolve capacidade nem texto. */
function estado() {
  limpar();
  return { vivas: capacidades.size, ttl_min: TTL_MS / 60000, escopos: ESCOPOS };
}

/** Só para teste: esvazia. Não é usado pelo servidor. */
function _limparTudo() {
  capacidades.clear();
}

module.exports = {
  emitir,
  validar,
  consumir,
  guardarResultado,
  doPedido,
  estado,
  _limparTudo,
  TTL_MS,
  USOS_POR_ESCOPO,
  ESCOPOS,
};
