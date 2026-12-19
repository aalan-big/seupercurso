import type { Prisma } from '../generated/prisma/client';

type Decimalish = number | string | { toString(): string } | null | undefined;

export interface ValoresPagamento {
  valor: Decimalish;
  valorLiquido?: Decimalish;
  taxaGateway?: Decimalish;
  comissaoPlataforma?: Decimalish;
  gateway?: string | null;
}

function numero(v: Decimalish): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * Tarifa do gateway nesta cobranca, sem a nossa comissao.
 *
 * No Mercado Pago o liquido do organizador ja vem sem a tarifa E sem a
 * application_fee, e a coluna taxaGateway gravava `valor - liquido`: comissao
 * mais tarifa. O painel do organizador descontava a comissao de novo (repasse
 * menor que o real) e o do admin nao descontava a tarifa (repasse maior).
 * Linha sem liquido nem tarifa gravados (cartao antigo) devolve 0.
 */
export function tarifaGatewayDoPagamento(p: ValoresPagamento): number {
  const valor = numero(p.valor) ?? 0;
  const liquido = numero(p.valorLiquido);
  const comissao = numero(p.comissaoPlataforma);

  if (p.gateway === 'mercadopago' && liquido !== null && comissao !== null) {
    return Math.max(0, Number((valor - liquido - comissao).toFixed(2)));
  }

  return numero(p.taxaGateway) ?? 0;
}

/**
 * Valor, tarifa do gateway, comissao e liquido de um pagamento aprovado. A
 * tabela do financeiro, o relatorio impresso e o painel de combos usam a mesma
 * conta, para baterem.
 */
export function valoresDoPagamento(
  pagamento: {
    valor: Prisma.Decimal | number;
    valorLiquido: Prisma.Decimal | null;
    taxaGateway: Prisma.Decimal | null;
    comissaoPlataforma: Prisma.Decimal | null;
    gateway: string | null;
  },
  percentual: number,
) {
  const valor = Number(pagamento.valor);
  // A tarifa do gateway ja esta embutida no valor pago pelo atleta. Sem a
  // comissao: no Mercado Pago a taxaGateway gravada a incluia, e o repasse
  // descontava a comissao duas vezes.
  const taxa = tarifaGatewayDoPagamento(pagamento);
  // Comissao retida de verdade, gravada na cobranca. O calculo so cobre
  // linha antiga sem o dado: quando o atleta paga a comissao, o liquido ja
  // a contem, e aplicar o percentual sobre ele cobrava percentual sobre
  // percentual (R$ 2,20 onde o extrato dizia R$ 2,00).
  const comissao =
    pagamento.comissaoPlataforma !== null &&
    pagamento.comissaoPlataforma !== undefined
      ? Number(pagamento.comissaoPlataforma)
      : Math.max(0, valor - taxa) * (percentual / 100);
  return { valor, taxa, comissao, liquido: valor - taxa - comissao };
}
