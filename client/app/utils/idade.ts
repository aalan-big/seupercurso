/** Idade na data da prova, as duas lidas em UTC, como o banco grava. */
export function calcularIdade(nascimentoIso: string, referenciaIso: string) {
  if (!nascimentoIso || !referenciaIso) return 0
  const nascimento = new Date(nascimentoIso)
  const referencia = new Date(referenciaIso)
  let idade = referencia.getUTCFullYear() - nascimento.getUTCFullYear()
  const aniversarioEsteAno = Date.UTC(referencia.getUTCFullYear(), nascimento.getUTCMonth(), nascimento.getUTCDate())
  if (referencia.getTime() < aniversarioEsteAno) idade -= 1
  return idade
}
