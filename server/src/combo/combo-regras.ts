import type { Prisma } from '../generated/prisma/client';
import { StatusEvento, StatusOrganizador } from '../generated/prisma/enums';
import { resolverDescontoPerfil } from '../common/desconto-perfil';
import {
  valorEhCobravel,
  VALOR_MINIMO_COBRANCA,
} from '../common/validators/is-valor-cobravel.validator';
import { ratearValor } from '../common/ratear-pagamento';
import { provaJaPassou } from '../common/dia-da-prova';
import { percentualComissaoDoEvento } from '../common/comissao-do-evento';

export const COMBO_INCLUDE = {
  // So o necessario: o organizador guarda as credenciais do Mercado Pago.
  organizador: {
    select: {
      id: true,
      status: true,
      combosLiberados: true,
      comissaoPercentual: true,
    },
  },
  etapas: { include: { evento: true }, orderBy: { ordem: 'asc' } },
  opcoes: {
    include: { etapas: { include: { modalidade: true } } },
    orderBy: { ordem: 'asc' },
  },
  lotes: { include: { precos: true }, orderBy: { inicioVenda: 'asc' } },
} as const satisfies Prisma.ComboInclude;

export type ComboCompleto = Prisma.ComboGetPayload<{
  include: typeof COMBO_INCLUDE;
}>;

/**
 * Por que este combo nao pode vender agora; lista vazia = pode. Vale ao ativar
 * e de novo em cada compra: o organizador pode mudar um dos eventos depois.
 */
export function problemasDoCombo(
  combo: ComboCompleto,
  agora: Date = new Date(),
): string[] {
  const problemas: string[] = [];
  const eventos = combo.etapas.map((e) => e.evento);

  if (!combo.organizador.combosLiberados) {
    problemas.push('Os combos não estão liberados para este organizador.');
  }
  if (combo.organizador.status !== StatusOrganizador.APROVADO) {
    problemas.push('O cadastro do organizador não está aprovado.');
  }
  if (eventos.length < 2) {
    problemas.push('O combo precisa de pelo menos duas provas.');
  }

  for (const evento of eventos) {
    // O pagamento cai numa conta so do Mercado Pago.
    if (evento.organizadorId !== combo.organizadorId) {
      problemas.push(`"${evento.nome}" é de outro organizador.`);
    }
    if (evento.status !== StatusEvento.PUBLICADO) {
      problemas.push(`"${evento.nome}" não está com inscrições abertas.`);
    } else if (provaJaPassou(evento.dataInicio, agora)) {
      problemas.push(`"${evento.nome}" já aconteceu.`);
    }
    if (evento.eventoGratuito) {
      problemas.push(`"${evento.nome}" é gratuito e não entra em combo.`);
    }
  }

  // A cobranca do combo usa a comissao da primeira prova.
  if (
    new Set(
      eventos.map((e) =>
        percentualComissaoDoEvento({ ...e, organizador: combo.organizador }),
      ),
    ).size > 1
  ) {
    problemas.push(
      'As provas do combo precisam ter a mesma comissão do site. Fale com o suporte.',
    );
  }
  if (new Set(eventos.map((e) => e.comissaoPagaPeloAtleta)).size > 1) {
    problemas.push(
      'As provas do combo precisam ter a mesma escolha de quem paga a taxa do site.',
    );
  }
  if (
    !eventos.every((e) => e.aceitaPix) &&
    !eventos.every((e) => e.aceitaCartao)
  ) {
    problemas.push(
      'As provas do combo precisam aceitar uma forma de pagamento em comum.',
    );
  }

  const descontos = [
    [combo.aplicaDescontoIdoso, combo.percentualDescontoIdoso, 'do idoso'],
    [combo.aplicaDescontoPcd, combo.percentualDescontoPcd, 'PCD'],
  ] as const;
  for (const [aplica, percentual, nome] of descontos) {
    const p = Number(percentual ?? 0);
    if (aplica && !(p > 0 && p < 100)) {
      problemas.push(`O desconto ${nome} precisa ficar entre 0% e 100%.`);
    }
  }

  return problemas;
}

/** Modalidade de cada etapa na opcao, na ordem das etapas; null se incompleta. */
export function modalidadesDaOpcao(combo: ComboCompleto, opcaoId: string) {
  const opcao = combo.opcoes.find((o) => o.id === opcaoId);
  if (!opcao?.ativo) return null;

  const escolhidas = combo.etapas.map((etapa) => {
    const modalidade = opcao.etapas.find(
      (e) => e.etapaId === etapa.id,
    )?.modalidade;
    return modalidade?.ativo && modalidade.eventoId === etapa.eventoId
      ? { evento: etapa.evento, modalidade }
      : null;
  });
  const completas = escolhidas.filter((e) => e !== null);
  return completas.length === combo.etapas.length
    ? { opcao, etapas: completas }
    : null;
}

/**
 * Lote do combo a venda agora para a opcao: o mais antigo aberto que ainda tem
 * saldo, como nos lotes dos eventos.
 */
export function loteVigente(
  combo: ComboCompleto,
  opcaoId: string,
  vendidosPorLote: Map<string, number>,
  agora: Date = new Date(),
) {
  const abertos = combo.lotes
    .filter((l) => l.inicioVenda <= agora && l.fimVenda >= agora)
    .sort((a, b) => a.inicioVenda.getTime() - b.inicioVenda.getTime());
  for (const lote of abertos) {
    const precos = precosDaOpcao(combo, lote, opcaoId);
    const temSaldo =
      lote.quantidade === null ||
      (vendidosPorLote.get(lote.id) ?? 0) < lote.quantidade;
    if (precos && temSaldo) return { lote, precos };
  }
  return null;
}

/** Preco de cada prova no lote, na ordem das etapas; null se faltar algum. */
export function precosDaOpcao(
  combo: Pick<ComboCompleto, 'etapas'>,
  lote: Pick<ComboCompleto['lotes'][number], 'precos'>,
  opcaoId: string,
): number[] | null {
  const precos = combo.etapas.flatMap((etapa) => {
    const preco = lote.precos.find(
      (p) => p.opcaoId === opcaoId && p.etapaId === etapa.id,
    );
    return preco ? [Number(preco.valor)] : [];
  });
  return precos.length === combo.etapas.length ? precos : null;
}

/**
 * O que impede o organizador de por o combo a venda. Alem do que vale em cada
 * compra, confere as distancias e os precos de todas as opcoes ligadas.
 */
export function problemasParaAtivar(
  combo: ComboCompleto,
  agora: Date = new Date(),
): string[] {
  const problemas = problemasDoCombo(combo, agora);
  const opcoes = combo.opcoes.filter((o) => o.ativo);
  if (opcoes.length === 0) {
    problemas.push('O combo precisa de pelo menos uma distância ligada.');
  }
  const lotes = combo.lotes.filter((l) => l.fimVenda >= agora);
  if (lotes.length === 0) {
    problemas.push('Todos os lotes do combo já encerraram a venda.');
  }

  const desconto = Math.max(
    combo.aplicaDescontoIdoso ? Number(combo.percentualDescontoIdoso ?? 0) : 0,
    combo.aplicaDescontoPcd ? Number(combo.percentualDescontoPcd ?? 0) : 0,
  );
  for (const opcao of opcoes) {
    if (!modalidadesDaOpcao(combo, opcao.id)) {
      problemas.push(
        `Em "${opcao.nome}", falta uma distância ativa em todas as provas.`,
      );
    }
    for (const lote of lotes) {
      const precos = precosDaOpcao(combo, lote, opcao.id);
      if (!precos) {
        problemas.push(
          `Falta preço de "${opcao.nome}" no lote "${lote.nome}".`,
        );
      } else if (totalComDesconto(precos, desconto) < VALOR_MINIMO_COBRANCA) {
        problemas.push(
          `"${opcao.nome}" no lote "${lote.nome}" fica abaixo de R$ ${VALOR_MINIMO_COBRANCA.toFixed(2).replace('.', ',')}${desconto > 0 ? ' com o desconto' : ''}, o mínimo do pagamento.`,
        );
      }
    }
  }
  return problemas;
}

function totalComDesconto(precos: number[], percentual: number): number {
  const total = precos.reduce((a, b) => a + Math.round(b * 100), 0) / 100;
  return Number((total * (1 - percentual / 100)).toFixed(2));
}

/**
 * Regra de desconto no formato de um evento, para usar a mesma conta e o mesmo
 * documento das inscricoes avulsas. A data e a da ultima prova: quem faz 60
 * anos entre uma etapa e outra leva o desconto no combo inteiro.
 */
export function descontoDoCombo(combo: ComboCompleto) {
  return {
    aplicaDescontoIdoso: combo.aplicaDescontoIdoso,
    percentualDescontoIdoso: combo.percentualDescontoIdoso,
    aplicaDescontoPcd: combo.aplicaDescontoPcd,
    percentualDescontoPcd: combo.percentualDescontoPcd,
    dataInicio: new Date(
      Math.max(...combo.etapas.map((e) => e.evento.dataInicio.getTime())),
    ),
  };
}

/**
 * Preco do combo: a soma das provas, com o desconto por cima do total. Cada
 * prova fica com a parte proporcional ao preco dela.
 */
export function calcularValorCombo(
  combo: ComboCompleto,
  precos: number[],
  atleta: { dataNascimento: Date; pcd: boolean },
) {
  const percentual =
    resolverDescontoPerfil(descontoDoCombo(combo), atleta)?.percentual ?? 0;
  const valor = totalComDesconto(precos, percentual);
  return {
    percentual,
    valorTabela: totalComDesconto(precos, 0),
    valor,
    cobravel: valor > 0 && valorEhCobravel(valor),
    partes: ratearValor(valor, precos),
  };
}
