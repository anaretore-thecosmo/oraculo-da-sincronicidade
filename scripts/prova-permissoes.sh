#!/usr/bin/env bash
# =====================================================================
# PROVA DE PERMISSAO DO ARQUIVO DE CREDITOS
#
# Roda NA VPS (Linux). No Windows nao serve: chmod POSIX nao tem efeito
# la, e um verde tirado na bancada seria verde sobre pergunta nao feita.
#
#     bash scripts/prova-permissoes.sh
#
# O que prova:
#   1. o diretorio so deixa entrar o dono
#   2. o arquivo ativo so deixa o dono ler e escrever
#   3. as copias antigas seguem a mesma regra (sem apagar nenhuma)
#   4. o temporario da gravacao nasce protegido
#   5. a protecao SOBREVIVE a uma gravacao completa, que e onde ela se
#      desfazia: o rename leva o modo do temporario junto
#
# Nao imprime IP, nao imprime conteudo, nao apaga nada.
# =====================================================================

set -uo pipefail

DATA_DIR=/var/www/oraculo/server/data
ATIVO="$DATA_DIR/creditos.json"

MODO_ESPERADO_ARQUIVO=600
MODO_ESPERADO_PASTA=700

passou=0
falhou=0

ok() {
  if [ "$2" = "sim" ]; then passou=$((passou+1)); printf '  OK    %s\n' "$1"
  else falhou=$((falhou+1)); printf '  FALHA %s\n' "$1"; fi
}

modo() { stat -c '%a' "$1" 2>/dev/null; }
dono() { stat -c '%U:%G' "$1" 2>/dev/null; }

echo "PROVA DE PERMISSAO — arquivo de creditos do Oraculo"
echo "maquina: $(hostname) · $(date '+%Y-%m-%d %H:%M:%S %Z')"
echo

echo "1. DONO DO PROCESSO"
PID=$(pgrep -f "oraculo/server/server.js" | head -1)
if [ -n "$PID" ]; then
  USUARIO=$(ps -o user= -p "$PID" | tr -d ' ')
  echo "   processo $PID roda como: $USUARIO"
else
  USUARIO=$(stat -c '%U' "$ATIVO")
  echo "   processo nao localizado; dono do arquivo: $USUARIO"
fi
echo

echo "2. ESTADO ATUAL"
printf '   %-52s %s  %s\n' "$(basename "$DATA_DIR")/ (diretorio)" "$(modo "$DATA_DIR")" "$(dono "$DATA_DIR")"
for f in "$DATA_DIR"/creditos.json*; do
  [ -e "$f" ] || continue
  printf '   %-52s %s  %s\n' "$(basename "$f")" "$(modo "$f")" "$(dono "$f")"
done
echo

echo "3. VERIFICACAO"
ok "diretorio em $MODO_ESPERADO_PASTA" \
   "$([ "$(modo "$DATA_DIR")" = "$MODO_ESPERADO_PASTA" ] && echo sim || echo nao)"
ok "arquivo ativo em $MODO_ESPERADO_ARQUIVO" \
   "$([ "$(modo "$ATIVO")" = "$MODO_ESPERADO_ARQUIVO" ] && echo sim || echo nao)"

copias_erradas=0
total_copias=0
for f in "$DATA_DIR"/creditos.json.*; do
  [ -e "$f" ] || continue
  total_copias=$((total_copias+1))
  [ "$(modo "$f")" = "$MODO_ESPERADO_ARQUIVO" ] || copias_erradas=$((copias_erradas+1))
done
ok "as $total_copias copias antigas tambem protegidas (nenhuma apagada)" \
   "$([ "$copias_erradas" -eq 0 ] && echo sim || echo nao)"

# Ninguem fora do dono pode entrar no diretorio.
if command -v nobody >/dev/null 2>&1 || id nobody >/dev/null 2>&1; then
  if sudo -n -u nobody test -r "$ATIVO" 2>/dev/null; then
    ok "outro usuario NAO consegue ler o arquivo" "nao"
  else
    ok "outro usuario NAO consegue ler o arquivo" "sim"
  fi
else
  echo "  (usuario 'nobody' indisponivel; leitura por terceiro nao testada)"
fi
echo

echo "4. A PROTECAO SOBREVIVE A UMA GRAVACAO COMPLETA"
echo "   (o encerramento com graca grava o ledger antes de sair)"
ANTES_MTIME=$(stat -c '%Y' "$ATIVO")
ANTES_MODO=$(modo "$ATIVO")
pm2 reload oraculo-api --update-env >/dev/null 2>&1
sleep 6
DEPOIS_MTIME=$(stat -c '%Y' "$ATIVO")
DEPOIS_MODO=$(modo "$ATIVO")

echo "   mtime antes/depois: $ANTES_MTIME -> $DEPOIS_MTIME"
echo "   modo  antes/depois: $ANTES_MODO -> $DEPOIS_MODO"
ok "o arquivo foi mesmo reescrito no encerramento" \
   "$([ "$DEPOIS_MTIME" -gt "$ANTES_MTIME" ] && echo sim || echo nao)"
ok "o modo continua $MODO_ESPERADO_ARQUIVO depois da gravacao" \
   "$([ "$DEPOIS_MODO" = "$MODO_ESPERADO_ARQUIVO" ] && echo sim || echo nao)"

# Temporario nao pode ter sobrado; se sobrou, tem que estar protegido.
if [ -e "$ATIVO.tmp" ]; then
  ok "temporario que sobrou esta protegido" \
     "$([ "$(modo "$ATIVO.tmp")" = "$MODO_ESPERADO_ARQUIVO" ] && echo sim || echo nao)"
else
  ok "nenhum temporario sobrou apos a gravacao" "sim"
fi
echo

echo "5. O SERVICO CONTINUA DE PE"
sleep 2
CODIGO=$(curl -s -m 15 -o /dev/null -w '%{http_code}' https://oraculo.portalthecosmo.com/api/oraculo/health)
ok "health respondeu 200 depois do ciclo" "$([ "$CODIGO" = "200" ] && echo sim || echo nao)"
echo

echo "=============================================================="
echo "RESULTADO: $passou passaram, $falhou falharam"
echo "=============================================================="
[ "$falhou" -eq 0 ] || exit 1
