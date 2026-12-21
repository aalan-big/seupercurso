/**
 * Numeros de peito para quem ainda nao tem. Antes a conta era "maior numero do
 * evento + 1", contando o de quem cancelou: com 250 vagas, 10 desistencias e 10
 * novas inscricoes, a numeracao ia ate 260. Agora o numero de quem cancelou ou
 * expirou volta a ficar livre, e os buracos sao preenchidos primeiro.
 *
 * - `ativa`: a inscricao segura o numero (nao esta cancelada nem expirada).
 * - A numeracao comeca onde o organizador comecou (ex.: 101): nunca desce para
 *   numeros que ninguem usou.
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

  let inicio: number;
  if (ocupados.size > 0) {
    inicio = Math.min(...ocupados);
    // O primeiro numero da sequencia tambem pode ter sido liberado.
    while (inicio > 1 && liberados.has(inicio - 1)) inicio--;
  } else if (liberados.size > 0) {
    inicio = Math.min(...liberados);
  } else {
    inicio = 1;
  }

  const novos: number[] = [];
  for (let n = inicio; novos.length < quantidade; n++) {
    if (!ocupados.has(n)) novos.push(n);
  }
  return novos;
}

/** "0123", "A123" e "123" valem 123, como sempre foi lido. */
export function numeroDoPeito(numeroPeito: string | null): number | null {
  if (!numeroPeito) return null;
  const n = parseInt(numeroPeito.replace(/\D/g, ''), 10);
  return isNaN(n) || n <= 0 ? null : n;
}
