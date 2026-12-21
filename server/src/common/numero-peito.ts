/**
 * Numeros de peito para quem ainda nao tem. Antes a conta era "maior numero do
 * evento + 1", contando o de quem cancelou: com 250 vagas, 10 desistencias e 10
 * novas inscricoes, a numeracao ia ate 260. Agora o numero de quem cancelou ou
 * expirou volta para o proximo inscrito; acabados esses, segue do maior.
 *
 * So reaproveita numero que foi de uma inscricao cancelada. Buraco que ninguem
 * usou fica como esta: pode ser uma faixa reservada pelo organizador (elite,
 * numeros de outro site).
 *
 * - `ativa`: a inscricao segura o numero. Quem chama decide: cancelada que ja
 *   retirou o kit continua com o peito fisico, entao conta como ativa.
 */
export function proximosNumerosPeito(
  existentes: Array<{ numeroPeito: string | null; ativa: boolean }>,
  quantidade: number,
): number[] {
  const ocupados = new Set<number>();
  const liberados = new Set<number>();
  for (const e of existentes) {
    const n = numeroDoPeito(e.numeroPeito);
    if (n === null) continue;
    (e.ativa ? ocupados : liberados).add(n);
  }

  const novos: number[] = [];
  const usados = new Set<number>();
  // Primeiro os numeros de quem cancelou, do menor para o maior.
  for (const n of [...liberados].sort((a, b) => a - b)) {
    if (novos.length >= quantidade) break;
    if (ocupados.has(n)) continue;
    novos.push(n);
    usados.add(n);
  }
  // Depois, do maior numero do evento em diante, como sempre foi. Aqui todos
  // os liberados ja foram usados, entao nenhum fica para tras.
  const todos = [...ocupados, ...liberados];
  let n = todos.length > 0 ? Math.max(...todos) + 1 : 1;
  while (novos.length < quantidade) {
    if (!ocupados.has(n) && !usados.has(n)) novos.push(n);
    n++;
  }
  return novos;
}

/** "0123", "A123" e "123" valem 123, como sempre foi lido. */
export function numeroDoPeito(numeroPeito: string | null): number | null {
  if (!numeroPeito) return null;
  const n = parseInt(numeroPeito.replace(/\D/g, ''), 10);
  return isNaN(n) || n <= 0 ? null : n;
}
