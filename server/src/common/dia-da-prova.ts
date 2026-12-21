/**
 * O dia da prova e gravado so como data ("2027-03-14"), que vira meia-noite
 * UTC = 21h do dia anterior em Brasilia. Comparar direto com "agora" dava a
 * prova como passada na vespera, as 21h. Ela so passa quando o dia termina em
 * Brasilia (sem horario de verao desde 2019: -03:00 fixo).
 */
const FIM_DO_DIA_EM_BRASILIA_MS = (24 + 3) * 60 * 60 * 1000;

/** Momento em que o dia gravado termina em Brasilia (00:00 do dia seguinte). */
export function fimDoDiaDaProva(dia: Date): Date {
  return new Date(dia.getTime() + FIM_DO_DIA_EM_BRASILIA_MS);
}

/** O dia da prova ja terminou em Brasilia. */
export function provaJaPassou(dia: Date, agora: Date = new Date()): boolean {
  return agora >= fimDoDiaDaProva(dia);
}

/** Filtro do Prisma: provas cujo dia ainda nao terminou em Brasilia. */
export function diaDaProvaAindaNaoPassou(agora: Date = new Date()) {
  return { gt: new Date(agora.getTime() - FIM_DO_DIA_EM_BRASILIA_MS) };
}
