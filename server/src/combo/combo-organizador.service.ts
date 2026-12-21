import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import {
  StatusEvento,
  StatusInscricao,
  StatusOrganizador,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { diaDaProvaAindaNaoPassou } from '../common/dia-da-prova';
import {
  COMBO_INCLUDE,
  precosDaOpcao,
  problemasParaAtivar,
  type ComboCompleto,
} from './combo-regras';
import type { SalvarComboDto } from './dto/salvar-combo.dto';

/** Cadastro dos combos pelo organizador. A venda fica no ComboCompraService. */
@Injectable()
export class ComboOrganizadorService {
  constructor(private readonly prisma: PrismaService) {}

  async listar(usuarioId: string) {
    const organizador = await this.getOrganizador(usuarioId);
    const combos = await this.prisma.combo.findMany({
      where: { organizadorId: organizador.id },
      include: {
        ...COMBO_INCLUDE,
        compras: {
          select: {
            opcaoId: true,
            loteId: true,
            itens: { select: { inscricao: { select: { status: true } } } },
          },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return {
      liberado: organizador.combosLiberados,
      combos: combos.map((combo) => {
        const contar = (compras: typeof combo.compras) => {
          const com = (status: StatusInscricao) =>
            compras.filter((c) =>
              c.itens.some((i) => i.inscricao.status === status),
            ).length;
          return {
            vendidos: com(StatusInscricao.CONFIRMADA),
            pendentes: com(StatusInscricao.PENDENTE_PAGAMENTO),
            // Teve compra, mesmo cancelada: nao da mais para apagar.
            temCompras: compras.length > 0,
          };
        };

        return {
          id: combo.id,
          nome: combo.nome,
          descricao: combo.descricao,
          ativo: combo.ativo,
          descontoIdoso: combo.aplicaDescontoIdoso
            ? Number(combo.percentualDescontoIdoso)
            : null,
          descontoPcd: combo.aplicaDescontoPcd
            ? Number(combo.percentualDescontoPcd)
            : null,
          problemas: problemasParaAtivar(combo),
          ...contar(combo.compras),
          eventos: combo.etapas.map(({ evento }) => ({
            id: evento.id,
            nome: evento.nome,
            dataInicio: evento.dataInicio,
          })),
          opcoes: combo.opcoes.map((opcao) => ({
            id: opcao.id,
            nome: opcao.nome,
            ativo: opcao.ativo,
            quantidade: opcao.quantidade,
            // Uma por prova, na ordem de `eventos`; null se foi apagada.
            modalidades: combo.etapas.map((etapa) => {
              const m = opcao.etapas.find((e) => e.etapaId === etapa.id);
              return m ? { id: m.modalidadeId, nome: m.modalidade.nome } : null;
            }),
            ...contar(combo.compras.filter((c) => c.opcaoId === opcao.id)),
          })),
          lotes: combo.lotes.map((lote) => ({
            id: lote.id,
            nome: lote.nome,
            quantidade: lote.quantidade,
            inicioVenda: lote.inicioVenda,
            fimVenda: lote.fimVenda,
            // Um por opcao, com o preco de cada prova.
            precos: combo.opcoes.map((o) => ({
              valores: precosDaOpcao(combo, lote, o.id),
            })),
            ...contar(combo.compras.filter((c) => c.loteId === lote.id)),
          })),
        };
      }),
    };
  }

  /** Provas que podem entrar num combo, com o preco avulso de hoje. */
  async listarEventos(usuarioId: string) {
    const organizador = await this.getOrganizador(usuarioId);
    const agora = new Date();
    const eventos = await this.prisma.evento.findMany({
      where: {
        organizadorId: organizador.id,
        eventoGratuito: false,
        dataInicio: diaDaProvaAindaNaoPassou(agora),
        status: { notIn: [StatusEvento.CANCELADO, StatusEvento.FINALIZADO] },
      },
      select: {
        id: true,
        nome: true,
        dataInicio: true,
        status: true,
        comissaoPagaPeloAtleta: true,
        modalidades: {
          where: { ativo: true },
          select: { id: true, nome: true },
          orderBy: { createdAt: 'asc' },
        },
        lotes: {
          where: {
            somenteImportacao: false,
            inicioVenda: { lte: agora },
            fimVenda: { gte: agora },
          },
          select: {
            quantidade: true,
            precos: { select: { modalidadeId: true, valor: true } },
            _count: {
              select: {
                inscricoes: {
                  where: {
                    status: {
                      notIn: [
                        StatusInscricao.CANCELADA,
                        StatusInscricao.EXPIRADA,
                      ],
                    },
                  },
                },
              },
            },
          },
          orderBy: { inicioVenda: 'asc' },
        },
      },
      orderBy: { dataInicio: 'asc' },
    });

    return eventos.map(({ lotes, modalidades, ...evento }) => {
      // O mesmo lote que a compra avulsa usaria agora.
      const precos = lotes
        .filter(
          (l) => l.quantidade === null || l._count.inscricoes < l.quantidade,
        )
        .flatMap((l) => l.precos);
      return {
        ...evento,
        modalidades: modalidades.map((m) => {
          const preco = precos.find((p) => p.modalidadeId === m.id);
          return { ...m, precoAvulso: preco ? Number(preco.valor) : null };
        }),
      };
    });
  }

  async salvar(usuarioId: string, comboId: string | null, dto: SalvarComboDto) {
    const organizador = await this.getOrganizador(usuarioId);
    if (!organizador.combosLiberados) {
      throw new ForbiddenException(
        'Os combos não estão liberados para a sua conta. Fale com a equipe do site.',
      );
    }
    this.conferirFormato(dto);
    await this.conferirDistancias(organizador.id, dto);

    return this.prisma.$transaction(async (tx) => {
      const dados = {
        nome: dto.nome.trim(),
        descricao: dto.descricao?.trim() || null,
        aplicaDescontoIdoso: !!dto.descontoIdoso,
        percentualDescontoIdoso: dto.descontoIdoso || null,
        aplicaDescontoPcd: !!dto.descontoPcd,
        percentualDescontoPcd: dto.descontoPcd || null,
      };
      let id = comboId;
      if (id) {
        await this.travar(tx, id);
        const atual = await this.buscar(tx, id, organizador.id);
        this.conferirIds(atual, dto);
        await this.conferirCompras(tx, atual, dto);
        await tx.combo.update({ where: { id }, data: dados });
      } else {
        this.conferirIds({ opcoes: [], lotes: [] }, dto);
        const novo = await tx.combo.create({
          data: { ...dados, organizadorId: organizador.id },
        });
        id = novo.id;
      }
      await this.gravarPartes(tx, id, dto);

      const salvo = await this.buscar(tx, id, organizador.id);
      if (salvo.ativo) {
        const [problema] = problemasParaAtivar(salvo);
        if (problema) {
          throw new BadRequestException(
            `Este combo está ligado e não pode ficar assim: ${problema} Corrija ou desligue o combo antes de salvar.`,
          );
        }
      }
      return { id };
    });
  }

  async ativar(usuarioId: string, comboId: string, ativo: boolean) {
    const organizador = await this.getOrganizador(usuarioId);
    return this.prisma.$transaction(async (tx) => {
      await this.travar(tx, comboId);
      const combo = await this.buscar(tx, comboId, organizador.id);
      const problemas = ativo ? problemasParaAtivar(combo) : [];
      if (problemas.length) throw new BadRequestException(problemas);
      await tx.combo.update({ where: { id: comboId }, data: { ativo } });
      return { id: comboId, ativo };
    });
  }

  async remover(usuarioId: string, comboId: string) {
    const organizador = await this.getOrganizador(usuarioId);
    return this.prisma.$transaction(async (tx) => {
      await this.travar(tx, comboId);
      await this.buscar(tx, comboId, organizador.id);
      if (await tx.comboCompra.count({ where: { comboId } })) {
        throw new BadRequestException(
          'Este combo já teve compras e não pode ser excluído. Desligue para parar de vender.',
        );
      }
      await tx.combo.delete({ where: { id: comboId } });
      return { id: comboId };
    });
  }

  /** As listas do formulario andam juntas pela posicao. */
  private conferirFormato(dto: SalvarComboDto) {
    const repetido = (nomes: string[]) =>
      new Set(nomes.map((n) => n.trim().toLowerCase())).size < nomes.length;
    if (repetido(dto.opcoes.map((o) => o.nome))) {
      throw new BadRequestException('Há duas distâncias com o mesmo nome.');
    }
    if (repetido(dto.lotes.map((l) => l.nome))) {
      throw new BadRequestException('Há dois lotes com o mesmo nome.');
    }
    const n = dto.eventoIds.length;
    if (dto.opcoes.some((o) => o.modalidadeIds.length !== n)) {
      throw new BadRequestException(
        'Escolha a distância de cada prova do combo.',
      );
    }
    for (const lote of dto.lotes) {
      if (
        lote.precos.length !== dto.opcoes.length ||
        lote.precos.some((p) => p.valores.length !== n)
      ) {
        throw new BadRequestException(
          `Informe o preço de cada prova no lote "${lote.nome}".`,
        );
      }
      if (new Date(lote.fimVenda) <= new Date(lote.inicioVenda)) {
        throw new BadRequestException(
          `No lote "${lote.nome}", o fim da venda precisa ser depois do início.`,
        );
      }
    }
  }

  private async conferirDistancias(organizadorId: string, dto: SalvarComboDto) {
    const eventos = await this.prisma.evento.findMany({
      where: { id: { in: dto.eventoIds }, organizadorId },
      select: { id: true, nome: true, modalidades: { select: { id: true } } },
    });
    if (eventos.length !== dto.eventoIds.length) {
      throw new BadRequestException(
        'Só entram no combo provas da sua própria conta.',
      );
    }
    dto.eventoIds.forEach((eventoId, n) => {
      const evento = eventos.find((e) => e.id === eventoId)!;
      const ids = new Set(evento.modalidades.map((m) => m.id));
      const errada = dto.opcoes.find((o) => !ids.has(o.modalidadeIds[n]));
      if (errada) {
        throw new BadRequestException(
          `Em "${errada.nome}", a distância escolhida não é de "${evento.nome}".`,
        );
      }
    });
  }

  /** Nenhum id de fora: nem de outro combo, nem de algo removido em outra aba. */
  private conferirIds(
    atual: { opcoes: { id: string }[]; lotes: { id: string }[] },
    dto: SalvarComboDto,
  ) {
    for (const parte of ['opcoes', 'lotes'] as const) {
      const existentes = new Set(atual[parte].map((x) => x.id));
      const ids = dto[parte].flatMap((x) => (x.id ? [x.id] : []));
      if (
        ids.some((id) => !existentes.has(id)) ||
        new Set(ids).size < ids.length
      ) {
        throw new BadRequestException(
          'O combo mudou desde que esta tela foi aberta. Recarregue a página e tente de novo.',
        );
      }
    }
  }

  /**
   * Depois da primeira compra (paga ou nao), as provas e as distancias vendidas
   * nao mudam: quem comprou ja tem as inscricoes nelas. Preco, datas,
   * quantidade e distancias novas continuam livres.
   */
  private async conferirCompras(
    tx: Prisma.TransactionClient,
    atual: ComboCompleto,
    dto: SalvarComboDto,
  ) {
    const compras = await tx.comboCompra.findMany({
      where: { comboId: atual.id },
      select: { opcaoId: true, loteId: true },
    });
    if (compras.length === 0) return;

    if (
      atual.etapas.length !== dto.eventoIds.length ||
      !atual.etapas.every((e) => dto.eventoIds.includes(e.eventoId))
    ) {
      throw new BadRequestException(
        'Este combo já teve compras e as provas não podem mais mudar. Crie outro combo.',
      );
    }
    for (const opcao of atual.opcoes) {
      if (!compras.some((c) => c.opcaoId === opcao.id)) continue;
      const nova = dto.opcoes.find((o) => o.id === opcao.id);
      if (!nova) {
        throw new BadRequestException(
          `"${opcao.nome}" já teve compras e não pode ser removida. Desligue para parar de vender.`,
        );
      }
      const mudou = atual.etapas.some((etapa) => {
        const era = opcao.etapas.find((e) => e.etapaId === etapa.id);
        const n = dto.eventoIds.indexOf(etapa.eventoId);
        return era && era.modalidadeId !== nova.modalidadeIds[n];
      });
      if (mudou) {
        throw new BadRequestException(
          `"${opcao.nome}" já teve compras e as distâncias dela não podem mudar.`,
        );
      }
    }
    const lote = atual.lotes.find(
      (l) =>
        compras.some((c) => c.loteId === l.id) &&
        !dto.lotes.some((x) => x.id === l.id),
    );
    if (lote) {
      throw new BadRequestException(
        `O lote "${lote.nome}" já teve compras e não pode ser removido. Encerre pela data de fim.`,
      );
    }
  }

  private async gravarPartes(
    tx: Prisma.TransactionClient,
    comboId: string,
    dto: SalvarComboDto,
  ) {
    const ids = (itens: { id?: string }[]) =>
      itens.flatMap((i) => (i.id ? [i.id] : []));
    await tx.comboEtapa.deleteMany({
      where: { comboId, eventoId: { notIn: dto.eventoIds } },
    });
    await tx.comboOpcao.deleteMany({
      where: { comboId, id: { notIn: ids(dto.opcoes) } },
    });
    await tx.comboLote.deleteMany({
      where: { comboId, id: { notIn: ids(dto.lotes) } },
    });
    // Distancias e precos sao regravados por inteiro.
    await tx.comboOpcaoEtapa.deleteMany({ where: { opcao: { comboId } } });
    await tx.comboLotePreco.deleteMany({ where: { lote: { comboId } } });

    const etapaIds: string[] = [];
    for (const [ordem, eventoId] of dto.eventoIds.entries()) {
      const etapa = await tx.comboEtapa.upsert({
        where: { comboId_eventoId: { comboId, eventoId } },
        create: { comboId, eventoId, ordem },
        update: { ordem },
      });
      etapaIds.push(etapa.id);
    }

    const opcaoIds: string[] = [];
    for (const [ordem, opcao] of dto.opcoes.entries()) {
      const dados = {
        nome: opcao.nome.trim(),
        ativo: opcao.ativo,
        quantidade: opcao.quantidade ?? null,
        ordem,
        etapas: {
          create: opcao.modalidadeIds.map((modalidadeId, n) => ({
            modalidadeId,
            etapaId: etapaIds[n],
          })),
        },
      };
      const salva = opcao.id
        ? await tx.comboOpcao.update({ where: { id: opcao.id }, data: dados })
        : await tx.comboOpcao.create({ data: { ...dados, comboId } });
      opcaoIds.push(salva.id);
    }

    for (const lote of dto.lotes) {
      const dados = {
        nome: lote.nome.trim(),
        quantidade: lote.quantidade ?? null,
        inicioVenda: new Date(lote.inicioVenda),
        fimVenda: new Date(lote.fimVenda),
        precos: {
          create: lote.precos.flatMap((p, o) =>
            p.valores.map((valor, n) => ({
              opcaoId: opcaoIds[o],
              etapaId: etapaIds[n],
              valor,
            })),
          ),
        },
      };
      if (lote.id) {
        await tx.comboLote.update({ where: { id: lote.id }, data: dados });
      } else {
        await tx.comboLote.create({ data: { ...dados, comboId } });
      }
    }
  }

  /** A mesma trava da compra: ninguem fecha uma compra no meio da edicao. */
  private async travar(tx: Prisma.TransactionClient, comboId: string) {
    const chave = `combo:${comboId}`;
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${chave}))) AS trava`;
  }

  private async buscar(
    tx: Prisma.TransactionClient,
    id: string,
    organizadorId: string,
  ): Promise<ComboCompleto> {
    const combo = await tx.combo.findFirst({
      where: { id, organizadorId },
      include: COMBO_INCLUDE,
    });
    if (!combo) throw new NotFoundException('Combo não encontrado.');
    return combo;
  }

  private async getOrganizador(usuarioId: string) {
    const organizador = await this.prisma.organizador.findFirst({
      where: { cliente: { usuarioId } },
      select: { id: true, status: true, combosLiberados: true },
    });
    if (!organizador) {
      throw new NotFoundException(
        'Você ainda não solicitou cadastro como organizador.',
      );
    }
    if (organizador.status !== StatusOrganizador.APROVADO) {
      throw new ForbiddenException(
        'Seu cadastro de organizador ainda não foi aprovado.',
      );
    }
    return organizador;
  }
}
