import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { unlink, writeFile } from 'fs/promises';
import { randomUUID } from 'crypto';
import { join } from 'path';
import * as bcrypt from 'bcrypt';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { PrismaService } from '../prisma/prisma.service';
import { numeroDoPeito, proximosNumerosPeito } from '../common/numero-peito';
import { percentualComissaoDoEvento } from '../common/comissao-do-evento';
import { Prisma } from '../generated/prisma/client';
import {
  StatusEvento,
  StatusInscricao,
  StatusOrganizador,
  StatusPagamento,
  StatusResultado,
  StatusSolicitacaoDocumento,
} from '../generated/prisma/enums';
import { montarSerieDiaria } from '../common/montar-serie-diaria';
import { pesoDoItemDeCombo, ratearValor } from '../common/ratear-pagamento';
import { montarEstatisticasEvento } from './estatisticas-evento';
import { validarMolduraEuVou } from './moldura-eu-vou';
import { MercadoPagoOAuthService } from '../pagamento/mercadopago/mercadopago-oauth.service';
import { CreateEventoDto } from './dto/create-evento.dto';
import { UpdateEventoDto } from './dto/update-evento.dto';
import { CreateModalidadeDto } from './dto/create-modalidade.dto';
import { UpdateModalidadeDto } from './dto/update-modalidade.dto';
import { CreateCategoriaDto } from './dto/create-categoria.dto';
import { UpdateCategoriaDto } from './dto/update-categoria.dto';
import { CreateLoteDto } from './dto/create-lote.dto';
import { UpdateLoteDto } from './dto/update-lote.dto';
import { DefinirPrecoDto } from './dto/definir-preco.dto';
import { CreateCupomDto } from './dto/create-cupom.dto';
import { CreateStaffDto } from './dto/create-staff.dto';
import { UpdateStaffDto } from './dto/update-staff.dto';
import { CriarModeloCamisaDto, AtualizarModeloCamisaDto } from './dto/modelo-camisa.dto';

const COMISSAO_PADRAO = 10;
const STAFF_SALT_ROUNDS = 12;

interface FiltrosInscritos {
  eventoId?: string;
  status?: string;
  busca?: string;
  /// Conferencia do documento do idoso (PENDENTE/APROVADO/REJEITADO).
  documentoIdoso?: string;
}

function paraSegundos(tempo?: string): number | undefined {
  if (!tempo) return undefined;
  const partes = tempo.split(':').map(Number);
  if (partes.some((parte) => Number.isNaN(parte))) return undefined;
  if (partes.length === 3) return partes[0] * 3600 + partes[1] * 60 + partes[2];
  if (partes.length === 2) return partes[0] * 60 + partes[1];
  return undefined;
}

import { AuditLogService } from '../audit-log/audit-log.service';
import {
  CategoriaAuditLog,
  NivelAuditLog,
  StatusDocumentoIdoso,
} from '../generated/prisma/enums';
import { EmailService } from '../email/email.service';
import { EMAIL_CONTA_IMPORTACAO } from '../common/conta-importacao';
import { valoresDoPagamento } from '../common/tarifa-pagamento';

@Injectable()
export class OrganizadorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly auditLogService: AuditLogService,
    private readonly mpOAuthService: MercadoPagoOAuthService,
    private readonly emailService: EmailService,
  ) {}

  async solicitarCadastro(usuarioId: string) {
    let cliente = await this.prisma.cliente.findUnique({
      where: { usuarioId },
      include: { organizador: true },
    });

    if (cliente?.organizador) {
      throw new ConflictException(
        'Você já solicitou cadastro como organizador.',
      );
    }

    if (!cliente) {
      cliente = await this.prisma.cliente.create({
        data: { usuarioId },
        include: { organizador: true },
      });
    }

    return this.prisma.organizador.create({
      data: {
        clienteId: cliente.id,
        status: StatusOrganizador.PENDENTE,
        comissaoPercentual: COMISSAO_PADRAO,
      },
    });
  }

  async getMe(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    const cliente = await this.prisma.cliente.findUnique({
      where: { id: organizador.clienteId },
      select: {
        pj: { select: { id: true } },
        usuario: { select: { email: true } },
      },
    });

    // O painel precisa saber o tipo para exigir a natureza jurídica só de PJ, e
    // o e-mail de login para mostrar qual seria usado na conta de recebimento.
    return {
      ...organizador,
      tipoPessoa: cliente?.pj ? 'PJ' : 'PF',
      emailLogin: cliente?.usuario.email ?? null,
    };
  }

  async listarMeusEventos(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    return this.prisma.evento.findMany({
      where: { organizadorId: organizador.id },
      orderBy: { createdAt: 'desc' },
    });
  }

  async obterDashboard(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    const DIAS_SERIE = 14;
    const desde = new Date();
    desde.setUTCHours(0, 0, 0, 0);
    desde.setUTCDate(desde.getUTCDate() - (DIAS_SERIE - 1));

    const [
      totalEventos,
      eventosPublicados,
      eventosAguardandoAprovacao,
      inscricoesConfirmadas,
      kitsPendentes,
      proximosEventos,
      eventosPorStatusRaw,
      inscricoesRecentes,
    ] = await Promise.all([
      this.prisma.evento.count({ where: { organizadorId: organizador.id } }),
      this.prisma.evento.count({
        where: { organizadorId: organizador.id, status: StatusEvento.PUBLICADO },
      }),
      this.prisma.evento.count({
        where: {
          organizadorId: organizador.id,
          status: StatusEvento.AGUARDANDO_APROVACAO,
        },
      }),
      this.prisma.inscricao.count({
        where: {
          status: StatusInscricao.CONFIRMADA,
          categoria: { modalidade: { evento: { organizadorId: organizador.id } } },
        },
      }),
      this.prisma.inscricao.count({
        where: {
          status: StatusInscricao.CONFIRMADA,
          kitEntregueEm: null,
          categoria: { modalidade: { evento: { organizadorId: organizador.id } } },
        },
      }),
      this.prisma.evento.findMany({
        where: {
          organizadorId: organizador.id,
          status: StatusEvento.PUBLICADO,
          dataInicio: { gte: new Date() },
        },
        orderBy: { dataInicio: 'asc' },
        take: 5,
        select: { id: true, nome: true, dataInicio: true, cidade: true, estado: true },
      }),
      this.prisma.evento.groupBy({
        by: ['status'],
        where: { organizadorId: organizador.id },
        _count: { _all: true },
      }),
      this.prisma.inscricao.findMany({
        where: {
          status: StatusInscricao.CONFIRMADA,
          dataInscricao: { gte: desde },
          // Importados de outro site nao sao venda do dia: fora do grafico.
          importacaoId: null,
          categoria: { modalidade: { evento: { organizadorId: organizador.id } } },
        },
        select: { dataInscricao: true },
      }),
    ]);

    const eventosPorStatus = Object.fromEntries(
      eventosPorStatusRaw.map((linha) => [linha.status, linha._count._all]),
    );

    const inscricoesPorDia = montarSerieDiaria(
      inscricoesRecentes.map((i) => i.dataInscricao),
      DIAS_SERIE,
    );

    return {
      contadores: {
        totalEventos,
        eventosPublicados,
        eventosAguardandoAprovacao,
        inscricoesConfirmadas,
        kitsPendentes,
      },
      eventosPorStatus,
      inscricoesPorDia,
      proximosEventos,
    };
  }

  async obterFinanceiro(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    // O checkout agrupa inscrições em um Pedido, então o pagamento fica ligado ao
    // pedido e não à inscrição. Filtrar só por `inscricao` deixava de fora
    // praticamente todas as vendas reais.
    const eventoDoOrganizador = {
      categoria: { modalidade: { evento: { organizadorId: organizador.id } } },
    };
    const eventoSelect = {
      categoria: {
        select: {
          modalidade: {
            select: { evento: { select: { id: true, nome: true } } },
          },
        },
      },
    } as const;

    const pagamentos = await this.prisma.pagamento.findMany({
      where: {
        status: StatusPagamento.APROVADO,
        OR: [
          { inscricao: eventoDoOrganizador },
          { pedido: { inscricoes: { some: eventoDoOrganizador } } },
        ],
      },
      select: {
        valor: true,
        valorLiquido: true,
        taxaGateway: true,
        comissaoPlataforma: true,
        gateway: true,
        inscricao: { select: eventoSelect },
        pedido: {
          select: {
            inscricoes: { take: 1, select: eventoSelect },
            comboCompra: {
              select: {
                itens: {
                  orderBy: { inscricaoId: 'asc' },
                  select: {
                    valor: true,
                    inscricao: {
                      select: {
                        ...eventoSelect,
                        incluiCamisa: true,
                        valorCamisa: true,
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

    const percentual = Number(organizador.comissaoPercentual);

    interface ResumoEvento {
      eventoId: string;
      nome: string;
      quantidadePagamentos: number;
      totalArrecadado: number;
      comissaoPlataforma: number;
      taxaGateway: number;
    }

    const porEvento = new Map<string, ResumoEvento>();
    let totalArrecadado = 0;
    let comissaoPlataforma = 0;
    let totalTaxaGateway = 0;

    for (const pagamento of pagamentos) {
      const { valor, taxa, comissao } = valoresDoPagamento(pagamento, percentual);
      totalArrecadado += valor;
      comissaoPlataforma += comissao;
      totalTaxaGateway += taxa;

      // Combo: um pagamento de varias provas, cada uma fica com a sua parte. Os
      // totais acima ja contaram o pagamento uma vez so.
      const itensCombo = pagamento.pedido?.comboCompra?.itens;
      const partes = itensCombo
        ? this.dividirEntreEtapas({ valor, taxa, comissao }, itensCombo).map(
            (parte, i) => ({
              ...parte,
              evento: itensCombo[i].inscricao.categoria.modalidade.evento,
            }),
          )
        : [
            {
              valor,
              taxa,
              comissao,
              evento: (pagamento.inscricao ?? pagamento.pedido?.inscricoes?.[0])
                ?.categoria?.modalidade?.evento,
            },
          ];

      for (const { evento, ...parte } of partes) {
        if (!evento) continue;
        const atual = porEvento.get(evento.id) ?? {
          eventoId: evento.id,
          nome: evento.nome,
          quantidadePagamentos: 0,
          totalArrecadado: 0,
          comissaoPlataforma: 0,
          taxaGateway: 0,
        };
        atual.quantidadePagamentos += 1;
        atual.totalArrecadado += parte.valor;
        atual.comissaoPlataforma += parte.comissao;
        atual.taxaGateway += parte.taxa;
        porEvento.set(evento.id, atual);
      }
    }

    // Repasse real: bruto menos a tarifa do gateway e menos a comissao.
    const totalRepasse = totalArrecadado - totalTaxaGateway - comissaoPlataforma;

    // Com o Mercado Pago o dinheiro cai direto na conta do organizador, entao
    // nao existe saldo em custodia nossa nem fluxo de saque: o que ele precisa
    // saber aqui e se a conta esta conectada para as vendas acontecerem.
    const contaConectada = !!organizador.mpAccessToken;

    return {
      comissaoPercentual: percentual,
      totalArrecadado,
      comissaoPlataforma,
      /** Tarifas do gateway, ja embutidas no valor pago pelo atleta. */
      totalTaxaGateway: Number(totalTaxaGateway.toFixed(2)),
      totalRepasse,
      contaConectada,
      conectadoEm: organizador.mpConectadoEm,
      pendencia: contaConectada
        ? null
        : 'Conecte sua conta do Mercado Pago para receber as inscrições. Enquanto isso, seus eventos não conseguem vender.',
      porEvento: Array.from(porEvento.values()).map((e) => ({
        ...e,
        repasse: e.totalArrecadado - e.taxaGateway - e.comissaoPlataforma,
      })),
    };
  }

  /** Parte de cada etapa num pagamento de combo, na ordem dos itens. */
  private dividirEntreEtapas(
    v: { valor: number; taxa: number; comissao: number },
    itens: Parameters<typeof pesoDoItemDeCombo>[0][],
  ) {
    const pesos = itens.map(pesoDoItemDeCombo);
    const valores = ratearValor(v.valor, pesos);
    const taxas = ratearValor(v.taxa, pesos);
    const comissoes = ratearValor(v.comissao, pesos);
    return itens.map((_, i) => ({
      valor: valores[i],
      taxa: taxas[i],
      comissao: comissoes[i],
    }));
  }

  /**
   * Quanto esta inscricao pesa no valor do pedido, para separar a venda por
   * distancia. O pedido guarda so o total: com um atleta a conta e exata, com
   * varios e proporcional ao preco atual do lote de cada um.
   */
  private pesoNoPedido(i: {
    isServidorPublico: boolean;
    isGratuitoEvento: boolean;
    percentualFuncionario: unknown;
    incluiCamisa: boolean;
    valorCamisa: unknown;
    cupom: { percentualDesconto: unknown } | null;
    lote: { precos: Array<{ modalidadeId: string; valor: unknown }> };
    categoria: { modalidade: { id: string } };
  }): number {
    if (i.isServidorPublico || i.isGratuitoEvento) return 0;
    const preco = Number(
      i.lote.precos.find((p) => p.modalidadeId === i.categoria.modalidade.id)
        ?.valor ?? 0,
    );
    const desconto = Number(
      i.percentualFuncionario ?? i.cupom?.percentualDesconto ?? 0,
    );
    const camisa = i.incluiCamisa ? Number(i.valorCamisa ?? 0) : 0;
    return preco * (1 - desconto / 100) + camisa;
  }

  /**
   * Relatorio financeiro de um evento para imprimir: resumo, totais por forma
   * de pagamento, inscricoes por modalidade e a lista de pagamentos. Um pedido
   * conta para o evento da primeira inscricao, como na tabela do financeiro;
   * o de combo entra em cada etapa com a parte dela.
   */
  async obterRelatorioFinanceiroEvento(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    // O admin pode ter definido uma comissao so para este evento.
    const percentual = percentualComissaoDoEvento({ ...evento, organizador });

    const doEvento = { categoria: { modalidade: { eventoId } } };
    const inscricaoSelect = {
      atletaNome: true,
      dependente: { select: { nomeCompleto: true } },
      cliente: { select: { pf: { select: { nomeCompleto: true } } } },
      categoria: {
        select: {
          nome: true,
          modalidade: { select: { id: true, nome: true, eventoId: true } },
        },
      },
      incluiCamisa: true,
      valorCamisa: true,
      isServidorPublico: true,
      isGratuitoEvento: true,
      percentualFuncionario: true,
      cupom: { select: { percentualDesconto: true } },
      lote: { select: { precos: { select: { modalidadeId: true, valor: true } } } },
    } as const;

    const [pagamentos, inscricoes, donoConta, modalidades] = await Promise.all([
      this.prisma.pagamento.findMany({
        where: {
          status: StatusPagamento.APROVADO,
          OR: [
            { inscricao: doEvento },
            { pedido: { inscricoes: { some: doEvento } } },
          ],
        },
        orderBy: [{ dataPagamento: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          valor: true,
          valorLiquido: true,
          taxaGateway: true,
          comissaoPlataforma: true,
          gateway: true,
          metodo: true,
          dataPagamento: true,
          createdAt: true,
          inscricao: { select: inscricaoSelect },
          pedido: {
            select: {
              cliente: { select: { pf: { select: { nomeCompleto: true } } } },
              inscricoes: {
                orderBy: { dataInscricao: 'asc' },
                select: inscricaoSelect,
              },
              comboCompra: {
                select: {
                  comboNome: true,
                  opcaoNome: true,
                  itens: {
                    orderBy: { inscricaoId: 'asc' },
                    select: { valor: true, inscricao: { select: inscricaoSelect } },
                  },
                },
              },
            },
          },
        },
      }),
      this.prisma.inscricao.findMany({
        where: { status: StatusInscricao.CONFIRMADA, ...doEvento },
        select: {
          importacaoId: true,
          comboItem: { select: { id: true } },
          categoria: { select: { modalidade: { select: { id: true, nome: true } } } },
        },
      }),
      this.prisma.cliente.findUnique({
        where: { id: organizador.clienteId },
        select: {
          pf: { select: { nomeCompleto: true } },
          pj: { select: { razaoSocial: true, nomeFantasia: true } },
        },
      }),
      this.prisma.modalidade.findMany({
        where: { eventoId },
        orderBy: { createdAt: 'asc' },
        select: {
          id: true,
          nome: true,
          ativo: true,
          capacidade: true,
          categorias: {
            select: {
              _count: {
                select: {
                  inscricoes: {
                    where: {
                      status: {
                        notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA],
                      },
                    },
                  },
                },
              },
            },
          },
        },
      }),
    ]);

    const nomeAtleta = (i: {
      atletaNome: string | null;
      dependente: { nomeCompleto: string } | null;
      cliente: { pf: { nomeCompleto: string } | null };
    }) => i.atletaNome || i.dependente?.nomeCompleto || i.cliente.pf?.nomeCompleto || 'Atleta';

    const resumo = {
      quantidadePagamentos: 0,
      totalArrecadado: 0,
      taxaGateway: 0,
      comissaoPlataforma: 0,
      repasse: 0,
    };
    const porForma = new Map<string, { metodo: string; quantidade: number; totalArrecadado: number; repasse: number }>();
    const linhas: Array<{
      id: string;
      data: Date;
      comprador: string;
      atletas: string[];
      modalidades: string[];
      metodo: string;
      /** Nome do combo quando o valor e so a parte desta etapa. */
      combo: string | null;
      valor: number;
      taxaGateway: number;
      comissaoPlataforma: number;
      repasse: number;
    }> = [];

    // Todas as distancias entram, para a que nao vendeu nada aparecer com zero.
    const vendas = new Map(
      modalidades.map((m) => [
        m.id,
        {
          modalidade: m.nome,
          ativa: m.ativo,
          avulsas: { quantidade: 0, valor: 0, repasse: 0 },
          combos: { quantidade: 0, valor: 0, repasse: 0 },
          importadas: 0,
          // Nulo = sem limite proprio (pode haver limite no evento ou no lote).
          vagasRestantes:
            m.capacidade === null
              ? null
              : Math.max(
                  0,
                  m.capacidade -
                    m.categorias.reduce((n, c) => n + c._count.inscricoes, 0),
                ),
        },
      ]),
    );

    for (const p of pagamentos) {
      const compra = p.pedido?.comboCompra ?? null;
      const itemDaEtapa =
        compra?.itens.findIndex(
          (i) => i.inscricao.categoria.modalidade.eventoId === eventoId,
        ) ?? -1;
      const inscricoesDoPagamento =
        compra && itemDaEtapa >= 0
          ? [compra.itens[itemDaEtapa].inscricao]
          : p.inscricao
            ? [p.inscricao]
            : (p.pedido?.inscricoes ?? []);
      // Mesma atribuicao da tabela: o pedido e do evento da primeira inscricao.
      if (inscricoesDoPagamento[0]?.categoria.modalidade.eventoId !== eventoId) continue;

      let v = valoresDoPagamento(p, percentual);
      if (compra) {
        const parte = this.dividirEntreEtapas(v, compra.itens)[itemDaEtapa];
        v = { ...parte, liquido: parte.valor - parte.taxa - parte.comissao };
      }
      resumo.quantidadePagamentos += 1;
      resumo.totalArrecadado += v.valor;
      resumo.taxaGateway += v.taxa;
      resumo.comissaoPlataforma += v.comissao;
      resumo.repasse += v.liquido;

      const forma = porForma.get(p.metodo) ?? { metodo: p.metodo, quantidade: 0, totalArrecadado: 0, repasse: 0 };
      forma.quantidade += 1;
      forma.totalArrecadado += v.valor;
      forma.repasse += v.liquido;
      porForma.set(p.metodo, forma);

      const doEventoNoPagamento = inscricoesDoPagamento.filter(
        (i) => i.categoria.modalidade.eventoId === eventoId,
      );
      const pesos = doEventoNoPagamento.map((i) =>
        compra || doEventoNoPagamento.length === 1 ? 1 : this.pesoNoPedido(i),
      );
      const valores = ratearValor(v.valor, pesos);
      const repasses = ratearValor(v.liquido, pesos);
      doEventoNoPagamento.forEach((i, n) => {
        const linha = vendas.get(i.categoria.modalidade.id);
        if (!linha) return;
        const origem = compra ? linha.combos : linha.avulsas;
        origem.valor += valores[n];
        origem.repasse += repasses[n];
      });
      linhas.push({
        id: p.id,
        data: p.dataPagamento ?? p.createdAt,
        comprador:
          p.pedido?.cliente.pf?.nomeCompleto ??
          p.inscricao?.cliente.pf?.nomeCompleto ??
          '—',
        atletas: doEventoNoPagamento.map(nomeAtleta),
        modalidades: [...new Set(doEventoNoPagamento.map((i) => `${i.categoria.modalidade.nome} · ${i.categoria.nome}`))],
        metodo: p.metodo,
        combo: compra ? `${compra.comboNome} · ${compra.opcaoNome}` : null,
        valor: v.valor,
        taxaGateway: v.taxa,
        comissaoPlataforma: v.comissao,
        repasse: v.liquido,
      });
    }

    const porModalidade = new Map<string, { modalidade: string; confirmadas: number; importadas: number }>();
    for (const i of inscricoes) {
      const nome = i.categoria.modalidade.nome;
      const atual = porModalidade.get(nome) ?? { modalidade: nome, confirmadas: 0, importadas: 0 };
      atual.confirmadas += 1;
      if (i.importacaoId) atual.importadas += 1;
      porModalidade.set(nome, atual);

      const linha = vendas.get(i.categoria.modalidade.id);
      if (!linha) continue;
      if (i.importacaoId) linha.importadas += 1;
      else if (i.comboItem) linha.combos.quantidade += 1;
      else linha.avulsas.quantidade += 1;
    }

    const r2 = (n: number) => Number(n.toFixed(2));
    return {
      geradoEm: new Date(),
      organizador:
        donoConta?.pj?.nomeFantasia ||
        donoConta?.pj?.razaoSocial ||
        donoConta?.pf?.nomeCompleto ||
        '',
      comissaoPercentual: percentual,
      evento: {
        id: evento.id,
        nome: evento.nome,
        dataInicio: evento.dataInicio,
        local: evento.local,
        cidade: evento.cidade,
        estado: evento.estado,
      },
      resumo: {
        quantidadePagamentos: resumo.quantidadePagamentos,
        totalArrecadado: r2(resumo.totalArrecadado),
        taxaGateway: r2(resumo.taxaGateway),
        comissaoPlataforma: r2(resumo.comissaoPlataforma),
        repasse: r2(resumo.repasse),
        inscricoesConfirmadas: inscricoes.length,
      },
      porForma: [...porForma.values()].map((f) => ({
        ...f,
        totalArrecadado: r2(f.totalArrecadado),
        repasse: r2(f.repasse),
      })),
      porModalidade: [...porModalidade.values()].sort((a, b) => a.modalidade.localeCompare(b.modalidade)),
      vendasPorDistancia: [...vendas.values()]
        // Distancia desligada e sem venda nenhuma so polui o relatorio.
        .filter(
          (l) =>
            l.ativa ||
            l.avulsas.quantidade + l.combos.quantidade + l.importadas > 0 ||
            l.avulsas.valor + l.combos.valor > 0,
        )
        .map(({ ativa: _ativa, ...l }) => ({
          ...l,
          avulsas: { ...l.avulsas, valor: r2(l.avulsas.valor), repasse: r2(l.avulsas.repasse) },
          combos: { ...l.combos, valor: r2(l.combos.valor), repasse: r2(l.combos.repasse) },
        })),
      pagamentos: linhas.map((l) => ({
        ...l,
        valor: r2(l.valor),
        taxaGateway: r2(l.taxaGateway),
        comissaoPlataforma: r2(l.comissaoPlataforma),
        repasse: r2(l.repasse),
      })),
    };
  }

  async criarEvento(usuarioId: string, dto: CreateEventoDto) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    this.validarPeriodo(dto.dataInicio, dto.dataFim);

    return this.prisma.evento.create({
      data: {
        ...dto,
        organizadorId: organizador.id,
        dataInicio: new Date(dto.dataInicio),
        dataFim: new Date(dto.dataFim),
        ...(dto.retiradaKitInicio
          ? { retiradaKitInicio: new Date(dto.retiradaKitInicio) }
          : {}),
        ...(dto.retiradaKitFim
          ? { retiradaKitFim: new Date(dto.retiradaKitFim) }
          : {}),
        ...(dto.limiteTrocaCamisaAté
          ? { limiteTrocaCamisaAté: new Date(dto.limiteTrocaCamisaAté) }
          : {}),
      },
    });
  }

  async buscarMeuEvento(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    return this.prisma.evento.findUniqueOrThrow({
      where: { id: eventoId },
      include: {
        modalidades: { include: { categorias: true }, orderBy: { createdAt: 'asc' } },
        // O lote interno dos importados nao aparece no painel (nao e editavel).
        lotes: {
          where: { somenteImportacao: false },
          include: { precos: true },
          orderBy: { createdAt: 'asc' },
        },
        modelosCamisa: { orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }] },
      },
    });
  }

  /**
   * Numeros do evento para a pagina de detalhes: so contagens, nenhum dado
   * pessoal sai daqui. Por padrao conta so as confirmadas; `incluirPendentes`
   * soma quem ainda nao pagou.
   */
  async obterEstatisticasEvento(
    usuarioId: string,
    eventoId: string,
    filtro: { incluirPendentes?: boolean; modalidadeId?: string } = {},
  ) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    // Um id que nao e UUID faria o Postgres recusar a consulta (erro 500).
    if (
      filtro.modalidadeId &&
      !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(filtro.modalidadeId)
    ) {
      throw new BadRequestException('Modalidade inválida.');
    }

    const DIAS_SERIE = 30;
    const statusContados = filtro.incluirPendentes
      ? [StatusInscricao.CONFIRMADA, StatusInscricao.PENDENTE_PAGAMENTO]
      : [StatusInscricao.CONFIRMADA];
    const doEvento = {
      categoria: {
        modalidade: {
          eventoId,
          ...(filtro.modalidadeId ? { id: filtro.modalidadeId } : {}),
        },
      },
    };

    const [porStatus, modalidades, inscricoes] = await Promise.all([
      this.prisma.inscricao.groupBy({
        by: ['status'],
        where: doEvento,
        _count: { _all: true },
      }),
      this.prisma.modalidade.findMany({
        where: { eventoId },
        select: { id: true, nome: true, capacidade: true },
        orderBy: { nome: 'asc' },
      }),
      this.prisma.inscricao.findMany({
        where: { ...doEvento, status: { in: statusContados } },
        select: {
          status: true,
          dataInscricao: true,
          importacaoId: true,
          kitEntregueEm: true,
          atletaGenero: true,
          atletaDataNascimento: true,
          atletaPcd: true,
          descontoPcd: true,
          documentoIdosoStatus: true,
          isServidorPublico: true,
          isFuncionario: true,
          cupomId: true,
          categoria: { select: { modalidade: { select: { id: true, nome: true } } } },
          // Inscricoes antigas nao tem os campos atleta*; cai no dependente ou
          // no titular, como a inscricao fazia na epoca.
          dependente: { select: { genero: true, dataNascimento: true, pcd: true } },
          cliente: {
            select: {
              pf: { select: { genero: true, dataNascimento: true, pcd: true } },
              enderecos: { select: { cidade: true, estado: true }, take: 1 },
            },
          },
        },
      }),
    ]);

    const contagemStatus = Object.fromEntries(
      porStatus.map((linha) => [linha.status, linha._count._all]),
    ) as Partial<Record<StatusInscricao, number>>;

    const estatisticas = montarEstatisticasEvento(
      inscricoes.map((i) => {
        const pessoa = i.dependente ?? i.cliente.pf;
        const endereco = i.cliente.enderecos[0];
        return {
          genero: i.atletaGenero ?? pessoa?.genero ?? 'NAO_INFORMADO',
          dataNascimento: i.atletaDataNascimento ?? pessoa?.dataNascimento ?? null,
          modalidadeId: i.categoria.modalidade.id,
          modalidadeNome: i.categoria.modalidade.nome,
          pcd: i.atletaPcd || (!i.atletaDataNascimento && !!pessoa?.pcd),
          descontoIdoso: i.documentoIdosoStatus !== null && !i.descontoPcd,
          descontoPcd: i.descontoPcd,
          servidorPublico: i.isServidorPublico,
          funcionario: i.isFuncionario,
          cupom: i.cupomId !== null,
          cidade: endereco?.cidade ?? null,
          estado: endereco?.estado ?? null,
        };
      }),
      evento.dataInicio,
    );

    // Capacidade do evento; sem ela, a soma das modalidades (se todas tiverem).
    const capacidadeModalidades = modalidades.every((m) => m.capacidade)
      ? modalidades.reduce((soma, m) => soma + (m.capacidade ?? 0), 0)
      : null;

    return {
      evento: {
        id: evento.id,
        nome: evento.nome,
        status: evento.status,
        dataInicio: evento.dataInicio,
        cidade: evento.cidade,
        estado: evento.estado,
        capacidade: filtro.modalidadeId
          ? (modalidades.find((m) => m.id === filtro.modalidadeId)?.capacidade ?? null)
          : (evento.capacidade ?? capacidadeModalidades),
      },
      modalidadesDisponiveis: modalidades.map((m) => ({ id: m.id, nome: m.nome })),
      filtro: {
        incluirPendentes: !!filtro.incluirPendentes,
        modalidadeId: filtro.modalidadeId ?? null,
      },
      resumo: {
        confirmadas: contagemStatus.CONFIRMADA ?? 0,
        pendentes: contagemStatus.PENDENTE_PAGAMENTO ?? 0,
        canceladas:
          (contagemStatus.CANCELADA ?? 0) + (contagemStatus.EXPIRADA ?? 0),
        kitsEntregues: inscricoes.filter(
          (i) => i.status === StatusInscricao.CONFIRMADA && i.kitEntregueEm,
        ).length,
      },
      ...estatisticas,
      // Importados de outro site contam como inscritos, mas nao como venda do dia.
      inscricoesPorDia: montarSerieDiaria(
        inscricoes.filter((i) => !i.importacaoId).map((i) => i.dataInscricao),
        DIAS_SERIE,
      ),
    };
  }

  async obterKits(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const inscricoes = await this.prisma.inscricao.findMany({
      where: {
        // So quem pagou: nao se produz camisa para inscricao pendente.
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId } },
      },
      select: {
        tamanhoCamisa: true,
        incluiCamisa: true,
        modeloCamisa: { select: { id: true, nome: true } },
        categoria: {
          select: { modalidade: { select: { id: true, nome: true } } },
        },
      },
    });

    const totalPorTamanho: Record<string, number> = {};
    const porModelo = new Map<
      string,
      { modeloId: string; modeloNome: string; tamanhos: Record<string, number>; total: number }
    >();
    const porModalidade = new Map<
      string,
      { modalidadeId: string; modalidade: string; tamanhos: Record<string, number> }
    >();

    let totalComCamisa = 0;
    let totalSemCamisa = 0;

    for (const inscricao of inscricoes) {
      const semCamisa = evento.camisaOpcional && !inscricao.incluiCamisa;
      // Fica de fora da grade de tamanhos: ela e a lista de camisas a produzir.
      // A contagem de quem nao quis camisa vai em `totalSemCamisa`.
      if (semCamisa) {
        totalSemCamisa++;
        continue;
      }

      totalComCamisa++;
      const tamanho = inscricao.tamanhoCamisa || 'Não informado';
      const modalidade = inscricao.categoria.modalidade;
      const modeloId = inscricao.modeloCamisa?.id || 'padrao';
      const modeloNome = inscricao.modeloCamisa?.nome || 'Modelo Padrão';

      totalPorTamanho[tamanho] = (totalPorTamanho[tamanho] || 0) + 1;

      if (!porModelo.has(modeloId)) {
        porModelo.set(modeloId, {
          modeloId,
          modeloNome,
          tamanhos: {},
          total: 0,
        });
      }
      const entradaModelo = porModelo.get(modeloId)!;
      entradaModelo.tamanhos[tamanho] = (entradaModelo.tamanhos[tamanho] || 0) + 1;
      entradaModelo.total++;

      if (!porModalidade.has(modalidade.id)) {
        porModalidade.set(modalidade.id, {
          modalidadeId: modalidade.id,
          modalidade: modalidade.nome,
          tamanhos: {},
        });
      }
      const entrada = porModalidade.get(modalidade.id)!;
      entrada.tamanhos[tamanho] = (entrada.tamanhos[tamanho] || 0) + 1;
    }

    return {
      total: inscricoes.length,
      totalComCamisa,
      totalSemCamisa,
      totalPorTamanho,
      porModelo: Array.from(porModelo.values()),
      porModalidade: Array.from(porModalidade.values()),
    };
  }

  async atualizarEvento(
    usuarioId: string,
    eventoId: string,
    dto: UpdateEventoDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      organizador.id,
      eventoId,
    );

    if (
      dto.status &&
      dto.status !== evento.status
    ) {
      if (dto.status === StatusEvento.FINALIZADO) {
        throw new ForbiddenException(
          'Só a equipe da plataforma pode finalizar um evento.',
        );
      }
      if (
        dto.status === StatusEvento.PUBLICADO &&
        evento.status !== StatusEvento.INSCRICOES_ENCERRADAS
      ) {
        throw new ForbiddenException(
          'Só a equipe da plataforma pode aprovar e publicar um novo evento pela primeira vez. Envie pra revisão (status "Aguardando aprovação") e aguarde.',
        );
      }
      if (dto.status === StatusEvento.AGUARDANDO_APROVACAO) {
        if (!organizador.mpUserId) {
          throw new BadRequestException(
            'Você precisa conectar sua conta do Mercado Pago antes de enviar o evento para aprovação. Acesse o menu lateral "Mercado Pago" e conecte sua conta para poder receber os pagamentos das inscrições.',
          );
        }
      }
    }

    this.validarPeriodo(
      dto.dataInicio ?? evento.dataInicio.toISOString(),
      dto.dataFim ?? evento.dataFim.toISOString(),
    );

    return this.prisma.evento.update({
      where: { id: eventoId },
      data: {
        ...dto,
        ...(dto.status === StatusEvento.AGUARDANDO_APROVACAO
          ? { motivoRejeicao: null }
          : {}),
        ...(dto.dataInicio ? { dataInicio: new Date(dto.dataInicio) } : {}),
        ...(dto.dataFim ? { dataFim: new Date(dto.dataFim) } : {}),
        ...(dto.retiradaKitInicio
          ? { retiradaKitInicio: new Date(dto.retiradaKitInicio) }
          : {}),
        ...(dto.retiradaKitFim
          ? { retiradaKitFim: new Date(dto.retiradaKitFim) }
          : {}),
        ...(dto.limiteTrocaCamisaAté
          ? { limiteTrocaCamisaAté: new Date(dto.limiteTrocaCamisaAté) }
          : {}),
      },
    });
  }

  async atualizarMidiaEvento(
    usuarioId: string,
    eventoId: string,
    campo: 'bannerUrl' | 'regulamentoUrl',
    caminhoRelativo: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      organizador.id,
      eventoId,
    );

    const antigo = evento[campo];
    if (antigo?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), antigo)).catch(() => undefined);
    }

    return this.prisma.evento.update({
      where: { id: eventoId },
      data: { [campo]: caminhoRelativo },
    });
  }

  /**
   * Moldura "Eu vou": confere o PNG antes de gravar, para não ficar arquivo de quem
   * não é dono do evento nem moldura inválida no disco. Troca apaga a anterior.
   */
  async salvarMolduraEuVou(usuarioId: string, eventoId: string, arquivo: Buffer) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      organizador.id,
      eventoId,
    );
    validarMolduraEuVou(arquivo);

    const caminho = `/uploads/eventos/moldura-${randomUUID()}.png`;
    await writeFile(join(process.cwd(), caminho), arquivo);

    const atualizado = await this.prisma.evento.update({
      where: { id: eventoId },
      data: { molduraEuVouUrl: caminho },
    });
    if (evento.molduraEuVouUrl?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), evento.molduraEuVouUrl)).catch(() => undefined);
    }
    return atualizado;
  }

  async removerMolduraEuVou(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      organizador.id,
      eventoId,
    );
    const atualizado = await this.prisma.evento.update({
      where: { id: eventoId },
      data: { molduraEuVouUrl: null },
    });
    if (evento.molduraEuVouUrl?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), evento.molduraEuVouUrl)).catch(() => undefined);
    }
    return atualizado;
  }

  async listarModelosCamisa(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    return this.prisma.modeloCamisa.findMany({
      where: { eventoId },
      orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
    });
  }

  async criarModeloCamisa(
    usuarioId: string,
    eventoId: string,
    dto: CriarModeloCamisaDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    return this.prisma.modeloCamisa.create({
      data: {
        eventoId,
        nome: dto.nome.trim(),
        descricao: dto.descricao?.trim() || null,
        ordem: dto.ordem ?? 0,
        ativo: dto.ativo ?? true,
      },
    });
  }

  async atualizarModeloCamisa(
    usuarioId: string,
    eventoId: string,
    modeloId: string,
    dto: AtualizarModeloCamisaDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const modelo = await this.prisma.modeloCamisa.findFirst({
      where: { id: modeloId, eventoId },
    });
    if (!modelo) throw new NotFoundException('Modelo de camisa não encontrado.');

    return this.prisma.modeloCamisa.update({
      where: { id: modeloId },
      data: {
        ...(dto.nome !== undefined ? { nome: dto.nome.trim() } : {}),
        ...(dto.descricao !== undefined
          ? { descricao: dto.descricao?.trim() || null }
          : {}),
        ...(dto.ordem !== undefined ? { ordem: dto.ordem } : {}),
        ...(dto.ativo !== undefined ? { ativo: dto.ativo } : {}),
      },
    });
  }

  async deletarModeloCamisa(
    usuarioId: string,
    eventoId: string,
    modeloId: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const modelo = await this.prisma.modeloCamisa.findFirst({
      where: { id: modeloId, eventoId },
    });
    if (!modelo) throw new NotFoundException('Modelo de camisa não encontrado.');

    // Excluir apagava em silencio a escolha de quem ja tinha pedido esse
    // modelo, e no relatorio da grafica ele virava "Modelo Padrão".
    const inscricoesComModelo = await this.prisma.inscricao.count({
      where: { modeloCamisaId: modeloId },
    });
    if (inscricoesComModelo > 0) {
      throw new ConflictException(
        `${inscricoesComModelo} atleta(s) já escolheram o modelo "${modelo.nome}". Em vez de excluir, desative o modelo: ele some da inscrição e quem já escolheu continua com ele.`,
      );
    }

    // Apaga as fotos so depois de saber que o modelo sai mesmo.
    const modeloRemovido = await this.prisma.modeloCamisa.delete({
      where: { id: modeloId },
    });

    if (modelo.fotoFrenteUrl?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), modelo.fotoFrenteUrl)).catch(() => undefined);
    }
    if (modelo.fotoVersoUrl?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), modelo.fotoVersoUrl)).catch(() => undefined);
    }

    return modeloRemovido;
  }

  async atualizarFotoModeloCamisa(
    usuarioId: string,
    eventoId: string,
    modeloId: string,
    campo: 'fotoFrenteUrl' | 'fotoVersoUrl',
    caminhoRelativo: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const modelo = await this.prisma.modeloCamisa.findFirst({
      where: { id: modeloId, eventoId },
    });
    if (!modelo) throw new NotFoundException('Modelo de camisa não encontrado.');

    const antigo = modelo[campo];
    if (antigo?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), antigo)).catch(() => undefined);
    }

    return this.prisma.modeloCamisa.update({
      where: { id: modeloId },
      data: { [campo]: caminhoRelativo },
    });
  }

  async listarResultados(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    return this.prisma.resultado.findMany({
      where: { inscricao: { categoria: { modalidade: { eventoId } } } },
      include: {
        inscricao: {
          select: {
            numeroPeito: true,
            cliente: { select: { pf: { select: { nomeCompleto: true } } } },
            categoria: { select: { nome: true } },
            certificado: { select: { id: true } },
          },
        },
      },
      orderBy: [{ colocacaoGeral: 'asc' }],
    });
  }

  async importarResultados(
    usuarioId: string,
    eventoId: string,
    conteudoCsv: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const linhas = conteudoCsv
      .split(/\r?\n/)
      .filter((linha) => linha.trim().length > 0);
    const dados = linhas.slice(1); // primeira linha é o cabeçalho

    let processados = 0;
    const erros: { linha: number; motivo: string }[] = [];

    for (let i = 0; i < dados.length; i++) {
      const colunas = dados[i].split(';').map((c) => c.trim().replace(/^"|"$/g, ''));
      const [
        numeroPeito,
        cpf,
        tempoBruto,
        tempoLiquido,
        colocacaoGeral,
        colocacaoCategoria,
        colocacaoGenero,
        statusTexto,
      ] = colunas;

      if (!numeroPeito && !cpf) {
        erros.push({
          linha: i + 2,
          motivo: 'Informe o número do peito ou o CPF pra identificar o atleta.',
        });
        continue;
      }

      const inscricao = await this.prisma.inscricao.findFirst({
        where: {
          categoria: { modalidade: { eventoId } },
          OR: [
            ...(numeroPeito ? [{ numeroPeito }] : []),
            ...(cpf ? [{ cliente: { pf: { cpf } } }] : []),
          ],
        },
      });

      if (!inscricao) {
        erros.push({
          linha: i + 2,
          motivo: 'Inscrição não encontrada (peito ou CPF não confere com nenhum inscrito).',
        });
        continue;
      }

      const status = Object.values(StatusResultado).includes(
        statusTexto as StatusResultado,
      )
        ? (statusTexto as StatusResultado)
        : StatusResultado.FINALIZADO;

      const dadosResultado = {
        tempoBrutoSegundos: paraSegundos(tempoBruto),
        tempoLiquidoSegundos: paraSegundos(tempoLiquido),
        colocacaoGeral: colocacaoGeral ? Number(colocacaoGeral) : null,
        colocacaoCategoria: colocacaoCategoria ? Number(colocacaoCategoria) : null,
        colocacaoGenero: colocacaoGenero ? Number(colocacaoGenero) : null,
        status,
      };

      await this.prisma.resultado.upsert({
        where: { inscricaoId: inscricao.id },
        update: dadosResultado,
        create: { inscricaoId: inscricao.id, ...dadosResultado },
      });
      processados++;
    }

    return { totalLinhas: dados.length, processados, erros };
  }

  async gerarCertificados(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const pendentes = await this.prisma.inscricao.findMany({
      where: {
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId } },
        resultado: { isNot: null },
        certificado: null,
      },
      select: { id: true },
    });

    if (pendentes.length === 0) {
      return { gerados: 0 };
    }

    await this.prisma.certificado.createMany({
      data: pendentes.map((inscricao) => ({
        inscricaoId: inscricao.id,
        urlPdf: `/uploads/certificados/pendente-${inscricao.id}.pdf`,
      })),
    });

    return { gerados: pendentes.length };
  }

  async buscarParaCheckin(usuarioId: string, eventoId: string, busca?: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    return this.buscarParaCheckinCore(organizador.id, eventoId, busca);
  }

  async buscarParaCheckinComoStaff(
    organizadorId: string,
    eventoId: string,
    busca?: string,
  ) {
    return this.buscarParaCheckinCore(organizadorId, eventoId, busca);
  }

  async listarEventosComoStaff(organizadorId: string) {
    return this.prisma.evento.findMany({
      where: { organizadorId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, nome: true },
    });
  }

  private async buscarParaCheckinCore(
    organizadorId: string,
    eventoId: string,
    busca?: string,
  ) {
    await this.getEventoDoOrganizadorOuFalhar(organizadorId, eventoId);

    if (!busca || busca.trim().length < 2) {
      return [];
    }

    return this.prisma.inscricao.findMany({
      where: {
        categoria: { modalidade: { eventoId } },
        OR: [
          { numeroPeito: { contains: busca, mode: 'insensitive' as const } },
          {
            cliente: {
              pf: {
                OR: [
                  { nomeCompleto: { contains: busca, mode: 'insensitive' as const } },
                  { cpf: { contains: busca } },
                ],
              },
            },
          },
        ],
      },
      select: {
        id: true,
        numeroPeito: true,
        tamanhoCamisa: true,
        status: true,
        kitEntregueEm: true,
        cliente: { select: { pf: { select: { nomeCompleto: true, cpf: true } } } },
        categoria: { select: { nome: true, modalidade: { select: { nome: true } } } },
      },
      orderBy: { dataInscricao: 'asc' },
      take: 20,
    });
  }

  async confirmarEntregaKit(usuarioId: string, eventoId: string, inscricaoId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    return this.confirmarEntregaKitCore(organizador.id, eventoId, inscricaoId);
  }

  async confirmarEntregaKitComoStaff(
    organizadorId: string,
    eventoId: string,
    inscricaoId: string,
  ) {
    await this.getOrganizadorPorIdAprovadoOuFalhar(organizadorId);
    return this.confirmarEntregaKitCore(organizadorId, eventoId, inscricaoId);
  }

  async desfazerEntregaKit(usuarioId: string, eventoId: string, inscricaoId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    return this.desfazerEntregaKitCore(organizador.id, eventoId, inscricaoId);
  }

  async desfazerEntregaKitComoStaff(
    organizadorId: string,
    eventoId: string,
    inscricaoId: string,
  ) {
    await this.getOrganizadorPorIdAprovadoOuFalhar(organizadorId);
    return this.desfazerEntregaKitCore(organizadorId, eventoId, inscricaoId);
  }

  private async confirmarEntregaKitCore(
    organizadorId: string,
    eventoId: string,
    inscricaoId: string,
  ) {
    await this.getEventoDoOrganizadorOuFalhar(organizadorId, eventoId);
    const inscricao = await this.getInscricaoDoEventoOuFalhar(eventoId, inscricaoId);

    if (inscricao.status !== StatusInscricao.CONFIRMADA) {
      throw new BadRequestException(
        'Pagamento pendente — não é possível liberar o kit pra essa inscrição.',
      );
    }

    return this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: { kitEntregueEm: new Date() },
    });
  }

  private async desfazerEntregaKitCore(
    organizadorId: string,
    eventoId: string,
    inscricaoId: string,
  ) {
    await this.getEventoDoOrganizadorOuFalhar(organizadorId, eventoId);
    await this.getInscricaoDoEventoOuFalhar(eventoId, inscricaoId);

    return this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: { kitEntregueEm: null },
    });
  }

  private async getInscricaoDoEventoOuFalhar(eventoId: string, inscricaoId: string) {
    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: { categoria: { include: { modalidade: true } } },
    });

    if (!inscricao || inscricao.categoria.modalidade.eventoId !== eventoId) {
      throw new NotFoundException('Inscrição não encontrada.');
    }

    return inscricao;
  }

  private async autoAtribuirNumerosPeito(eventoId: string) {
    const semNumero = await this.prisma.inscricao.findMany({
      where: {
        categoria: { modalidade: { eventoId } },
        status: StatusInscricao.CONFIRMADA,
        OR: [{ numeroPeito: null }, { numeroPeito: '' }],
      },
      orderBy: { dataInscricao: 'asc' },
    });

    if (semNumero.length === 0) return;

    const comNumero = await this.prisma.inscricao.findMany({
      where: {
        categoria: { modalidade: { eventoId } },
        numeroPeito: { not: null },
      },
      select: { id: true, numeroPeito: true, status: true, kitEntregueEm: true },
    });

    // Quem cancelou ou expirou libera o numero para o proximo inscrito. Se ja
    // retirou o kit, o peito fisico esta com ele: o numero continua preso.
    const liberou = (i: { status: StatusInscricao; kitEntregueEm: Date | null }) =>
      (i.status === StatusInscricao.CANCELADA ||
        i.status === StatusInscricao.EXPIRADA) &&
      !i.kitEntregueEm;
    const novos = proximosNumerosPeito(
      comNumero.map((i) => ({
        numeroPeito: i.numeroPeito,
        ativa: !liberou(i),
      })),
      semNumero.length,
    );

    // O numero reaproveitado sai da inscricao cancelada: se ela for reativada,
    // ganha um numero novo em vez de repetir o de outro atleta.
    const reaproveitados = new Set(novos);
    const deCancelados = comNumero
      .filter((i) => liberou(i))
      .filter((i) => {
        const n = numeroDoPeito(i.numeroPeito);
        return n !== null && reaproveitados.has(n);
      })
      .map((i) => i.id);
    if (deCancelados.length > 0) {
      await this.prisma.inscricao.updateMany({
        where: { id: { in: deCancelados } },
        data: { numeroPeito: null },
      });
    }

    for (const [n, inscricao] of semNumero.entries()) {
      await this.prisma.inscricao.update({
        where: { id: inscricao.id },
        data: { numeroPeito: String(novos[n]) },
      });
    }
  }

  async listarInscritos(usuarioId: string, filtros: FiltrosInscritos) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    if (filtros.eventoId) {
      await this.autoAtribuirNumerosPeito(filtros.eventoId);
    } else {
      const eventos = await this.prisma.evento.findMany({
        where: { organizadorId: organizador.id },
        select: { id: true },
      });
      for (const ev of eventos) {
        await this.autoAtribuirNumerosPeito(ev.id);
      }
    }

    const inscritos = await this.prisma.inscricao.findMany({
      where: this.whereInscritos(organizador.id, filtros),
      include: {
        cliente: {
          include: {
            pf: true,
            pj: true,
            usuario: { select: { email: true } },
          },
        },
        dependente: true,
        categoria: { include: { modalidade: { include: { evento: true } } } },
        lote: true,
        modeloCamisa: true,
        pagamentos: { orderBy: { createdAt: 'desc' } },
        importacao: { select: { siteOrigem: true } },
        comboItem: {
          select: {
            compra: {
              select: {
                comboNome: true,
                opcaoNome: true,
                itens: {
                  select: {
                    inscricao: {
                      select: {
                        id: true,
                        status: true,
                        categoria: {
                          select: {
                            modalidade: {
                              select: { evento: { select: { nome: true } } },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
      orderBy: { dataInscricao: 'desc' },
    });

    // Importado de outro site que o atleta ainda nao assumiu (pelo CPF): esta
    // na conta interna, que nao e de ninguem. No lugar do e-mail dela vai o do
    // atleta trazido na planilha, na tela e nas exportacoes.
    return inscritos.map((i) =>
      i.cliente.usuario.email === EMAIL_CONTA_IMPORTACAO
        ? {
            ...i,
            cliente: { ...i.cliente, usuario: { email: i.atletaEmail ?? '' } },
          }
        : i,
    );
  }

  async atualizarInscricao(
    usuarioId: string,
    inscricaoId: string,
    dto: {
      numeroPeito?: string;
      tamanhoCamisa?: string;
      modeloCamisaId?: string;
      categoriaId?: string;
      status?: StatusInscricao;
      /** Combo: mudar o status so desta prova (false) ou de todas (true). */
      todasDoCombo?: boolean;
    },
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: {
        categoria: {
          include: { modalidade: { include: { evento: true } } },
        },
        dependente: { select: { cpf: true, nomeCompleto: true } },
        cliente: { select: { pf: { select: { cpf: true, nomeCompleto: true } } } },
        comboItem: { select: { compraId: true } },
      },
    });

    if (
      !inscricao ||
      inscricao.categoria.modalidade.evento.organizadorId !== organizador.id
    ) {
      throw new NotFoundException(
        'Inscrição não encontrada ou sem permissão.',
      );
    }

    if (
      dto.tamanhoCamisa !== undefined &&
      !inscricao.categoria.modalidade.evento.possuiCamisa
    ) {
      throw new BadRequestException(
        'Este evento não entrega camisa, então não há tamanho para definir.',
      );
    }

    // Categoria e modelo vinham sem conferencia: dava para mover a inscricao
    // para a categoria de outro evento (ate de outro organizador).
    const eventoId = inscricao.categoria.modalidade.eventoId;
    if (dto.categoriaId !== undefined && dto.categoriaId !== inscricao.categoriaId) {
      const categoriaDestino = await this.prisma.categoria.findFirst({
        where: { id: dto.categoriaId, modalidade: { eventoId } },
        select: { id: true },
      });
      if (!categoriaDestino) {
        throw new BadRequestException('A categoria escolhida não pertence a este evento.');
      }
    }
    if (dto.modeloCamisaId) {
      const modeloDestino = await this.prisma.modeloCamisa.findFirst({
        where: { id: dto.modeloCamisaId, eventoId },
        select: { id: true },
      });
      if (!modeloDestino) {
        throw new BadRequestException('O modelo de camisa escolhido não pertence a este evento.');
      }
    }

    const mudouStatus = dto.status !== undefined && dto.status !== inscricao.status;
    if (mudouStatus && dto.status === StatusInscricao.CONFIRMADA) {
      await this.garantirAtletaNaoConfirmado(inscricao, eventoId);
    }

    const outrasDoCombo = mudouStatus
      ? await this.outrasDoComboParaStatus(
          inscricao,
          inscricaoId,
          dto.status!,
          dto.todasDoCombo,
        )
      : [];

    const atualizarEsta = this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: {
        ...(dto.numeroPeito !== undefined ? { numeroPeito: dto.numeroPeito } : {}),
        ...(dto.tamanhoCamisa !== undefined ? { tamanhoCamisa: dto.tamanhoCamisa } : {}),
        ...(dto.modeloCamisaId !== undefined ? { modeloCamisaId: dto.modeloCamisaId || null } : {}),
        ...(dto.categoriaId !== undefined ? { categoriaId: dto.categoriaId } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
      },
      include: {
        cliente: {
          include: {
            pf: true,
            pj: true,
            usuario: { select: { email: true } },
          },
        },
        categoria: { include: { modalidade: { include: { evento: true } } } },
        lote: true,
        modeloCamisa: true,
      },
    });
    const res = outrasDoCombo.length
      ? (
          await this.prisma.$transaction([
            atualizarEsta,
            this.prisma.inscricao.updateMany({
              where: { id: { in: outrasDoCombo } },
              data: { status: dto.status },
            }),
          ])
        )[0]
      : await atualizarEsta;

    if (mudouStatus) {
      const atleta =
        inscricao.atletaNome ??
        inscricao.dependente?.nomeCompleto ??
        inscricao.cliente?.pf?.nomeCompleto ??
        'atleta';
      this.auditLogService.log({
        categoria: CategoriaAuditLog.OPERACIONAL,
        nivel: NivelAuditLog.INFO,
        mensagem: `Organizador mudou o status da inscrição de ${atleta}: ${inscricao.status} → ${dto.status}`,
        detalhes: {
          inscricaoId,
          eventoId,
          organizadorId: organizador.id,
          numeroPeito: inscricao.numeroPeito,
          statusAnterior: inscricao.status,
          statusNovo: dto.status,
          ...(outrasDoCombo.length ? { outrasDoCombo } : {}),
        },
        usuarioId,
      });
    }

    if (res.categoria?.modalidade?.eventoId) {
      await this.autoAtribuirNumerosPeito(res.categoria.modalidade.eventoId);
    }

    return res;
  }

  /**
   * Mudar o status de uma etapa do combo: o organizador precisa dizer se vale so
   * para ela ou para todas. Confirmar e sempre em todas, porque o pagamento e um
   * so; cancelar uma depois de pago e com ele.
   */
  private async outrasDoComboParaStatus(
    inscricao: { comboItem?: { compraId: string } | null },
    inscricaoId: string,
    status: StatusInscricao,
    todas?: boolean,
  ): Promise<string[]> {
    if (!inscricao.comboItem) return [];
    const outras = await this.prisma.inscricao.findMany({
      where: {
        id: { not: inscricaoId },
        // Confirmar leva junto so as provas que esperam o pagamento. Uma
        // cancelada (talvez estornada) ou expirada voltaria a ocupar vaga sem
        // ninguem conferir: reativar e coisa de fazer nela, uma por uma.
        // Cancelar leva todas as que ainda nao estao canceladas. Qualquer outra
        // mudanca deixa de fora as canceladas e expiradas, pelo mesmo motivo.
        status:
          status === StatusInscricao.CONFIRMADA
            ? StatusInscricao.PENDENTE_PAGAMENTO
            : status === StatusInscricao.CANCELADA
              ? { not: status }
              : {
                  notIn: [
                    status,
                    StatusInscricao.CANCELADA,
                    StatusInscricao.EXPIRADA,
                  ],
                },
        comboItem: { compraId: inscricao.comboItem.compraId },
      },
      include: {
        dependente: { select: { cpf: true } },
        cliente: { select: { pf: { select: { cpf: true } } } },
        categoria: { select: { modalidade: { select: { eventoId: true } } } },
      },
    });
    if (outras.length === 0) return [];

    if (todas === undefined) {
      throw new BadRequestException(
        'Esta inscrição faz parte de um combo. Escolha se a mudança vale só para esta prova ou para todas.',
      );
    }
    if (!todas) {
      // Uma prova pendente ao lado de outra ja resolvida nunca mais seria paga.
      if (outras.some((o) => o.status === StatusInscricao.PENDENTE_PAGAMENTO)) {
        throw new BadRequestException(
          'Este combo ainda não foi pago. Mude todas as provas juntas.',
        );
      }
      return [];
    }
    if (status === StatusInscricao.CONFIRMADA) {
      for (const o of outras) {
        await this.garantirAtletaNaoConfirmado(
          o,
          o.categoria.modalidade.eventoId,
        );
      }
    }
    return outras.map((o) => o.id);
  }

  /**
   * Confirmar a mao uma tentativa nao paga de quem ja pagou por outra deixava o
   * mesmo CPF duas vezes na lista de largada. Mesma regra de "quem corre" do
   * checkout: o CPF do comprador so vale se a inscricao nao diz quem e o atleta.
   */
  private async garantirAtletaNaoConfirmado(
    inscricao: {
      id: string;
      atletaCpf: string | null;
      dependenteId: string | null;
      dependente: { cpf: string } | null;
      cliente: { pf: { cpf: string } | null };
    },
    eventoId: string,
  ) {
    const cpf = (
      inscricao.atletaCpf ||
      inscricao.dependente?.cpf ||
      (inscricao.dependenteId ? null : inscricao.cliente?.pf?.cpf) ||
      ''
    ).replace(/\D/g, '');
    // Importada sem CPF: nao ha como comparar.
    if (!cpf) return;

    // Cadastros antigos podem ter o CPF com pontuacao.
    const cpfs = [cpf, cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')];
    const outra = await this.prisma.inscricao.findFirst({
      where: {
        id: { not: inscricao.id },
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId } },
        OR: [
          { atletaCpf: { in: cpfs } },
          { dependente: { cpf: { in: cpfs } } },
          {
            atletaCpf: null,
            dependenteId: null,
            cliente: { pf: { cpf: { in: cpfs } } },
          },
        ],
      },
      select: { numeroPeito: true },
    });
    if (outra) {
      throw new ConflictException(
        `Este atleta já tem ${
          outra.numeroPeito ? `a inscrição nº ${outra.numeroPeito}` : 'outra inscrição'
        } confirmada neste evento. Esta é uma tentativa repetida: não confirme, para o CPF não sair duas vezes na lista.`,
      );
    }
  }

  /**
   * Organizador confere o documento de quem levou o desconto do idoso. A
   * inscricao nao muda de status em nenhum dos casos: recusar so registra o
   * motivo e avisa o comprador por e-mail para procurar o organizador —
   * cobrar a diferenca ou tirar da prova e decisao dele, feita a mao.
   */
  async conferirDocumentoIdoso(
    usuarioId: string,
    inscricaoId: string,
    decisao: 'APROVADO' | 'REJEITADO',
    motivo?: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: {
        cliente: {
          include: { pf: true, usuario: { select: { email: true } } },
        },
        dependente: true,
        categoria: {
          include: {
            modalidade: {
              include: {
                evento: {
                  include: {
                    organizador: {
                      include: {
                        cliente: {
                          include: {
                            pf: true,
                            pj: true,
                            usuario: { select: { email: true } },
                          },
                        },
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

    if (
      !inscricao ||
      inscricao.categoria.modalidade.evento.organizadorId !== organizador.id
    ) {
      throw new NotFoundException(
        'Inscrição não encontrada ou sem permissão.',
      );
    }

    if (!inscricao.documentoIdosoUrl) {
      throw new BadRequestException(
        'Esta inscrição não tem documento de desconto (idoso ou PCD) para conferir.',
      );
    }

    const motivoLimpo = (motivo || '').trim();
    if (decisao === 'REJEITADO' && !motivoLimpo) {
      throw new BadRequestException(
        'Informe o motivo da recusa: ele vai no e-mail para o atleta.',
      );
    }

    const atualizada = await this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: {
        documentoIdosoStatus:
          decisao === 'APROVADO'
            ? StatusDocumentoIdoso.APROVADO
            : StatusDocumentoIdoso.REJEITADO,
        documentoIdosoMotivo: decisao === 'REJEITADO' ? motivoLimpo : null,
        documentoIdosoRevisadoEm: new Date(),
      },
    });

    if (decisao === 'REJEITADO') {
      const evento = inscricao.categoria.modalidade.evento;
      const contaOrg = evento.organizador?.cliente;
      const nomeAtleta =
        inscricao.dependente?.nomeCompleto ||
        inscricao.atletaNome ||
        inscricao.cliente.pf?.nomeCompleto ||
        'Atleta';
      // O e-mail nunca derruba a conferencia: se falhar, fica registrado e o
      // organizador ainda pode ligar para o atleta.
      try {
        await this.emailService.enviarDocumentoIdosoRecusado({
          emailComprador: inscricao.cliente.usuario.email,
          nomeComprador: inscricao.cliente.pf?.nomeCompleto || 'Atleta',
          nomeAtleta,
          nomeEvento: evento.nome,
          motivo: motivoLimpo,
          nomeOrganizador:
            contaOrg?.pj?.nomeFantasia ||
            contaOrg?.pj?.razaoSocial ||
            contaOrg?.pf?.nomeCompleto ||
            'Organizador do evento',
          emailOrganizador: contaOrg?.usuario?.email || null,
          telefoneOrganizador:
            contaOrg?.pj?.celularComercial || contaOrg?.pf?.celular || null,
          pcd: inscricao.descontoPcd,
        });
      } catch (err) {
        this.auditLogService.log({
          categoria: CategoriaAuditLog.OPERACIONAL,
          nivel: NivelAuditLog.ERROR,
          mensagem: 'Falha ao enviar e-mail de documento do idoso recusado',
          detalhes: { inscricaoId, erro: String(err) },
          usuarioId,
        });
      }
    }

    return atualizada;
  }

  async exportarInscritosXlsx(
    usuarioId: string,
    filtros: FiltrosInscritos,
  ): Promise<Buffer> {
    const inscritos = await this.listarInscritos(usuarioId, filtros);

    const statusLabel: Record<string, string> = {
      PENDENTE_PAGAMENTO: 'Pagamento pendente',
      CONFIRMADA: 'Confirmada',
      CANCELADA: 'Cancelada',
      EXPIRADA: 'Expirada',
    };

    const workbook = new ExcelJS.Workbook();
    const planilha = workbook.addWorksheet('Inscritos');

    planilha.columns = [
      { header: 'Nome do Atleta', key: 'nome', width: 28 },
      { header: 'CPF do Atleta', key: 'cpf', width: 16 },
      { header: 'Comprador / Titular', key: 'comprador', width: 26 },
      { header: 'E-mail Comprador', key: 'email', width: 28 },
      { header: 'Celular', key: 'celular', width: 16 },
      { header: 'Evento', key: 'evento', width: 24 },
      { header: 'Modalidade', key: 'modalidade', width: 18 },
      { header: 'Categoria', key: 'categoria', width: 16 },
      { header: 'Equipe', key: 'equipe', width: 20 },
      { header: 'Numero do peito', key: 'numeroPeito', width: 15 },
      { header: 'Modelo da camisa', key: 'modeloCamisa', width: 22 },
      { header: 'Tamanho da camisa', key: 'tamanhoCamisa', width: 15 },
      { header: 'Status', key: 'status', width: 18 },
      { header: 'Desconto idoso/PCD', key: 'descontoIdoso', width: 28 },
      { header: 'Data da inscricao', key: 'dataInscricao', width: 20 },
      // So aparece para quem vende combo; as outras planilhas nao mudam.
      ...(inscritos.some((i) => i.comboItem)
        ? [{ header: 'Combo', key: 'combo', width: 26 }]
        : []),
    ];

    const documentoIdosoLabel: Record<string, string> = {
      PENDENTE: 'Documento a conferir',
      APROVADO: 'Idade confirmada',
      REJEITADO: 'Idade nao confirmada',
    };
    const documentoPcdLabel: Record<string, string> = {
      PENDENTE: 'Documento a conferir',
      APROVADO: 'PCD confirmado',
      REJEITADO: 'PCD nao confirmado',
    };

    planilha.getRow(1).font = { bold: true };
    planilha.getRow(1).alignment = { vertical: 'middle' };
    planilha.views = [{ state: 'frozen', ySplit: 1 }];

    for (const inscricao of inscritos) {
      const nomeAtleta =
        inscricao.dependente?.nomeCompleto ??
        inscricao.atletaNome ??
        inscricao.cliente.pf?.nomeCompleto ??
        inscricao.cliente.pj?.razaoSocial ??
        '';
      const cpfAtleta =
        inscricao.dependente?.cpf ??
        inscricao.atletaCpf ??
        inscricao.cliente.pf?.cpf ??
        '';
      const comprador =
        inscricao.cliente.pf?.nomeCompleto ||
        (inscricao.importacao
          ? `Importado (${inscricao.importacao.siteOrigem})`
          : inscricao.cliente.usuario.email);

      const semCamisa =
        inscricao.categoria.modalidade.evento.camisaOpcional &&
        !inscricao.incluiCamisa;

      const modeloCamisa = semCamisa
        ? 'Sem camisa'
        : (inscricao.modeloCamisa?.nome ?? (inscricao.categoria.modalidade.evento.possuiCamisa ? 'Padrão' : 'Sem camisa'));

      const tamanhoCamisa = semCamisa
        ? 'Sem camisa'
        : (inscricao.tamanhoCamisa ?? '');

      const linha = planilha.addRow({
        nome: nomeAtleta,
        cpf: this.formatarCpfParaExport(cpfAtleta),
        comprador,
        email: inscricao.cliente.usuario.email,
        celular: inscricao.cliente.pf?.celular ?? '',
        evento: inscricao.categoria.modalidade.evento.nome,
        modalidade: inscricao.categoria.modalidade.nome,
        categoria: inscricao.categoria.nome,
        equipe: inscricao.equipe ?? '',
        numeroPeito: inscricao.numeroPeito ?? '',
        modeloCamisa,
        tamanhoCamisa,
        status: statusLabel[inscricao.status] ?? inscricao.status,
        descontoIdoso: inscricao.documentoIdosoUrl
          ? inscricao.descontoPcd
            ? `PCD: ${documentoPcdLabel[inscricao.documentoIdosoStatus ?? 'PENDENTE']}`
            : documentoIdosoLabel[inscricao.documentoIdosoStatus ?? 'PENDENTE']
          : '',
        dataInscricao: inscricao.dataInscricao.toLocaleString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
        }),
        combo: inscricao.comboItem
          ? `${inscricao.comboItem.compra.comboNome} · ${inscricao.comboItem.compra.opcaoNome}`
          : '',
      });

      // Trava a coluna do CPF como texto — mesmo sem pontuação, o Excel nunca
      // tenta interpretar como número (evita a notação científica 8,25E+10).
      linha.getCell('cpf').numFmt = '@';
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  /**
   * Planilha no padrao da equipe de cronometragem: mesmas colunas, na mesma
   * ordem, uma linha por atleta confirmado, ordenado pelo numero de peito. O chip
   * sai com o mesmo numero do peito, como no modelo que eles mandaram. Sai em
   * Excel ou em CSV, conforme o organizador escolher no download.
   */
  async exportarInscritosCronometragem(
    usuarioId: string,
    filtros: FiltrosInscritos,
    arquivo: 'xlsx' | 'csv' = 'xlsx',
  ): Promise<Buffer> {
    const inscritos = (await this.listarInscritos(usuarioId, filtros))
      .filter((i) => i.status === StatusInscricao.CONFIRMADA)
      .sort((a, b) => {
        const peitoA = a.numeroPeito ? Number(a.numeroPeito) : Infinity;
        const peitoB = b.numeroPeito ? Number(b.numeroPeito) : Infinity;
        return peitoA - peitoB;
      });

    // O municipio vem do endereco de quem comprou: dependente nao tem
    // endereco proprio.
    const enderecos = await this.prisma.endereco.findMany({
      where: { clienteId: { in: [...new Set(inscritos.map((i) => i.clienteId))] } },
      select: { clienteId: true, cidade: true },
    });
    const cidadePorCliente = new Map<string, string>();
    for (const e of enderecos) {
      if (!cidadePorCliente.has(e.clienteId)) cidadePorCliente.set(e.clienteId, e.cidade);
    }

    const formatarData = (data: Date | null | undefined) =>
      data
        ? data.toLocaleDateString('pt-BR', {
            timeZone: 'UTC',
            day: '2-digit',
            month: '2-digit',
            year: 'numeric',
          })
        : '-';
    const sexo: Record<string, string> = { MASCULINO: 'M', FEMININO: 'F' };

    const workbook = new ExcelJS.Workbook();
    const planilha = workbook.addWorksheet('Inscritos');
    planilha.columns = [
      { header: 'Numero', key: 'numero', width: 9 },
      { header: 'Chip', key: 'chip', width: 9 },
      { header: 'Nome', key: 'nome', width: 30 },
      { header: 'E-mail', key: 'email', width: 28 },
      { header: 'Telefone', key: 'telefone', width: 14 },
      { header: 'Modalidade', key: 'modalidade', width: 12 },
      { header: 'Categoria', key: 'categoria', width: 28 },
      { header: 'Nascimento', key: 'nascimento', width: 12 },
      { header: 'Sexo', key: 'sexo', width: 6 },
      { header: 'Equipe', key: 'equipe', width: 18 },
      { header: 'Documento', key: 'documento', width: 16 },
      { header: 'Camiseta', key: 'camiseta', width: 10 },
      { header: 'Kit', key: 'kit', width: 10 },
      { header: 'Municipio', key: 'municipio', width: 20 },
    ];
    planilha.getRow(1).font = { bold: true };
    planilha.views = [{ state: 'frozen', ySplit: 1 }];

    for (const inscricao of inscritos) {
      const pf = inscricao.cliente.pf;
      const dependente = inscricao.dependente;
      const modalidade = inscricao.categoria.modalidade;
      const evento = modalidade.evento;

      const nome =
        dependente?.nomeCompleto ??
        inscricao.atletaNome ??
        pf?.nomeCompleto ??
        inscricao.cliente.pj?.razaoSocial ??
        '';
      const cpf = dependente?.cpf ?? inscricao.atletaCpf ?? pf?.cpf ?? '';
      const nascimento =
        dependente?.dataNascimento ??
        inscricao.atletaDataNascimento ??
        pf?.dataNascimento;
      const genero = dependente?.genero ?? inscricao.atletaGenero ?? pf?.genero;
      const telefone = (dependente?.celular || pf?.celular || '').replace(/\D/g, '');

      const semCamisa =
        !evento.possuiCamisa || (evento.camisaOpcional && !inscricao.incluiCamisa);

      const kit = inscricao.isFuncionario
        ? 'Empresa'
        : inscricao.isServidorPublico
          ? 'Público'
          : 'Geral';

      const numero = inscricao.numeroPeito ?? '';

      const linha = planilha.addRow({
        numero,
        chip: numero,
        nome,
        email: inscricao.cliente.usuario.email,
        telefone,
        modalidade:
          modalidade.distanciaKm != null
            ? `${Number(modalidade.distanciaKm).toFixed(1)}Km`
            : modalidade.nome,
        categoria: inscricao.categoria.nome,
        nascimento: formatarData(nascimento),
        sexo: (genero && sexo[genero]) || '-',
        equipe: inscricao.equipe || '-',
        documento: this.formatarCpfParaExport(cpf),
        camiseta: semCamisa ? '-' : inscricao.tamanhoCamisa || '-',
        kit,
        municipio: cidadePorCliente.get(inscricao.clienteId) ?? '',
      });

      // Texto puro: o Excel nao vira telefone em 8,9E+10 nem a data em numero.
      for (const coluna of ['telefone', 'nascimento', 'documento']) {
        linha.getCell(coluna).numFmt = '@';
      }
    }

    if (arquivo === 'csv') {
      // Mesmo conteudo da planilha, separado por virgula como no modelo deles.
      const celula = (valor: string) =>
        /[",\r\n]/.test(valor) ? `"${valor.replace(/"/g, '""')}"` : valor;
      const linhas: string[] = [];
      planilha.eachRow((row) => {
        linhas.push(
          Array.from({ length: planilha.columnCount }, (_, i) =>
            celula(String(row.getCell(i + 1).value ?? '')),
          ).join(','),
        );
      });
      // BOM para o Excel abrir os acentos certos.
      return Buffer.from('﻿' + linhas.join('\r\n') + '\r\n', 'utf8');
    }

    const buffer = await workbook.xlsx.writeBuffer();
    return Buffer.from(buffer);
  }

  private formatarCpfParaExport(cpf: string): string {
    const digitos = cpf.replace(/\D/g, '');
    if (digitos.length !== 11) return cpf;
    return digitos.replace(/(\d{3})(\d{3})(\d{3})(\d{2})/, '$1.$2.$3-$4');
  }

  async exportarInscritosPdf(
    usuarioId: string,
    filtros: FiltrosInscritos,
  ): Promise<Buffer> {
    const inscritos = await this.listarInscritos(usuarioId, filtros);

    // Lista de largada: ordena por percurso e depois por número de peito,
    // que é a ordem que faz sentido pra conferir na hora do check-in/prova.
    const ordenados = [...inscritos].sort((a, b) => {
      const modA = a.categoria.modalidade.nome;
      const modB = b.categoria.modalidade.nome;
      if (modA !== modB) return modA.localeCompare(modB, 'pt-BR');
      const peitoA = a.numeroPeito ? Number(a.numeroPeito) : Infinity;
      const peitoB = b.numeroPeito ? Number(b.numeroPeito) : Infinity;
      return peitoA - peitoB;
    });

    const nomeEvento =
      ordenados[0]?.categoria.modalidade.evento.nome || 'Lista de Inscritos';

    const colunas = [
      { titulo: 'Nº', largura: 32 },
      { titulo: 'Nome do Atleta', largura: 165 },
      { titulo: 'CPF', largura: 85 },
      { titulo: 'Modalidade', largura: 85 },
      { titulo: 'Categoria', largura: 78 },
      { titulo: 'Camisa', largura: 48 },
    ];
    const margem = 40;
    const larguraTabela = colunas.reduce((acc, c) => acc + c.largura, 0);
    const alturaLinha = 20;

    const doc = new PDFDocument({ size: 'A4', margin: margem });
    const chunks: Buffer[] = [];
    doc.on('data', (chunk) => chunks.push(chunk));
    const fimPromise = new Promise<Buffer>((resolve) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
    });

    const desenharCabecalhoTabela = (y: number) => {
      doc.rect(margem, y, larguraTabela, alturaLinha).fill('#0f172a');
      doc.fillColor('#ffffff').font('Helvetica-Bold').fontSize(9);
      let x = margem;
      for (const col of colunas) {
        doc.text(col.titulo, x + 4, y + 6, { width: col.largura - 8, ellipsis: true });
        x += col.largura;
      }
      doc.fillColor('#000000').font('Helvetica');
      return y + alturaLinha;
    };

    doc.font('Helvetica-Bold').fontSize(16).text(nomeEvento, margem, margem);
    doc
      .font('Helvetica')
      .fontSize(9)
      .fillColor('#64748b')
      .text(
        `Lista de largada — gerada em ${new Date().toLocaleString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
        })} — ${ordenados.length} inscrito(s)`,
        margem,
        margem + 22,
      );
    doc.fillColor('#000000');

    let y = margem + 50;
    y = desenharCabecalhoTabela(y);

    const alturaUtil = doc.page.height - margem;

    ordenados.forEach((inscricao, indice) => {
      if (y + alturaLinha > alturaUtil) {
        doc.addPage();
        y = margem;
        y = desenharCabecalhoTabela(y);
      }

      if (indice % 2 === 1) {
        doc.rect(margem, y, larguraTabela, alturaLinha).fill('#f8fafc');
        doc.fillColor('#000000');
      }

      const nomeAtleta =
        inscricao.dependente?.nomeCompleto ??
        inscricao.atletaNome ??
        inscricao.cliente.pf?.nomeCompleto ??
        inscricao.cliente.pj?.razaoSocial ??
        '';
      const cpfAtleta =
        inscricao.dependente?.cpf ??
        inscricao.atletaCpf ??
        inscricao.cliente.pf?.cpf ??
        '';

      const valores = [
        inscricao.numeroPeito ?? '—',
        nomeAtleta,
        this.formatarCpfParaExport(cpfAtleta),
        inscricao.categoria.modalidade.nome,
        inscricao.categoria.nome,
        inscricao.tamanhoCamisa ?? '—',
      ];

      doc.fontSize(8.5);
      let x = margem;
      valores.forEach((valor, i) => {
        doc.text(String(valor), x + 4, y + 6, {
          width: colunas[i].largura - 8,
          ellipsis: true,
        });
        x += colunas[i].largura;
      });

      y += alturaLinha;
    });

    doc.end();
    return fimPromise;
  }

  private whereInscritos(organizadorId: string, filtros: FiltrosInscritos) {
    const statusValido =
      filtros.status &&
      Object.values(StatusInscricao).includes(
        filtros.status as StatusInscricao,
      )
        ? (filtros.status as StatusInscricao)
        : undefined;

    const busca = filtros.busca?.trim();

    const documentoIdoso =
      filtros.documentoIdoso &&
      Object.values(StatusDocumentoIdoso).includes(
        filtros.documentoIdoso as StatusDocumentoIdoso,
      )
        ? (filtros.documentoIdoso as StatusDocumentoIdoso)
        : undefined;

    return {
      categoria: {
        modalidade: {
          evento: {
            organizadorId,
            ...(filtros.eventoId ? { id: filtros.eventoId } : {}),
          },
        },
      },
      ...(documentoIdoso ? { documentoIdosoStatus: documentoIdoso } : {}),
      status: statusValido
        ? statusValido
        : // Sem filtro a lista e de quem pagou. ATIVAS (confirmadas +
          // pendentes) serve ao modal que separa os dois na tela.
          filtros.status === 'ATIVAS'
          ? { notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA] }
          : StatusInscricao.CONFIRMADA,
      ...(busca
        ? {
            OR: [
              { numeroPeito: { contains: busca, mode: 'insensitive' as const } },
              { atletaNome: { contains: busca, mode: 'insensitive' as const } },
              { atletaCpf: { contains: busca } },
              { dependente: { nomeCompleto: { contains: busca, mode: 'insensitive' as const } } },
              { dependente: { cpf: { contains: busca } } },
              {
                cliente: {
                  pf: {
                    OR: [
                      { nomeCompleto: { contains: busca, mode: 'insensitive' as const } },
                      { cpf: { contains: busca } },
                    ],
                  },
                },
              },
            ],
          }
        : {}),
    };
  }

  async criarModalidade(
    usuarioId: string,
    eventoId: string,
    dto: CreateModalidadeDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const { valor, ...modalidadeData } = dto;
    const modalidade = await this.prisma.modalidade.create({ data: { ...modalidadeData, eventoId } });

    // Auto-cria categoria padrão Geral
    await this.prisma.categoria.create({
      data: {
        modalidadeId: modalidade.id,
        nome: 'Geral',
        genero: 'LIVRE',
        pcd: false,
      },
    });

    // Se o evento não possui nenhum lote ainda, auto-cria o "1º Lote"
    const lotes = await this.prisma.lote.findMany({ where: { eventoId, somenteImportacao: false }, orderBy: { createdAt: 'asc' } });
    let lotePrincipal = lotes[0];
    if (!lotePrincipal) {
      const evento = await this.prisma.evento.findUnique({ where: { id: eventoId } });
      const agora = new Date();
      const fim = evento?.dataFim || new Date(agora.getTime() + 60 * 24 * 60 * 60 * 1000);
      lotePrincipal = await this.prisma.lote.create({
        data: {
          eventoId,
          nome: '1º Lote',
          inicioVenda: agora,
          fimVenda: fim,
        },
      });
    }

    // Se veio um valor, salva no lote principal
    if (valor !== undefined && valor !== null && lotePrincipal) {
      await this.prisma.loteModalidadePreco.upsert({
        where: { loteId_modalidadeId: { loteId: lotePrincipal.id, modalidadeId: modalidade.id } },
        update: { valor },
        create: { loteId: lotePrincipal.id, modalidadeId: modalidade.id, valor },
      });
    }

    return modalidade;
  }

  async atualizarModalidade(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
    dto: UpdateModalidadeDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);

    const { valor, ...modalidadeData } = dto;

    if (valor !== undefined && valor !== null) {
      const lotes = await this.prisma.lote.findMany({ where: { eventoId, somenteImportacao: false }, orderBy: { createdAt: 'asc' } });
      let lotePrincipal = lotes[0];
      if (!lotePrincipal) {
        const evento = await this.prisma.evento.findUnique({ where: { id: eventoId } });
        const agora = new Date();
        const fim = evento?.dataFim || new Date(agora.getTime() + 60 * 24 * 60 * 60 * 1000);
        lotePrincipal = await this.prisma.lote.create({
          data: {
            eventoId,
            nome: '1º Lote',
            inicioVenda: agora,
            fimVenda: fim,
          },
        });
      }

      if (lotePrincipal) {
        await this.prisma.loteModalidadePreco.upsert({
          where: { loteId_modalidadeId: { loteId: lotePrincipal.id, modalidadeId } },
          update: { valor },
          create: { loteId: lotePrincipal.id, modalidadeId, valor },
        });
      }
    }

    return this.prisma.modalidade.update({
      where: { id: modalidadeId },
      data: modalidadeData,
    });
  }

  /**
   * Troca um arquivo da modalidade (mapa estatico ou GPX), apagando o anterior.
   *
   * O campo vem por parametro porque os dois arquivos vivem na mesma pasta e
   * seguem o mesmo ciclo: sem isso, subir um GPX apagaria o mapa do disco.
   */
  async atualizarMidiaModalidade(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
    campo: 'mapaPercursoUrl' | 'gpxUrl',
    caminhoRelativo: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    const modalidade = await this.getModalidadeDoEventoOuFalhar(
      eventoId,
      modalidadeId,
    );

    const anterior = modalidade[campo];
    if (anterior?.startsWith('/uploads/')) {
      unlink(join(process.cwd(), anterior)).catch(() => undefined);
    }

    return this.prisma.modalidade.update({
      where: { id: modalidadeId },
      data: { [campo]: caminhoRelativo },
    });
  }

  async removerModalidade(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);

    // O banco apagaria a distancia de dentro do combo sem avisar, e a opcao
    // sumiria da venda. Quem decide e o organizador, no combo.
    const emCombo = await this.prisma.comboOpcaoEtapa.findMany({
      where: { modalidadeId },
      select: { opcao: { select: { combo: { select: { nome: true } } } } },
    });
    if (emCombo.length > 0) {
      const nomes = [...new Set(emCombo.map((c) => c.opcao.combo.nome))];
      throw new BadRequestException(
        `Esta distância está no combo ${nomes.map((n) => `"${n}"`).join(', ')}. Tire a distância do combo antes de removê-la.`,
      );
    }

    // Tudo ou nada: com inscricao na modalidade a exclusao falha, e antes os
    // precos ja tinham sido apagados — a modalidade seguia no ar sem preco.
    try {
      const [, , removida] = await this.prisma.$transaction([
        this.prisma.loteModalidadePreco.deleteMany({ where: { modalidadeId } }),
        this.prisma.categoria.deleteMany({ where: { modalidadeId } }),
        this.prisma.modalidade.delete({ where: { id: modalidadeId } }),
      ]);
      return removida;
    } catch (error) {
      throw this.tratarErroDeVinculo(
        error,
        'Não é possível remover: já existe inscrição vinculada a essa modalidade.',
      );
    }
  }

  async criarCategoria(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
    dto: CreateCategoriaDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);

    return this.prisma.categoria.create({ data: { ...dto, modalidadeId } });
  }

  async atualizarCategoria(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
    categoriaId: string,
    dto: UpdateCategoriaDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);
    await this.getCategoriaDaModalidadeOuFalhar(modalidadeId, categoriaId);

    return this.prisma.categoria.update({
      where: { id: categoriaId },
      data: dto,
    });
  }

  async removerCategoria(
    usuarioId: string,
    eventoId: string,
    modalidadeId: string,
    categoriaId: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);
    await this.getCategoriaDaModalidadeOuFalhar(modalidadeId, categoriaId);

    try {
      return await this.prisma.categoria.delete({ where: { id: categoriaId } });
    } catch (error) {
      throw this.tratarErroDeVinculo(
        error,
        'Não é possível remover: já existe inscrição vinculada a essa categoria.',
      );
    }
  }

  async migrarInscricoesCategoria(
    usuarioId: string,
    eventoId: string,
    origemCategoriaId: string,
    destinoCategoriaId: string,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const origem = await this.prisma.categoria.findUnique({
      where: { id: origemCategoriaId },
      include: { modalidade: true },
    });
    if (!origem || origem.modalidade.eventoId !== eventoId) {
      throw new NotFoundException('Categoria de origem não encontrada neste evento.');
    }

    const destino = await this.prisma.categoria.findUnique({
      where: { id: destinoCategoriaId },
      include: { modalidade: true },
    });
    if (!destino || destino.modalidade.eventoId !== eventoId) {
      throw new NotFoundException('Categoria de destino não encontrada neste evento.');
    }

    const { count } = await this.prisma.inscricao.updateMany({
      where: { categoriaId: origemCategoriaId },
      data: { categoriaId: destinoCategoriaId },
    });

    return {
      migrados: count,
      mensagem: `${count} participante(s) migrado(s) com sucesso de "${origem.nome}" para "${destino.nome}".`,
    };
  }

  async criarLote(usuarioId: string, eventoId: string, dto: CreateLoteDto) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    this.validarPeriodo(dto.inicioVenda, dto.fimVenda);

    return this.prisma.lote.create({
      data: {
        ...dto,
        eventoId,
        inicioVenda: new Date(dto.inicioVenda),
        fimVenda: new Date(dto.fimVenda),
      },
    });
  }

  async atualizarLote(
    usuarioId: string,
    eventoId: string,
    loteId: string,
    dto: UpdateLoteDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    const lote = await this.getLoteDoEventoOuFalhar(eventoId, loteId);

    this.validarPeriodo(
      dto.inicioVenda ?? lote.inicioVenda.toISOString(),
      dto.fimVenda ?? lote.fimVenda.toISOString(),
    );

    return this.prisma.lote.update({
      where: { id: loteId },
      data: {
        ...dto,
        ...(dto.inicioVenda ? { inicioVenda: new Date(dto.inicioVenda) } : {}),
        ...(dto.fimVenda ? { fimVenda: new Date(dto.fimVenda) } : {}),
      },
    });
  }

  async removerLote(usuarioId: string, eventoId: string, loteId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getLoteDoEventoOuFalhar(eventoId, loteId);

    // Os dois juntos: antes os precos saiam primeiro e, se o lote tinha
    // inscricao, a exclusao do lote falhava mas os precos ja tinham ido — o lote
    // ficava sem preco e ninguem mais conseguia comprar.
    try {
      const [, removido] = await this.prisma.$transaction([
        this.prisma.loteModalidadePreco.deleteMany({ where: { loteId } }),
        this.prisma.lote.delete({ where: { id: loteId } }),
      ]);
      return removido;
    } catch (error) {
      throw this.tratarErroDeVinculo(
        error,
        'Não é possível remover: já existe inscrição vinculada a esse lote.',
      );
    }
  }

  async listarCupons(usuarioId: string, eventoId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    return this.prisma.cupom.findMany({
      where: { eventoId },
      orderBy: { createdAt: 'desc' },
    });
  }

  async criarCupom(usuarioId: string, eventoId: string, dto: CreateCupomDto) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    // Sem limite de cupons: o organizador cria a vontade. O controle da
    // plataforma e o bloqueio de cupom pelo admin (Cupom.ativo).
    try {
      return await this.prisma.cupom.create({
        data: {
          eventoId,
          codigo: dto.codigo.toUpperCase(),
          percentualDesconto: dto.percentualDesconto,
          quantidadeMaxima: dto.quantidadeMaxima,
          ...(dto.validoAte ? { validoAte: new Date(dto.validoAte) } : {}),
        },
      });
    } catch (error) {
      throw this.tratarErroDeUnicidade(
        error,
        'Já existe um cupom com esse código nesse evento.',
      );
    }
  }

  async removerCupom(usuarioId: string, eventoId: string, cupomId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);

    const cupom = await this.prisma.cupom.findUnique({ where: { id: cupomId } });
    if (!cupom || cupom.eventoId !== eventoId) {
      throw new NotFoundException('Cupom não encontrado.');
    }
    // Sem isso o organizador apagava o cupom bloqueado e criava de novo o
    // mesmo codigo, ja liberado.
    if (!cupom.ativo) {
      throw new BadRequestException(
        'Este cupom foi bloqueado pela equipe do Seu Percurso e não pode ser removido. Fale com o suporte.',
      );
    }

    try {
      return await this.prisma.cupom.delete({ where: { id: cupomId } });
    } catch (error) {
      throw this.tratarErroDeVinculo(
        error,
        'Não é possível remover: já existe inscrição vinculada a esse cupom.',
      );
    }
  }

  async definirPreco(
    usuarioId: string,
    eventoId: string,
    loteId: string,
    modalidadeId: string,
    dto: DefinirPrecoDto,
  ) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);
    await this.getEventoDoOrganizadorOuFalhar(organizador.id, eventoId);
    await this.getLoteDoEventoOuFalhar(eventoId, loteId);
    await this.getModalidadeDoEventoOuFalhar(eventoId, modalidadeId);

    return this.prisma.loteModalidadePreco.upsert({
      where: { loteId_modalidadeId: { loteId, modalidadeId } },
      update: { valor: dto.valor },
      create: { loteId, modalidadeId, valor: dto.valor },
    });
  }

  private async getModalidadeDoEventoOuFalhar(
    eventoId: string,
    modalidadeId: string,
  ) {
    const modalidade = await this.prisma.modalidade.findUnique({
      where: { id: modalidadeId },
    });

    if (!modalidade || modalidade.eventoId !== eventoId) {
      throw new NotFoundException('Modalidade não encontrada.');
    }

    return modalidade;
  }

  private async getCategoriaDaModalidadeOuFalhar(
    modalidadeId: string,
    categoriaId: string,
  ) {
    const categoria = await this.prisma.categoria.findUnique({
      where: { id: categoriaId },
    });

    if (!categoria || categoria.modalidadeId !== modalidadeId) {
      throw new NotFoundException('Categoria não encontrada.');
    }

    return categoria;
  }

  private async getLoteDoEventoOuFalhar(eventoId: string, loteId: string) {
    const lote = await this.prisma.lote.findUnique({ where: { id: loteId } });

    // O lote interno dos importados nao se edita, nao ganha preco e nao sai.
    if (!lote || lote.eventoId !== eventoId || lote.somenteImportacao) {
      throw new NotFoundException('Lote não encontrado.');
    }

    return lote;
  }

  private tratarErroDeVinculo(error: unknown, mensagem: string) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2003'
    ) {
      return new ConflictException(mensagem);
    }
    return error;
  }

  private tratarErroDeUnicidade(error: unknown, mensagem: string) {
    if (
      error instanceof Prisma.PrismaClientKnownRequestError &&
      error.code === 'P2002'
    ) {
      return new ConflictException(mensagem);
    }
    return error;
  }

  private async getEventoDoOrganizadorOuFalhar(
    organizadorId: string,
    eventoId: string,
  ) {
    const evento = await this.prisma.evento.findUnique({
      where: { id: eventoId },
    });

    if (!evento || evento.organizadorId !== organizadorId) {
      throw new NotFoundException('Evento não encontrado.');
    }

    return evento;
  }

  private validarPeriodo(dataInicio: string, dataFim: string) {
    if (new Date(dataFim) < new Date(dataInicio)) {
      throw new BadRequestException(
        'A data de fim não pode ser antes da data de início.',
      );
    }
  }

  async atualizarFotoRosto(
    usuarioId: string,
    caminhoRelativo: string,
  ) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    if (
      organizador.status === StatusOrganizador.APROVADO ||
      (organizador.status === StatusOrganizador.PENDENTE &&
        organizador.fotoRostoUrl &&
        organizador.documentoIdentidadeUrl)
    ) {
      throw new BadRequestException(
        'Seus documentos já foram enviados e estão em análise ou aprovados. O envio fica bloqueado a menos que o Administrador solicite revisão.',
      );
    }

    if (organizador.fotoRostoUrl) {
      unlink(
        join(process.cwd(), organizador.fotoRostoUrl),
      ).catch(() => undefined);
    }

    return this.prisma.organizador.update({
      where: { id: organizador.id },
      data: {
        fotoRostoUrl: caminhoRelativo,
        ...(organizador.status === StatusOrganizador.REJEITADO
          ? { status: StatusOrganizador.PENDENTE, motivoRevisao: null }
          : {}),
      },
    });
  }

  async atualizarDocumentoIdentidade(
    usuarioId: string,
    caminhoRelativo: string,
  ) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    if (
      organizador.status === StatusOrganizador.APROVADO ||
      (organizador.status === StatusOrganizador.PENDENTE &&
        organizador.fotoRostoUrl &&
        organizador.documentoIdentidadeUrl)
    ) {
      throw new BadRequestException(
        'Seus documentos já foram enviados e estão em análise ou aprovados. O envio fica bloqueado a menos que o Administrador solicite revisão.',
      );
    }

    if (organizador.documentoIdentidadeUrl) {
      unlink(
        join(process.cwd(), organizador.documentoIdentidadeUrl),
      ).catch(() => undefined);
    }

    return this.prisma.organizador.update({
      where: { id: organizador.id },
      data: {
        documentoIdentidadeUrl: caminhoRelativo,
        ...(organizador.status === StatusOrganizador.REJEITADO
          ? { status: StatusOrganizador.PENDENTE, motivoRevisao: null }
          : {}),
      },
    });
  }


  /** URL para o organizador autorizar a nossa aplicacao no Mercado Pago. */
  async obterUrlConexaoMercadoPago(usuarioId: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    return {
      url: this.mpOAuthService.montarUrlAutorizacao(organizador.id),
    };
  }

  /**
   * Conclui a conexao com o codigo devolvido pelo Mercado Pago.
   *
   * O `state` da autorizacao carrega o id do organizador; conferimos contra o
   * usuario logado para ninguem conectar a conta de outra pessoa.
   */
  async conectarMercadoPago(usuarioId: string, code: string, state: string) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    if (state && state !== organizador.id) {
      throw new ForbiddenException('Autorização não pertence a este organizador.');
    }

    const atualizado = await this.mpOAuthService.conectar(organizador.id, code);

    this.auditLogService.log({
      categoria: CategoriaAuditLog.FINANCEIRO,
      nivel: NivelAuditLog.SUCCESS,
      mensagem: 'Conta do Mercado Pago conectada',
      detalhes: { organizadorId: organizador.id, mpUserId: atualizado.mpUserId },
      usuarioId,
    });

    return { conectado: true, conectadoEm: atualizado.mpConectadoEm };
  }

  async desconectarMercadoPago(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.mpOAuthService.desconectar(organizador.id);

    this.auditLogService.log({
      categoria: CategoriaAuditLog.FINANCEIRO,
      nivel: NivelAuditLog.WARN,
      mensagem: 'Conta do Mercado Pago desconectada; o organizador para de vender',
      detalhes: { organizadorId: organizador.id },
      usuarioId,
    });

    return { conectado: false };
  }

  private async getOrganizadorOuFalhar(usuarioId: string) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { usuarioId },
      include: { organizador: true },
    });

    if (!cliente?.organizador) {
      throw new NotFoundException(
        'Você ainda não solicitou cadastro como organizador.',
      );
    }

    return cliente.organizador;
  }

  private async getOrganizadorAprovadoOuFalhar(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    if (organizador.status !== StatusOrganizador.APROVADO) {
      throw new ForbiddenException(
        'Seu cadastro de organizador ainda não foi aprovado.',
      );
    }

    return organizador;
  }

  async gerarNumeracaoPeito(usuarioId: string, eventoId: string, numeroInicial: number = 101) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    const evento = await this.prisma.evento.findFirst({
      where: { id: eventoId, organizadorId: organizador.id },
    });
    if (!evento) {
      throw new NotFoundException('Evento não encontrado.');
    }

    const inscricoes = await this.prisma.inscricao.findMany({
      where: {
        categoria: { modalidade: { eventoId } },
        status: StatusInscricao.CONFIRMADA,
      },
      include: {
        cliente: { include: { pf: true } },
      },
      orderBy: [
        { categoria: { modalidade: { nome: 'asc' } } },
        { dataInscricao: 'asc' },
      ],
    });

    // Importado de outro site que ja veio com numero fica com ele (pode estar
    // impresso). A sequencia pula esses numeros para nao repetir.
    const fixos = inscricoes.filter((i) => i.importacaoId && i.numeroPeito);
    const usados = new Set(fixos.map((i) => i.numeroPeito!.trim()));

    let proximoNumero = numeroInicial;
    let totalNumerados = 0;

    for (const inscricao of inscricoes) {
      if (inscricao.importacaoId && inscricao.numeroPeito) continue;
      while (usados.has(String(proximoNumero))) proximoNumero++;
      await this.prisma.inscricao.update({
        where: { id: inscricao.id },
        data: { numeroPeito: String(proximoNumero) },
      });
      proximoNumero++;
      totalNumerados++;
    }

    // Numero antigo de quem cancelou ou expirou ja pode estar com outro atleta
    // nesta sequencia: se a inscricao for reativada, ganha um numero novo.
    await this.prisma.inscricao.updateMany({
      where: {
        categoria: { modalidade: { eventoId } },
        status: { in: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA] },
        numeroPeito: { not: null },
        importacaoId: null,
        // Quem retirou o kit fica com o numero do peito que levou.
        kitEntregueEm: null,
      },
      data: { numeroPeito: null },
    });

    return { totalNumerados, numeroInicial, numeroFinal: proximoNumero - 1 };
  }

  private async getOrganizadorPorIdAprovadoOuFalhar(organizadorId: string) {
    const organizador = await this.prisma.organizador.findUnique({
      where: { id: organizadorId },
    });

    if (!organizador) {
      throw new NotFoundException('Organizador não encontrado.');
    }
    if (organizador.status !== StatusOrganizador.APROVADO) {
      throw new ForbiddenException(
        'O cadastro do organizador não está mais aprovado.',
      );
    }

    return organizador;
  }

  async listarStaff(usuarioId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);

    return this.prisma.staff.findMany({
      where: { organizadorId: organizador.id },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        nome: true,
        email: true,
        funcao: true,
        ativo: true,
        createdAt: true,
      },
    });
  }

  async criarStaff(usuarioId: string, dto: CreateStaffDto) {
    const organizador = await this.getOrganizadorAprovadoOuFalhar(usuarioId);

    const passwordHash = await bcrypt.hash(dto.senha, STAFF_SALT_ROUNDS);

    try {
      const staff = await this.prisma.staff.create({
        data: {
          organizadorId: organizador.id,
          nome: dto.nome,
          email: dto.email,
          funcao: dto.funcao,
          passwordHash,
        },
      });
      const { passwordHash: _omitido, ...staffPublico } = staff;
      return staffPublico;
    } catch (error) {
      throw this.tratarErroDeUnicidade(
        error,
        'Já existe um membro de equipe com esse e-mail.',
      );
    }
  }

  async atualizarStaff(usuarioId: string, staffId: string, dto: UpdateStaffDto) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getStaffDoOrganizadorOuFalhar(organizador.id, staffId);

    const staff = await this.prisma.staff.update({
      where: { id: staffId },
      data: dto,
    });
    const { passwordHash: _omitido, ...staffPublico } = staff;
    return staffPublico;
  }

  async redefinirSenhaStaff(usuarioId: string, staffId: string, novaSenha: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getStaffDoOrganizadorOuFalhar(organizador.id, staffId);

    const passwordHash = await bcrypt.hash(novaSenha, STAFF_SALT_ROUNDS);
    await this.prisma.staff.update({
      where: { id: staffId },
      data: { passwordHash },
    });

    return { sucesso: true };
  }

  async removerStaff(usuarioId: string, staffId: string) {
    const organizador = await this.getOrganizadorOuFalhar(usuarioId);
    await this.getStaffDoOrganizadorOuFalhar(organizador.id, staffId);

    await this.prisma.staff.delete({ where: { id: staffId } });
    return { sucesso: true };
  }

  private async getStaffDoOrganizadorOuFalhar(organizadorId: string, staffId: string) {
    const staff = await this.prisma.staff.findUnique({ where: { id: staffId } });
    if (!staff || staff.organizadorId !== organizadorId) {
      throw new NotFoundException('Membro de equipe não encontrado.');
    }
    return staff;
  }
}
