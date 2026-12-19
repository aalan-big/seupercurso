import { Injectable, NotFoundException } from '@nestjs/common';
import ExcelJS from 'exceljs';
import { StatusInscricao, StatusPagamento } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { valoresDoPagamento } from '../common/tarifa-pagamento';

export const GRUPOS_DE_VENDA = [
  'vendidos',
  'aguardando',
  'encerrados',
] as const;
export type GrupoDeVenda = (typeof GRUPOS_DE_VENDA)[number];

export type SituacaoPagamento =
  | 'PAGO'
  | 'ESTORNADO'
  | 'AGUARDANDO'
  /** Confirmado pelo organizador, sem dinheiro pelo site. */
  | 'SEM_PAGAMENTO'
  | 'NAO_PAGO';

const ROTULO_PAGAMENTO: Record<SituacaoPagamento, string> = {
  PAGO: 'Pago',
  ESTORNADO: 'Estornado',
  AGUARDANDO: 'Aguardando pagamento',
  SEM_PAGAMENTO: 'Confirmado sem pagamento',
  NAO_PAGO: 'Não pago',
};
const ROTULO_INSCRICAO: Record<StatusInscricao, string> = {
  PENDENTE_PAGAMENTO: 'Pagamento pendente',
  CONFIRMADA: 'Confirmada',
  CANCELADA: 'Cancelada',
  EXPIRADA: 'Expirada',
};
const ROTULO_METODO: Record<string, string> = {
  PIX: 'PIX',
  CARTAO_CREDITO: 'Cartão de crédito',
  CARTAO_DEBITO: 'Cartão de débito',
  BOLETO: 'Boleto',
};

/** Painel do organizador: quem comprou o combo, quanto entrou e os peitos. */
@Injectable()
export class ComboVendasService {
  constructor(private readonly prisma: PrismaService) {}

  async painel(usuarioId: string, comboId: string) {
    const combo = await this.prisma.combo.findFirst({
      where: { id: comboId, organizador: { cliente: { usuarioId } } },
      include: {
        organizador: { select: { comissaoPercentual: true } },
        etapas: {
          orderBy: { ordem: 'asc' },
          select: {
            evento: { select: { id: true, nome: true, dataInicio: true } },
          },
        },
        opcoes: {
          orderBy: { ordem: 'asc' },
          select: { id: true, nome: true, quantidade: true },
        },
        compras: {
          orderBy: { createdAt: 'desc' },
          include: {
            pedido: { select: { pagamentos: true } },
            itens: {
              select: {
                inscricao: {
                  select: {
                    id: true,
                    status: true,
                    numeroPeito: true,
                    tamanhoCamisa: true,
                    incluiCamisa: true,
                    equipe: true,
                    atletaNome: true,
                    atletaCpf: true,
                    dependente: { select: { nomeCompleto: true, cpf: true } },
                    cliente: {
                      select: {
                        pf: {
                          select: {
                            nomeCompleto: true,
                            cpf: true,
                            celular: true,
                          },
                        },
                        usuario: { select: { email: true } },
                      },
                    },
                    categoria: {
                      select: {
                        nome: true,
                        modalidade: { select: { nome: true, eventoId: true } },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    if (!combo) throw new NotFoundException('Combo não encontrado.');

    const comissao = Number(combo.organizador.comissaoPercentual);
    const compras = combo.compras.map(({ itens, pedido, ...compra }) => {
      const inscricoes = itens.map((i) => i.inscricao);
      const tem = (s: StatusInscricao) =>
        inscricoes.some((i) => i.status === s);
      const confirmada = tem(StatusInscricao.CONFIRMADA);
      const pendente = tem(StatusInscricao.PENDENTE_PAGAMENTO);

      const aprovados = pedido.pagamentos.filter(
        (p) => p.status === StatusPagamento.APROVADO,
      );
      const estornado = pedido.pagamentos.find(
        (p) => p.status === StatusPagamento.ESTORNADO,
      );
      const valores = aprovados.map((p) => valoresDoPagamento(p, comissao));
      const pagamento: SituacaoPagamento = aprovados.length
        ? 'PAGO'
        : estornado
          ? 'ESTORNADO'
          : pendente
            ? 'AGUARDANDO'
            : confirmada
              ? 'SEM_PAGAMENTO'
              : 'NAO_PAGO';
      const grupo: GrupoDeVenda = confirmada
        ? 'vendidos'
        : pendente
          ? 'aguardando'
          : 'encerrados';
      const cobranca = aprovados[0] ?? estornado;

      // Uma pessoa so em todas as provas; na transferencia vao todas juntas.
      const [primeira] = inscricoes;
      const pf = primeira?.cliente.pf;
      return {
        id: compra.id,
        data: compra.createdAt,
        grupo,
        atleta:
          primeira?.dependente?.nomeCompleto ??
          primeira?.atletaNome ??
          pf?.nomeCompleto ??
          '',
        cpf: primeira?.dependente?.cpf ?? primeira?.atletaCpf ?? pf?.cpf ?? '',
        equipe: primeira?.equipe ?? null,
        email: primeira?.cliente.usuario.email ?? '',
        celular: pf?.celular ?? null,
        opcaoId: compra.opcaoId,
        // O nome da epoca da compra, como no recibo do atleta.
        opcaoNome: compra.opcaoNome,
        loteNome: compra.loteNome,
        percentualDesconto: Number(compra.percentualDesconto),
        pagamento,
        metodo: cobranca?.metodo ?? null,
        dataPagamento: cobranca?.dataPagamento ?? null,
        valorPago: somar(valores.map((v) => v.valor)),
        valorLiquido: somar(valores.map((v) => v.liquido)),
        // Na ordem de `eventos`; null se a inscricao foi apagada.
        etapas: combo.etapas.map(({ evento }) => {
          const i = inscricoes.find(
            (x) => x.categoria.modalidade.eventoId === evento.id,
          );
          return i
            ? {
                inscricaoId: i.id,
                status: i.status,
                numeroPeito: i.numeroPeito,
                modalidade: i.categoria.modalidade.nome,
                categoria: i.categoria.nome,
                camisa: i.incluiCamisa ? i.tamanhoCamisa : null,
              }
            : null;
        }),
      };
    });

    const doGrupo = (g: GrupoDeVenda) => compras.filter((c) => c.grupo === g);
    const vendidos = doGrupo('vendidos');
    return {
      combo: { id: combo.id, nome: combo.nome, ativo: combo.ativo },
      eventos: combo.etapas.map(({ evento }, n) => ({
        ...evento,
        // Quem ocupa vaga na prova: uma etapa pode ter sido cancelada sozinha.
        confirmados: compras.filter(
          (c) => c.etapas[n]?.status === StatusInscricao.CONFIRMADA,
        ).length,
      })),
      opcoes: combo.opcoes.map((o) => ({
        ...o,
        vendidos: vendidos.filter((c) => c.opcaoId === o.id).length,
        aguardando: doGrupo('aguardando').filter((c) => c.opcaoId === o.id)
          .length,
      })),
      resumo: {
        vendidos: vendidos.length,
        aguardando: doGrupo('aguardando').length,
        encerrados: doGrupo('encerrados').length,
        recebido: somar(compras.map((c) => c.valorPago)),
        recebidoLiquido: somar(compras.map((c) => c.valorLiquido)),
      },
      compras,
    };
  }

  async exportarXlsx(
    usuarioId: string,
    comboId: string,
    grupo: GrupoDeVenda = 'vendidos',
  ): Promise<Buffer> {
    const { combo, eventos, opcoes, resumo, compras } = await this.painel(
      usuarioId,
      comboId,
    );
    const workbook = new ExcelJS.Workbook();

    const lista = workbook.addWorksheet('Combos');
    lista.columns = [
      { header: 'Atleta', key: 'atleta', width: 30 },
      { header: 'CPF', key: 'cpf', width: 16, style: { numFmt: '@' } },
      { header: 'Distância', key: 'opcaoNome', width: 14 },
      ...eventos.flatMap((e, n) => [
        { header: `Peito ${e.nome}`, key: `peito${n}`, width: 14 },
        { header: `Categoria ${e.nome}`, key: `categoria${n}`, width: 24 },
        { header: `Camisa ${e.nome}`, key: `camisa${n}`, width: 12 },
        { header: `Situação ${e.nome}`, key: `status${n}`, width: 20 },
      ]),
      { header: 'Pagamento', key: 'pagamento', width: 24 },
      { header: 'Forma', key: 'metodo', width: 18 },
      { header: 'Data do pagamento', key: 'dataPagamento', width: 18 },
      {
        header: 'Valor pago',
        key: 'valorPago',
        width: 13,
        style: { numFmt: FORMATO_REAIS },
      },
      {
        header: 'Líquido para você',
        key: 'valorLiquido',
        width: 17,
        style: { numFmt: FORMATO_REAIS },
      },
      { header: 'Desconto idoso/PCD', key: 'desconto', width: 19 },
      { header: 'Lote', key: 'loteNome', width: 16 },
      { header: 'Equipe', key: 'equipe', width: 20 },
      { header: 'E-mail do comprador', key: 'email', width: 28 },
      { header: 'Celular', key: 'celular', width: 16 },
      { header: 'Data da compra', key: 'data', width: 18 },
    ];
    const linhas = compras
      .filter((c) => c.grupo === grupo)
      .sort((a, b) => a.atleta.localeCompare(b.atleta, 'pt-BR'));
    for (const c of linhas) {
      lista.addRow({
        atleta: c.atleta,
        cpf: c.cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4'),
        opcaoNome: c.opcaoNome,
        ...Object.fromEntries(
          c.etapas.flatMap((e, n) => [
            [`peito${n}`, e?.numeroPeito ?? ''],
            [`categoria${n}`, e?.categoria ?? ''],
            [`camisa${n}`, e?.camisa ?? ''],
            [`status${n}`, e ? ROTULO_INSCRICAO[e.status] : ''],
          ]),
        ),
        pagamento: ROTULO_PAGAMENTO[c.pagamento],
        metodo: c.metodo ? (ROTULO_METODO[c.metodo] ?? c.metodo) : '',
        dataPagamento: dataHora(c.dataPagamento),
        valorPago: c.valorPago,
        valorLiquido: c.valorLiquido,
        desconto: c.percentualDesconto ? `${c.percentualDesconto}%` : '',
        loteNome: c.loteNome,
        equipe: c.equipe ?? '',
        email: c.email,
        celular: c.celular ?? '',
        data: dataHora(c.data),
      });
    }
    lista.getRow(1).font = { bold: true };
    lista.views = [{ state: 'frozen', xSplit: 1, ySplit: 1 }];

    const geral = workbook.addWorksheet('Resumo');
    geral.columns = [{ width: 36 }, { width: 18 }, { width: 18 }];
    geral.addRow([combo.nome]).font = { bold: true, size: 14 };
    geral.addRow([]);
    geral.addRow(['Combos vendidos', resumo.vendidos]);
    geral.addRow(['Aguardando pagamento', resumo.aguardando]);
    geral.addRow(['Cancelados ou não pagos', resumo.encerrados]);
    geral.addRow(['Total recebido', resumo.recebido]).getCell(2).numFmt =
      FORMATO_REAIS;
    geral
      .addRow(['Líquido para você', resumo.recebidoLiquido])
      .getCell(2).numFmt = FORMATO_REAIS;
    geral.addRow([]);
    geral.addRow(['Distância', 'Vendidos', 'Aguardando']).font = { bold: true };
    for (const o of opcoes) geral.addRow([o.nome, o.vendidos, o.aguardando]);
    geral.addRow([]);
    geral.addRow(['Prova', 'Atletas do combo']).font = { bold: true };
    for (const e of eventos) geral.addRow([e.nome, e.confirmados]);

    return Buffer.from(await workbook.xlsx.writeBuffer());
  }
}

const FORMATO_REAIS = '"R$" #,##0.00';

function somar(valores: number[]): number {
  return valores.reduce((total, v) => total + Math.round(v * 100), 0) / 100;
}

function dataHora(data: Date | null): string {
  return data
    ? data.toLocaleString('pt-BR', {
        timeZone: 'America/Sao_Paulo',
        dateStyle: 'short',
        timeStyle: 'short',
      })
    : '';
}
