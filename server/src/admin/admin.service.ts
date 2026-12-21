import { BadRequestException, ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { percentualComissaoDoEvento } from '../common/comissao-do-evento';
import * as bcrypt from 'bcrypt';
import { randomInt } from 'crypto';
import { PrismaService } from '../prisma/prisma.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { OrganizadorService } from '../organizador/organizador.service';
import { FILTRO_FUNCIONARIO_EM_USO } from '../common/funcionario-empresa-em-uso';
import { filtroVagaGratuitaEmUso } from '../common/evento-gratuito';
import { FuncionariosConfigDto } from './dto/funcionarios-config.dto';
import { Prisma } from '../generated/prisma/client';
import {
  CategoriaAuditLog,
  NivelAuditLog,
  StatusEvento,
  StatusInscricao,
  StatusOrganizador,
  StatusPagamento,
} from '../generated/prisma/enums';
import { CriarUsuarioAdminDto } from './dto/criar-usuario.dto';
import { CriarAdminDto } from './dto/criar-admin.dto';

import { montarSerieDiaria } from '../common/montar-serie-diaria';
import { tarifaGatewayDoPagamento } from '../common/tarifa-pagamento';
import { pesoDoItemDeCombo, ratearValor } from '../common/ratear-pagamento';

const ORGANIZADOR_INCLUDE = {
  cliente: {
    include: {
      usuario: { select: { email: true } },
      pf: true,
      pj: true,
      enderecos: true,
    },
  },
} as const;

const EVENTO_INCLUDE = {
  organizador: { include: ORGANIZADOR_INCLUDE },
  modalidades: { include: { categorias: true } },
  // Card de cupons do admin: cada cupom com as inscricoes pagas que usaram
  // ele e o botao de bloquear.
  _count: { select: { cupons: true } },
  cupons: {
    orderBy: { createdAt: 'asc' },
    select: {
      id: true,
      codigo: true,
      percentualDesconto: true,
      quantidadeMaxima: true,
      ativo: true,
      _count: {
        select: { inscricoes: { where: { status: StatusInscricao.CONFIRMADA } } },
      },
    },
  },
} as const;

// Sem 0/O, 1/l/I: a senha e lida na tela e repassada ao atleta por telefone.
const ALFABETO_SENHA = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function gerarSenhaAleatoria(tamanho = 10): string {
  let senha = '';
  for (let i = 0; i < tamanho; i++) {
    senha += ALFABETO_SENHA[randomInt(ALFABETO_SENHA.length)];
  }
  return senha;
}

@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly organizadorService: OrganizadorService,
    private readonly auditLogService: AuditLogService,
  ) {}

  async listarOrganizadores(status?: string) {
    const whereClause: Prisma.OrganizadorWhereInput = status
      ? {
          status: status as StatusOrganizador,
          ...(status === StatusOrganizador.PENDENTE
            ? {
                fotoRostoUrl: { not: null },
                documentoIdentidadeUrl: { not: null },
              }
            : {}),
        }
      : {};

    return this.prisma.organizador.findMany({
      where: whereClause,
      orderBy: { createdAt: 'asc' },
      include: ORGANIZADOR_INCLUDE,
    });
  }


  async buscarOrganizador(id: string) {
    const organizador = await this.prisma.organizador.findUnique({
      where: { id },
      include: ORGANIZADOR_INCLUDE,
    });
    if (!organizador) {
      throw new NotFoundException('Organizador não encontrado.');
    }
    return organizador;
  }

  async aprovarOrganizador(id: string) {
    const organizador = await this.getOrganizadorOuFalhar(id);

    await this.prisma.organizador.update({
      where: { id },
      data: { status: StatusOrganizador.APROVADO, motivoRevisao: null },
    });


    return this.prisma.organizador.findUnique({
      where: { id },
      include: ORGANIZADOR_INCLUDE,
    });
  }

  async rejeitarOrganizador(id: string, motivo?: string) {
    await this.getOrganizadorOuFalhar(id);

    return this.prisma.organizador.update({
      where: { id },
      data: { status: StatusOrganizador.REJEITADO, motivoRevisao: motivo ?? null },
      include: ORGANIZADOR_INCLUDE,
    });
  }

  async suspenderOrganizador(id: string, motivo?: string) {
    const organizador = await this.getOrganizadorOuFalhar(id);

    if (organizador.status !== StatusOrganizador.APROVADO) {
      throw new BadRequestException(
        'Só é possível suspender um organizador que já está aprovado.',
      );
    }

    return this.prisma.organizador.update({
      where: { id },
      data: { status: StatusOrganizador.SUSPENSO, motivoRevisao: motivo ?? null },
      include: ORGANIZADOR_INCLUDE,
    });
  }

  async atualizarComissaoOrganizador(id: string, comissaoPercentual: number) {
    await this.getOrganizadorOuFalhar(id);

    return this.prisma.organizador.update({
      where: { id },
      data: { comissaoPercentual },
      include: ORGANIZADOR_INCLUDE,
    });
  }

  /**
   * Comissao de um evento so. As cobrancas novas ja saem com ela; o que foi
   * pago fica com a comissao gravada na hora. Null volta a do organizador.
   */
  async atualizarComissaoEvento(
    id: string,
    comissaoPercentual: number | null,
    aplicarNoCombo = false,
  ) {
    const evento = await this.getEventoOuFalhar(id);
    const anterior =
      evento.comissaoPercentual === null ? null : Number(evento.comissaoPercentual);

    // O combo cobra com a comissao da primeira prova e para de vender se as
    // provas tiverem comissoes diferentes. Com um combo ligado, o admin decide
    // levar a mesma comissao para as outras provas dele.
    const combos = await this.prisma.combo.findMany({
      where: { ativo: true, etapas: { some: { eventoId: id } } },
      select: {
        nome: true,
        organizador: { select: { comissaoPercentual: true } },
        etapas: {
          select: {
            evento: {
              select: { id: true, nome: true, comissaoPercentual: true },
            },
          },
        },
      },
    });
    const novaEfetiva = (organizador: { comissaoPercentual: unknown }) =>
      comissaoPercentual ?? Number(organizador.comissaoPercentual);
    const outras = new Map<string, string>();
    for (const combo of combos) {
      for (const { evento: e } of combo.etapas) {
        if (e.id === id) continue;
        const dela = percentualComissaoDoEvento({ ...e, organizador: combo.organizador });
        if (dela !== novaEfetiva(combo.organizador)) outras.set(e.id, e.nome);
      }
    }
    if (outras.size > 0 && !aplicarNoCombo) {
      throw new ConflictException({
        message: `Este evento está no combo ${combos
          .map((c) => `"${c.nome}"`)
          .join(', ')}, que está ligado. Com comissões diferentes o combo para de vender. Aplicar a mesma comissão também em: ${[
          ...outras.values(),
        ].join(', ')}?`,
        combo: true,
        outrosEventos: [...outras.values()],
      });
    }

    const ids = [id, ...outras.keys()];
    await this.prisma.evento.updateMany({
      where: { id: { in: ids } },
      data: { comissaoPercentual },
    });
    const atualizado = await this.prisma.evento.findUniqueOrThrow({
      where: { id },
      include: EVENTO_INCLUDE,
    });

    this.auditLogService.log({
      categoria: CategoriaAuditLog.FINANCEIRO,
      nivel: NivelAuditLog.WARN,
      mensagem: `Comissão do evento "${evento.nome}" alterada pelo admin: ${
        anterior === null ? 'a do organizador' : `${anterior}%`
      } → ${comissaoPercentual === null ? 'a do organizador' : `${comissaoPercentual}%`}${
        outras.size ? ` (também em ${[...outras.values()].join(', ')}, do mesmo combo)` : ''
      }`,
      detalhes: { eventoId: id, anterior, novo: comissaoPercentual, mesmoComboIds: [...outras.keys()] },
    });

    return atualizado;
  }

  /**
   * Desligar para a venda de todos os combos dele na hora (a compra confere este
   * campo); o que ja foi vendido continua valendo.
   */
  async liberarCombos(id: string, liberado: boolean) {
    await this.getOrganizadorOuFalhar(id);

    return this.prisma.organizador.update({
      where: { id },
      data: { combosLiberados: liberado },
      include: ORGANIZADOR_INCLUDE,
    });
  }

  async listarEventos(status?: string) {
    return this.prisma.evento.findMany({
      where: status ? { status: status as StatusEvento } : undefined,
      orderBy: { createdAt: 'asc' },
      include: EVENTO_INCLUDE,
    });
  }

  async buscarEvento(id: string) {
    const evento = await this.prisma.evento.findUnique({
      where: { id },
      include: EVENTO_INCLUDE,
    });
    if (!evento) {
      throw new NotFoundException('Evento não encontrado.');
    }
    return {
      ...evento,
      resumoFuncionarios: await this.resumoFuncionarios(id),
      vagasGratuitasUsadas: await this.contarVagasGratuitasUsadas(id),
      atletasImportados: await this.contarAtletasImportados(id),
    };
  }

  /**
   * Numeros do card de funcionarios. `inscritos` sao matriculas presas a uma
   * inscricao pendente ou paga: a partir da primeira, o percentual trava.
   */
  private async resumoFuncionarios(eventoId: string) {
    const [naLista, inscritos] = await Promise.all([
      this.prisma.funcionarioEmpresa.count({ where: { eventoId } }),
      this.prisma.funcionarioEmpresa.count({
        where: { eventoId, ...FILTRO_FUNCIONARIO_EM_USO },
      }),
    ]);
    return { naLista, inscritos, percentualTravado: inscritos > 0 };
  }

  async configurarFuncionarios(id: string, dto: FuncionariosConfigDto) {
    const evento = await this.getEventoOuFalhar(id);
    const resumo = await this.resumoFuncionarios(id);

    const percentualAtual =
      evento.percentualFuncionarios === null
        ? null
        : Number(evento.percentualFuncionarios);
    const percentualNovo = dto.percentual ?? percentualAtual;

    // Todo funcionario paga o mesmo ate o fim das vendas. Desligar para novas
    // inscricoes continua permitido.
    if (
      resumo.percentualTravado &&
      dto.percentual !== undefined &&
      dto.percentual !== percentualAtual
    ) {
      throw new BadRequestException(
        `O percentual está travado em ${percentualAtual}%: já existem ${resumo.inscritos} inscrição(ões) com esse desconto.`,
      );
    }

    if (dto.liberado && !percentualNovo) {
      throw new BadRequestException(
        'Informe o percentual de desconto para liberar o recurso.',
      );
    }

    const atualizado = await this.prisma.evento.update({
      where: { id },
      data: {
        permiteFuncionarios: dto.liberado,
        ...(dto.percentual !== undefined ? { percentualFuncionarios: dto.percentual } : {}),
        ...(dto.vagas !== undefined ? { vagasFuncionarios: dto.vagas ?? null } : {}),
        ...(dto.nomeEmpresa !== undefined
          ? { nomeEmpresaFuncionarios: dto.nomeEmpresa?.trim() || null }
          : {}),
      },
      include: EVENTO_INCLUDE,
    });

    return { ...atualizado, resumoFuncionarios: resumo };
  }

  async aprovarEvento(id: string) {
    const evento = await this.getEventoOuFalhar(id);

    const organizador = await this.prisma.organizador.findUnique({
      where: { id: evento.organizadorId },
    });

    if (!organizador?.mpUserId) {
      throw new BadRequestException(
        'Este organizador ainda não conectou a conta do Mercado Pago. O evento não pode ser publicado sem conta de recebimento conectada.',
      );
    }

    return this.prisma.evento.update({
      where: { id },
      data: { status: StatusEvento.PUBLICADO, motivoRejeicao: null },
      include: EVENTO_INCLUDE,
    });
  }

  async rejeitarEvento(id: string, motivo?: string) {
    await this.getEventoOuFalhar(id);

    return this.prisma.evento.update({
      where: { id },
      data: { status: StatusEvento.RASCUNHO, motivoRejeicao: motivo ?? null },
      include: EVENTO_INCLUDE,
    });
  }

  async suspenderEvento(id: string, motivo?: string) {
    await this.getEventoOuFalhar(id);

    return this.prisma.evento.update({
      where: { id },
      data: { status: StatusEvento.SUSPENSO, motivoRejeicao: motivo ?? 'Evento suspenso/barrado pela administração master da plataforma.' },
      include: EVENTO_INCLUDE,
    });
  }

  async configurarServidorPublico(
    id: string,
    liberado: boolean,
    vagas?: number | null,
    gratuito: boolean = false,
  ) {
    await this.getEventoOuFalhar(id);

    if (liberado && gratuito) {
      throw new BadRequestException(
        'Escolha entre Servidor Público e Evento Gratuito: os dois não podem ficar ligados juntos.',
      );
    }

    // No modo gratuito o limite vai para o campo proprio e o do servidor fica
    // como estava; fora dele, o servidor segue exatamente como antes.
    const atualizado = await this.prisma.evento.update({
      where: { id },
      data: gratuito
        ? {
            permiteServidorPublico: false,
            eventoGratuito: true,
            vagasEventoGratuito: vagas ?? null,
          }
        : {
            permiteServidorPublico: liberado,
            vagasServidorPublico: vagas ?? null,
            eventoGratuito: false,
          },
      include: EVENTO_INCLUDE,
    });

    return {
      ...atualizado,
      resumoFuncionarios: await this.resumoFuncionarios(id),
      vagasGratuitasUsadas: await this.contarVagasGratuitasUsadas(id),
    };
  }

  /**
   * Liga/desliga o botao de importar atletas de outro site para o organizador.
   * Desligar nao mexe nos atletas ja importados (continuam inscritos).
   */
  async configurarImportacaoAtletas(id: string, liberada: boolean) {
    await this.getEventoOuFalhar(id);

    const atualizado = await this.prisma.evento.update({
      where: { id },
      data: { importacaoLiberada: liberada },
      include: EVENTO_INCLUDE,
    });

    return {
      ...atualizado,
      atletasImportados: await this.contarAtletasImportados(id),
    };
  }

  /** Atletas importados de outro site que seguem inscritos no evento. */
  private contarAtletasImportados(eventoId: string) {
    return this.prisma.inscricao.count({
      where: {
        importacaoId: { not: null },
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId } },
      },
    });
  }

  private contarVagasGratuitasUsadas(eventoId: string) {
    return this.prisma.inscricao.count({ where: filtroVagaGratuitaEmUso(eventoId) });
  }

  // Bloqueado (ativo = false) o cupom deixa de valer em inscricao nova; as ja
  // pagas nao mudam. O organizador nao desbloqueia nem remove.
  async bloquearCupom(eventoId: string, cupomId: string, bloqueado: boolean) {
    await this.getEventoOuFalhar(eventoId);

    const cupom = await this.prisma.cupom.findUnique({ where: { id: cupomId } });
    if (!cupom || cupom.eventoId !== eventoId) {
      throw new NotFoundException('Cupom não encontrado neste evento.');
    }

    await this.prisma.cupom.update({
      where: { id: cupomId },
      data: { ativo: !bloqueado },
    });

    return this.prisma.evento.findUnique({
      where: { id: eventoId },
      include: EVENTO_INCLUDE,
    });
  }

  async obterDashboard() {
    const DIAS_SERIE = 14;
    const desde = new Date();
    desde.setUTCHours(0, 0, 0, 0);
    desde.setUTCDate(desde.getUTCDate() - (DIAS_SERIE - 1));

    const [
      organizadoresPendentes,
      eventosAguardandoAprovacao,
      organizadoresAprovados,
      eventosPublicados,
      inscricoesConfirmadas,
      organizadoresRecentes,
      eventosRecentes,
      organizadoresPorStatusRaw,
      eventosPorStatusRaw,
      inscricoesRecentes,
    ] = await Promise.all([
      this.prisma.organizador.count({
        where: {
          status: StatusOrganizador.PENDENTE,
          fotoRostoUrl: { not: null },
          documentoIdentidadeUrl: { not: null },
        },
      }),
      this.prisma.evento.count({
        where: { status: StatusEvento.AGUARDANDO_APROVACAO },
      }),
      this.prisma.organizador.count({
        where: { status: StatusOrganizador.APROVADO },
      }),
      this.prisma.evento.count({ where: { status: StatusEvento.PUBLICADO } }),
      // Vendas do site: importados de outro site ficam fora.
      this.prisma.inscricao.count({
        where: { status: StatusInscricao.CONFIRMADA, importacaoId: null },
      }),
      this.prisma.organizador.findMany({
        where: {
          status: StatusOrganizador.PENDENTE,
          fotoRostoUrl: { not: null },
          documentoIdentidadeUrl: { not: null },
        },
        orderBy: { createdAt: 'asc' },
        take: 5,
        include: ORGANIZADOR_INCLUDE,
      }),

      this.prisma.evento.findMany({
        where: { status: StatusEvento.AGUARDANDO_APROVACAO },
        orderBy: { createdAt: 'asc' },
        take: 5,
        include: EVENTO_INCLUDE,
      }),
      this.prisma.organizador.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.evento.groupBy({
        by: ['status'],
        _count: { _all: true },
      }),
      this.prisma.inscricao.findMany({
        where: {
          status: StatusInscricao.CONFIRMADA,
          dataInscricao: { gte: desde },
          importacaoId: null,
        },
        select: { dataInscricao: true },
      }),
    ]);

    const organizadoresPorStatus = Object.fromEntries(
      organizadoresPorStatusRaw.map((linha) => [linha.status, linha._count._all]),
    );
    const eventosPorStatus = Object.fromEntries(
      eventosPorStatusRaw.map((linha) => [linha.status, linha._count._all]),
    );
    const inscricoesPorDia = montarSerieDiaria(
      inscricoesRecentes.map((i) => i.dataInscricao),
      DIAS_SERIE,
    );

    return {
      contadores: {
        organizadoresPendentes,
        eventosAguardandoAprovacao,
        organizadoresAprovados,
        eventosPublicados,
        inscricoesConfirmadas,
      },
      organizadoresPorStatus,
      eventosPorStatus,
      inscricoesPorDia,
      organizadoresRecentes,
      eventosRecentes,
    };
  }

  async obterFinanceiro() {
    // O checkout agrupa inscrições em um Pedido; sem carregar `pedido.inscricoes`
    // essas vendas caíam no `if (!evento) continue` e sumiam do relatório.
    const eventoSelect = {
      categoria: {
        select: {
          modalidade: {
            select: {
              evento: {
                select: {
                  id: true,
                  nome: true,
                  organizador: {
                    select: {
                      id: true,
                      comissaoPercentual: true,
                      cliente: {
                        select: {
                          usuario: { select: { email: true } },
                          pf: { select: { nomeCompleto: true } },
                          pj: { select: { razaoSocial: true } },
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
    } as const;

    const pagamentos = await this.prisma.pagamento.findMany({
      where: { status: StatusPagamento.APROVADO },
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

    interface ResumoValores {
      quantidadePagamentos: number;
      totalArrecadado: number;
      comissaoPlataforma: number;
      taxaGateway: number;
    }

    interface ResumoEvento extends ResumoValores {
      eventoId: string;
      nome: string;
    }

    interface ResumoOrganizador extends ResumoValores {
      organizadorId: string;
      nome: string;
      eventos: Map<string, ResumoEvento>;
    }

    const porOrganizador = new Map<string, ResumoOrganizador>();
    let totalArrecadado = 0;
    let comissaoPlataforma = 0;
    let totalTaxaGateway = 0;

    for (const pagamento of pagamentos) {
      const valor = Number(pagamento.valor);
      // Tarifa do gateway sem a comissao. O repasse nao a descontava e saia
      // maior do que o organizador recebe de fato.
      const taxa = tarifaGatewayDoPagamento(pagamento);
      const evento = (pagamento.inscricao as any)?.categoria?.modalidade?.evento || (pagamento as any).pedido?.inscricoes?.[0]?.categoria?.modalidade?.evento;
      if (!evento) continue;
      const organizador = evento.organizador;
      if (!organizador) continue;
      const percentual = Number(organizador.comissaoPercentual);
      // A comissao retida vem gravada na propria cobranca. O calculo abaixo so
      // atende linha antiga que o backfill nao alcancou: aplicar o percentual
      // sobre o valor cobrado inflaria a conta, porque ele ja embute a comissao
      // e a tarifa do gateway.
      const comissao =
        pagamento.comissaoPlataforma !== null &&
        pagamento.comissaoPlataforma !== undefined
          ? Number(pagamento.comissaoPlataforma)
          : Math.max(0, valor - taxa) * (percentual / 100);

      totalArrecadado += valor;
      comissaoPlataforma += comissao;
      totalTaxaGateway += taxa;

      const nomeOrganizador =
        organizador.cliente.pf?.nomeCompleto ||
        organizador.cliente.pj?.razaoSocial ||
        organizador.cliente.usuario.email;

      const resumoOrganizador = porOrganizador.get(organizador.id) ?? {
        organizadorId: organizador.id,
        nome: nomeOrganizador,
        quantidadePagamentos: 0,
        totalArrecadado: 0,
        comissaoPlataforma: 0,
        taxaGateway: 0,
        eventos: new Map<string, ResumoEvento>(),
      };
      resumoOrganizador.quantidadePagamentos += 1;
      resumoOrganizador.totalArrecadado += valor;
      resumoOrganizador.comissaoPlataforma += comissao;
      resumoOrganizador.taxaGateway += taxa;

      // Combo: cada prova fica com a sua parte, como no financeiro do
      // organizador. O total dele acima conta o pagamento uma vez so.
      const itensCombo = pagamento.pedido?.comboCompra?.itens;
      const pesos = itensCombo?.map(pesoDoItemDeCombo) ?? [1];
      const valores = itensCombo ? ratearValor(valor, pesos) : [valor];
      const comissoes = itensCombo ? ratearValor(comissao, pesos) : [comissao];
      const taxas = itensCombo ? ratearValor(taxa, pesos) : [taxa];
      const eventos = itensCombo?.map(
        (i) => i.inscricao.categoria.modalidade.evento,
      ) ?? [evento];

      eventos.forEach((ev, n) => {
        const resumoEvento = resumoOrganizador.eventos.get(ev.id) ?? {
          eventoId: ev.id,
          nome: ev.nome,
          quantidadePagamentos: 0,
          totalArrecadado: 0,
          comissaoPlataforma: 0,
          taxaGateway: 0,
        };
        resumoEvento.quantidadePagamentos += 1;
        resumoEvento.totalArrecadado += valores[n];
        resumoEvento.comissaoPlataforma += comissoes[n];
        resumoEvento.taxaGateway += taxas[n];
        resumoOrganizador.eventos.set(ev.id, resumoEvento);
      });

      porOrganizador.set(organizador.id, resumoOrganizador);
    }

    return {
      totalArrecadado,
      comissaoPlataforma,
      totalTaxaGateway: Number(totalTaxaGateway.toFixed(2)),
      totalRepasse: totalArrecadado - comissaoPlataforma - totalTaxaGateway,
      porOrganizador: Array.from(porOrganizador.values()).map((o) => ({
        organizadorId: o.organizadorId,
        nome: o.nome,
        quantidadePagamentos: o.quantidadePagamentos,
        totalArrecadado: o.totalArrecadado,
        comissaoPlataforma: o.comissaoPlataforma,
        taxaGateway: o.taxaGateway,
        repasse: o.totalArrecadado - o.comissaoPlataforma - o.taxaGateway,
        eventos: Array.from(o.eventos.values()).map((e) => ({
          ...e,
          repasse: e.totalArrecadado - e.comissaoPlataforma - e.taxaGateway,
        })),
      })),
    };
  }

  private async getOrganizadorOuFalhar(id: string) {
    const organizador = await this.prisma.organizador.findUnique({
      where: { id },
    });
    if (!organizador) {
      throw new NotFoundException('Organizador não encontrado.');
    }
    return organizador;
  }

  private async getEventoOuFalhar(id: string) {
    const evento = await this.prisma.evento.findUnique({ where: { id } });
    if (!evento) {
      throw new NotFoundException('Evento não encontrado.');
    }
    return evento;
  }

  async buscarUsuarios(busca?: string) {
    const termo = busca?.trim();
    const where: Prisma.UsuarioWhereInput = termo
      ? {
          OR: [
            { email: { contains: termo, mode: 'insensitive' } },
            {
              cliente: {
                pf: {
                  OR: [
                    { nomeCompleto: { contains: termo, mode: 'insensitive' } },
                    { cpf: { contains: termo.replace(/\D/g, '') || termo } },
                    { celular: { contains: termo } },
                  ],
                },
              },
            },
            {
              cliente: {
                pj: {
                  OR: [
                    { razaoSocial: { contains: termo, mode: 'insensitive' } },
                    { cnpj: { contains: termo.replace(/\D/g, '') || termo } },
                  ],
                },
              },
            },
          ],
        }
      : {};

    return this.prisma.usuario.findMany({
      where,
      take: 50,
      orderBy: { createdAt: 'desc' },
      select: {
        id: true,
        email: true,
        emailVerificado: true,
        status: true,
        createdAt: true,
        cliente: {
          select: {
            id: true,
            pf: {
              select: {
                nomeCompleto: true,
                cpf: true,
                celular: true,
              },
            },
            pj: {
              select: {
                razaoSocial: true,
                cnpj: true,
                celularComercial: true,
              },
            },
            // A tela esconde "Corrigir CPF" de organizador: o CPF dele define
            // a conta de saque e muda pelo fluxo com foto do documento.
            organizador: { select: { id: true } },
            _count: {
              select: {
                inscricoes: true,
              },
            },
            inscricoes: {
              take: 5,
              orderBy: { dataInscricao: 'desc' },
              select: {
                id: true,
                status: true,
                categoria: {
                  select: {
                    nome: true,
                    modalidade: {
                      select: {
                        evento: {
                          select: {
                            nome: true,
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
  }

  async verificarEmailUsuario(id: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { id },
    });
    if (!usuario) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    return this.prisma.usuario.update({
      where: { id },
      data: {
        emailVerificado: true,
      },
      select: {
        id: true,
        email: true,
        emailVerificado: true,
      },
    });
  }

  /**
   * Corrige o CPF de um atleta (erro de digitacao no cadastro). Junto troca a
   * copia do CPF gravada nas inscricoes dele mesmo: e ela que sai na planilha
   * do organizador, na busca de inscritos e no voucher. Inscricoes de
   * dependentes e as recebidas por transferencia tem outro CPF e ficam como
   * estao.
   */
  async alterarCpfUsuario(adminId: string, id: string, cpfNovo: string) {
    const usuario = await this.prisma.usuario.findUnique({
      where: { id },
      select: {
        id: true,
        email: true,
        cliente: {
          select: {
            id: true,
            pf: { select: { cpf: true, nomeCompleto: true } },
            organizador: { select: { id: true } },
          },
        },
      },
    });
    if (!usuario) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    const cliente = usuario.cliente;
    if (!cliente?.pf) {
      throw new BadRequestException(
        'Esta conta não tem cadastro de pessoa física para corrigir o CPF.',
      );
    }
    if (cliente.organizador) {
      throw new BadRequestException(
        'Esta conta é de organizador: o CPF define a conta de recebimento. Use a tela "Alteração de CPF/CNPJ", que confere a foto do documento.',
      );
    }

    const cpfAnterior = cliente.pf.cpf;
    if (cpfAnterior === cpfNovo) {
      return { cpf: cpfNovo, inscricoesAtualizadas: 0 };
    }

    const jaExiste = await this.prisma.clientePf.findUnique({
      where: { cpf: cpfNovo },
      select: { id: true },
    });
    if (jaExiste) {
      throw new ConflictException('Este CPF já está cadastrado em outra conta.');
    }

    const inscricoesAtualizadas = await this.prisma.$transaction(async (tx) => {
      await tx.clientePf.update({
        where: { clienteId: cliente.id },
        data: { cpf: cpfNovo },
      });
      const { count } = await tx.inscricao.updateMany({
        where: { clienteId: cliente.id, dependenteId: null, atletaCpf: cpfAnterior },
        data: { atletaCpf: cpfNovo },
      });
      return count;
    });

    this.auditLogService.log({
      categoria: CategoriaAuditLog.SEGURANCA,
      nivel: NivelAuditLog.WARN,
      mensagem: `CPF de ${cliente.pf.nomeCompleto} corrigido pelo admin`,
      detalhes: {
        usuarioId: usuario.id,
        email: usuario.email,
        cpfAnterior,
        cpfNovo,
        inscricoesAtualizadas,
        adminId,
      },
    });

    return { cpf: cpfNovo, inscricoesAtualizadas };
  }

  async alterarEmailUsuario(id: string, novoEmail: string) {
    const emailNormalizado = novoEmail.trim().toLowerCase();
    const usuario = await this.prisma.usuario.findUnique({
      where: { id },
    });
    if (!usuario) {
      throw new NotFoundException('Usuário não encontrado.');
    }

    if (usuario.email.toLowerCase() === emailNormalizado) {
      return this.prisma.usuario.update({
        where: { id },
        data: { emailVerificado: true },
        select: { id: true, email: true, emailVerificado: true },
      });
    }

    const jaExiste = await this.prisma.usuario.findUnique({
      where: { email: emailNormalizado },
    });
    if (jaExiste) {
      throw new ConflictException('Já existe outro usuário cadastrado com este e-mail.');
    }

    return this.prisma.usuario.update({
      where: { id },
      data: {
        email: emailNormalizado,
        emailVerificado: true,
      },
      select: {
        id: true,
        email: true,
        emailVerificado: true,
      },
    });
  }

  async criarUsuario(dto: CriarUsuarioAdminDto) {
    const emailNormalizado = dto.email.trim().toLowerCase();
    const cpfLimpo = dto.cpf.replace(/\D/g, '');

    const existeEmail = await this.prisma.usuario.findUnique({
      where: { email: emailNormalizado },
    });
    if (existeEmail) {
      throw new ConflictException('Já existe uma conta com esse e-mail.');
    }

    const existeCpf = await this.prisma.clientePf.findUnique({
      where: { cpf: cpfLimpo },
    });
    if (existeCpf) {
      throw new ConflictException('Já existe um atleta cadastrado com esse CPF.');
    }

    // Sem senha informada, gera uma aleatoria. A antiga ("sp" + 6 digitos do
    // CPF) era adivinhavel por quem soubesse o CPF do atleta.
    const senha = dto.password?.trim() || gerarSenhaAleatoria();
    const passwordHash = await bcrypt.hash(senha, 10);

    const dataNasc = new Date(dto.dataNascimento);

    const usuario = await this.prisma.usuario.create({
      data: {
        email: emailNormalizado,
        passwordHash,
        emailVerificado: true,
        cliente: {
          create: {
            pf: {
              create: {
                nomeCompleto: dto.nomeCompleto.trim(),
                cpf: cpfLimpo,
                dataNascimento: dataNasc,
                genero: dto.genero,
                celular: dto.celular?.trim() || '',
                nacionalidade: 'Brasileira',
              },
            },
          },
        },
      },
      select: {
        id: true,
        email: true,
        emailVerificado: true,
        status: true,
        createdAt: true,
        cliente: {
          select: {
            id: true,
            pf: {
              select: {
                nomeCompleto: true,
                cpf: true,
                celular: true,
              },
            },
            _count: {
              select: {
                inscricoes: true,
              },
            },
            inscricoes: {
              take: 5,
              select: {
                id: true,
                status: true,
                categoria: {
                  select: {
                    nome: true,
                    modalidade: {
                      select: {
                        evento: {
                          select: {
                            nome: true,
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

    return {
      usuario,
      senhaDefinida: senha,
    };
  }

  async listarAdministradores() {
    return this.prisma.admin.findMany({
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        nome: true,
        email: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async criarAdministrador(dto: CriarAdminDto) {
    const emailNormalizado = dto.email.trim().toLowerCase();

    const existe = await this.prisma.admin.findUnique({
      where: { email: emailNormalizado },
    });
    if (existe) {
      throw new ConflictException('Já existe um administrador cadastrado com esse e-mail.');
    }

    const passwordHash = await bcrypt.hash(dto.password, 10);

    return this.prisma.admin.create({
      data: {
        nome: dto.nome.trim(),
        email: emailNormalizado,
        passwordHash,
      },
      select: {
        id: true,
        nome: true,
        email: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }
}
