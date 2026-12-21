type Decimalish = number | string | { toString(): string } | null | undefined;

/** Sem organizador (linha antiga ou incompleta): os 10% de sempre. */
export const COMISSAO_PADRAO_PERCENTUAL = 10;

/**
 * Comissao da plataforma de um evento, em %. O admin pode baixar (ou subir) a
 * de um evento so; vazio vale a do organizador, que vale para todos os eventos
 * dele. Toda conta de cobranca le daqui, para a tela e o pagamento baterem.
 */
export function percentualComissaoDoEvento(evento: {
  comissaoPercentual?: Decimalish;
  organizador?: { comissaoPercentual?: Decimalish } | null;
}): number {
  const doEvento = numero(evento.comissaoPercentual);
  if (doEvento !== null) return doEvento;
  return numero(evento.organizador?.comissaoPercentual) ?? COMISSAO_PADRAO_PERCENTUAL;
}

function numero(v: Decimalish): number | null {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v.toString());
  return Number.isFinite(n) ? n : null;
}
