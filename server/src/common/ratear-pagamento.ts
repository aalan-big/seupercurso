/**
 * Divide um valor em centavos na proporcao dos pesos, com a soma sempre exata.
 * A sobra do arredondamento vai para os primeiros: quem chama precisa passar os
 * pesos sempre na mesma ordem, senao dois relatorios divergem num centavo.
 */
export function ratearValor(total: number, valores: number[]): number[] {
  // Em centavos inteiros: com decimais a conta perde 1 centavo, que vai parar na
  // parte errada.
  const pesos = valores.map((v) => Math.round(v * 100));
  if (pesos.length === 0) return [];
  const soma = pesos.reduce((a, b) => a + b, 0);
  const efetivos = soma > 0 ? pesos : pesos.map(() => 1);
  const base = soma > 0 ? soma : pesos.length;
  const centavos = Math.round(total * 100);
  const partes = efetivos.map((p) => Math.floor((centavos * p) / base));
  let sobra = centavos - partes.reduce((a, b) => a + b, 0);
  for (let i = 0; sobra > 0; i = (i + 1) % partes.length) {
    if (efetivos[i] === 0) continue;
    partes[i]++;
    sobra--;
  }
  return partes.map((p) => p / 100);
}

/** Quanto do pagamento do combo cabe a cada etapa: parte do combo + camisa. */
export function pesoDoItemDeCombo(item: {
  valor: unknown;
  inscricao: { incluiCamisa: boolean; valorCamisa: unknown };
}): number {
  return (
    Number(item.valor) +
    (item.inscricao.incluiCamisa ? Number(item.inscricao.valorCamisa ?? 0) : 0)
  );
}
