import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { Prisma } from '../generated/prisma/client';
import {
  StatusDocumentoIdoso,
  StatusInscricao,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import {
  InscricaoService,
  normalizarEquipe,
} from '../inscricao/inscricao.service';
import { TentativaAnteriorService } from '../pagamento/tentativa-anterior.service';
import {
  calcularValorCombo,
  COMBO_INCLUDE,
  descontoDoCombo,
  loteVigente,
  modalidadesDaOpcao,
  problemasDoCombo,
  type ComboCompleto,
} from './combo-regras';
import { ComprarComboDto } from './dto/comprar-combo.dto';

type Db = Prisma.TransactionClient | PrismaService;

/** Pendente tambem segura a vaga, como na compra avulsa. */
const OCUPA_VAGA = {
  notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA],
};

interface EtapaReservada {
  evento: { id: string; nome: string; capacidade: number | null };
  modalidade: { id: string; capacidade: number | null };
  /** Ausente na vitrine: la a categoria ainda nao foi escolhida. */
  categoria?: { id: string; capacidade: number | null };
  lote: { id: string; quantidade: number | null };
}

/**
 * Compra do combo: um pedido com uma inscricao por etapa. Caminho separado do
 * carrinho (InscricaoService.createBatch), que nao muda.
 *
 * Os valores ficam congelados em ComboCompra, e e por eles que
 * o PagamentoService cobra (nao pelo preco de lote de cada inscricao).
 */
@Injectable()
export class ComboCompraService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inscricaoService: InscricaoService,
    private readonly tentativaAnterior: TentativaAnteriorService,
  ) {}

  async comprar(usuarioId: string, comboId: string, dto: ComprarComboDto) {
    const cliente =
      await this.inscricaoService.getClienteComPfOuFalhar(usuarioId);
    const combo = await this.prisma.combo.findUnique({
      where: { id: comboId },
      include: COMBO_INCLUDE,
    });
    if (!combo?.ativo) throw new NotFoundException('Combo não encontrado.');

    const [problema] = problemasDoCombo(combo);
    if (problema) {
      throw new BadRequestException(`Este combo não está à venda: ${problema}`);
    }
    const escolha = modalidadesDaOpcao(combo, dto.opcaoId);
    if (!escolha) {
      throw new BadRequestException('Esta opção do combo não está disponível.');
    }

    const eventosPedidos = new Set(dto.etapas.map((e) => e.eventoId));
    if (
      dto.etapas.length !== combo.etapas.length ||
      !combo.etapas.every((e) => eventosPedidos.has(e.eventoId))
    ) {
      throw new BadRequestException(
        'Escolha a categoria em todas as provas do combo.',
      );
    }

    const atleta = await this.resolverAtleta(cliente, dto);
    await this.garantirNaoInscrito(
      combo.etapas.map((e) => e.eventoId),
      atleta,
    );

    // A tentativa nao paga da propria pessoa nao conta contra ela.
    const substituicao = await this.tentativaAnterior.avaliar(
      cliente,
      dto.etapas.map((e) => ({
        categoriaId: e.categoriaId,
        dependenteId: dto.dependenteId,
        atleta: dto.atleta,
      })),
    );

    const documento = await this.inscricaoService.resolverDocumentoDesconto(
      descontoDoCombo(combo),
      { dataNascimento: atleta.atletaDataNascimento, pcd: atleta.atletaPcd },
      atleta.atletaNome,
      dto.documentoIdosoUrl,
    );

    const etapas: Array<
      EtapaReservada & {
        dados: Prisma.InscricaoUncheckedCreateInput;
        camisa: number;
      }
    > = [];
    for (const { evento, modalidade } of escolha.etapas) {
      const pedida = dto.etapas.find((e) => e.eventoId === evento.id)!;
      const categoria = await this.prisma.categoria.findUnique({
        where: { id: pedida.categoriaId },
      });
      // Barra a mistura de distancias: a categoria tem que ser da modalidade
      // que a opcao do combo define para esta etapa.
      if (!categoria || categoria.modalidadeId !== modalidade.id) {
        throw new BadRequestException(
          `A categoria escolhida em "${evento.nome}" não é da distância ${escolha.opcao.nome}.`,
        );
      }
      // Essa categoria e gratuita e depende da lista de matriculas.
      if (categoria.servidorPublico) {
        throw new BadRequestException(
          'A categoria Servidor Público não entra em combo.',
        );
      }
      this.inscricaoService.validarElegibilidadeCategoria(
        categoria,
        {
          dataNascimento: atleta.atletaDataNascimento,
          genero: atleta.atletaGenero,
          pcd: atleta.atletaPcd,
        },
        evento.dataInicio,
      );

      const lote = await this.inscricaoService.resolverLoteDisponivel(
        evento.id,
        modalidade.id,
        substituicao.ids,
      );

      const querCamisa =
        evento.possuiCamisa &&
        (!evento.camisaOpcional || !!pedida.incluiCamisa);
      const valorCamisa =
        querCamisa && evento.camisaOpcional ? evento.valorCamisaOpcional : null;

      etapas.push({
        evento,
        modalidade,
        categoria,
        lote,
        camisa: Number(valorCamisa ?? 0),
        dados: {
          ...atleta,
          clienteId: cliente.id,
          categoriaId: categoria.id,
          loteId: lote.id,
          incluiCamisa: querCamisa,
          valorCamisa,
          modeloCamisaId: querCamisa
            ? await this.inscricaoService.resolverModeloCamisa(
                evento.id,
                pedida.modeloCamisaId,
              )
            : null,
          tamanhoCamisa: querCamisa ? pedida.tamanhoCamisa || null : null,
          documentoIdosoUrl: documento.url,
          documentoIdosoStatus: documento.url
            ? StatusDocumentoIdoso.PENDENTE
            : null,
          descontoPcd: documento.pcd,
          equipe: normalizarEquipe(dto.equipe),
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        },
      });
    }

    // Antes de cancelar o PIX antigo: recusar a compra nao pode custar a
    // tentativa anterior.
    await this.garantirVagas(this.prisma, etapas, substituicao.ids);
    await this.resolverPreco(
      this.prisma,
      combo,
      dto.opcaoId,
      atleta,
      substituicao.ids,
    );
    await this.tentativaAnterior.cancelarPix(substituicao);

    return this.prisma
      .$transaction(
        async (tx) => {
          await this.tentativaAnterior.substituir(tx, cliente.id, substituicao);

          // Uma compra de combo por vez em cada evento, para a ultima vaga nao sair
          // para duas. Sempre na mesma ordem, senao uma trava a outra.
          const chaves = [
            `combo:${combo.id}`,
            ...etapas.map((e) => `combo-evento:${e.evento.id}`),
          ].sort();
          for (const chave of chaves) {
            await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${chave}))) AS trava`;
          }

          // O organizador edita sob a mesma trava: se mudou desde a leitura, o preco
          // e as distancias daqui podem ser os antigos.
          const agora = await tx.combo.findUnique({
            where: { id: combo.id },
            select: { updatedAt: true },
          });
          if (agora?.updatedAt.getTime() !== combo.updatedAt.getTime()) {
            throw new ConflictException(
              'O organizador acabou de alterar este combo. Confira os dados e tente de novo.',
            );
          }

          await this.garantirVagas(tx, etapas);
          const preco = await this.resolverPreco(
            tx,
            combo,
            dto.opcaoId,
            atleta,
          );

          const pedido = await tx.pedido.create({
            data: { clienteId: cliente.id },
          });
          const inscricoes: Prisma.InscricaoGetPayload<object>[] = [];
          for (const etapa of etapas) {
            inscricoes.push(
              await tx.inscricao.create({
                data: { ...etapa.dados, pedidoId: pedido.id },
              }),
            );
          }
          const compra = await tx.comboCompra.create({
            data: {
              pedidoId: pedido.id,
              comboId: combo.id,
              opcaoId: escolha.opcao.id,
              loteId: preco.lote.id,
              comboNome: combo.nome,
              opcaoNome: escolha.opcao.nome,
              loteNome: preco.lote.nome,
              valorTabela: preco.valorTabela,
              percentualDesconto: preco.percentual,
              valor: preco.valor,
              itens: {
                create: inscricoes.map((i, n) => ({
                  inscricaoId: i.id,
                  valor: preco.partes[n],
                })),
              },
            },
          });

          const camisas = etapas.reduce((total, e) => total + e.camisa, 0);
          return {
            pedidoId: pedido.id,
            comboCompraId: compra.id,
            inscricoes,
            valorCombo: preco.valor,
            valorTotal: Number((preco.valor + camisas).toFixed(2)),
            status: StatusInscricao.PENDENTE_PAGAMENTO,
          };
        },
        // As compras do mesmo combo e evento fazem fila na trava. Com o limite
        // padrao (5s), quem fica atras numa corrida de abertura caia com erro 500.
        { maxWait: 10_000, timeout: 20_000 },
      )
      .catch((err: unknown) => {
        // Prisma P2028: a transacao nao comecou ou passou do tempo. Nada foi gravado.
        if ((err as { code?: string })?.code === 'P2028') {
          throw new ConflictException(
            'Muitas pessoas estão comprando este combo agora. Aguarde alguns segundos e tente de novo.',
          );
        }
        throw err;
      });
  }

  private async resolverAtleta(
    cliente: Awaited<ReturnType<InscricaoService['getClienteComPfOuFalhar']>>,
    dto: ComprarComboDto,
  ) {
    const pessoa = cliente.pf;
    if (dto.dependenteId) {
      const dependente = await this.prisma.dependente.findFirst({
        where: { id: dto.dependenteId, clienteId: cliente.id },
      });
      if (!dependente) {
        throw new NotFoundException('Dependente informado não encontrado.');
      }
      return {
        dependenteId: dependente.id,
        atletaNome: dependente.nomeCompleto,
        atletaCpf: dependente.cpf,
        atletaDataNascimento: dependente.dataNascimento,
        atletaGenero: dependente.genero,
        atletaPcd: dependente.pcd,
      };
    }
    if (dto.atleta) {
      return {
        dependenteId: null,
        atletaNome: dto.atleta.nomeCompleto.trim(),
        atletaCpf: dto.atleta.cpf.replace(/\D/g, ''),
        atletaDataNascimento: new Date(dto.atleta.dataNascimento),
        atletaGenero: dto.atleta.genero,
        atletaPcd: dto.atleta.pcd ?? false,
      };
    }
    if (!pessoa) {
      throw new BadRequestException(
        'Complete seu perfil de pessoa física antes de se inscrever.',
      );
    }
    return {
      dependenteId: null,
      atletaNome: pessoa.nomeCompleto,
      atletaCpf: pessoa.cpf,
      atletaDataNascimento: pessoa.dataNascimento,
      atletaGenero: pessoa.genero,
      atletaPcd: pessoa.pcd,
    };
  }

  /** Mesma regra de "quem corre" do carrinho, em todas as provas do combo. */
  private async garantirNaoInscrito(
    eventoIds: string[],
    atleta: { atletaNome: string; atletaCpf: string },
  ) {
    const cpf = atleta.atletaCpf;
    const existente = await this.prisma.inscricao.findFirst({
      where: {
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId: { in: eventoIds } } },
        OR: [
          { atletaCpf: cpf },
          { dependente: { cpf } },
          {
            atletaCpf: null,
            dependenteId: null,
            cliente: { pf: { cpf } },
          },
        ],
      },
      select: {
        categoria: {
          select: {
            modalidade: { select: { evento: { select: { nome: true } } } },
          },
        },
      },
    });
    if (existente) {
      throw new ConflictException(
        `${atleta.atletaNome} já tem inscrição confirmada em "${existente.categoria.modalidade.evento.nome}". Para a outra prova, faça a inscrição avulsa.`,
      );
    }
  }

  /** Categoria, distancia, evento e lote de cada etapa; falta em uma, para tudo. */
  async garantirVagas(
    db: Db,
    etapas: EtapaReservada[],
    ignorar: string[] = [],
  ) {
    for (const { evento, modalidade, categoria, lote } of etapas) {
      const limites: Array<[number | null, Prisma.InscricaoWhereInput]> = [
        [categoria?.capacidade ?? null, { categoriaId: categoria?.id }],
        [modalidade.capacidade, { categoria: { modalidadeId: modalidade.id } }],
        [
          evento.capacidade,
          { categoria: { modalidade: { eventoId: evento.id } } },
        ],
        [lote.quantidade, { loteId: lote.id }],
      ];
      for (const [limite, filtro] of limites) {
        if (limite === null) continue;
        const ocupadas = await db.inscricao.count({
          where: {
            ...filtro,
            status: OCUPA_VAGA,
            ...(ignorar.length ? { id: { notIn: ignorar } } : {}),
          },
        });
        if (ocupadas >= limite) {
          throw new BadRequestException(
            `Não há mais vagas em "${evento.nome}", então o combo não pode ser vendido. A outra prova pode ser comprada avulsa, se ainda houver vagas.`,
          );
        }
      }
    }
  }

  private async resolverPreco(
    db: Db,
    combo: ComboCompleto,
    opcaoId: string,
    atleta: { atletaDataNascimento: Date; atletaPcd: boolean },
    ignorar: string[] = [],
  ) {
    const vigente = await this.loteDaOpcao(db, combo, opcaoId, ignorar);
    const calculo = calcularValorCombo(combo, vigente.precos, {
      dataNascimento: atleta.atletaDataNascimento,
      pcd: atleta.atletaPcd,
    });
    if (!calculo.cobravel) {
      throw new BadRequestException(
        'O valor deste combo é menor do que o mínimo aceito no pagamento. Avise o organizador.',
      );
    }
    return { ...calculo, lote: vigente.lote };
  }

  /** Lote e precos que valem agora para a opcao; recusa se nao ha nenhum. */
  async loteDaOpcao(
    db: Db,
    combo: ComboCompleto,
    opcaoId: string,
    ignorar: string[] = [],
  ) {
    const contar = (filtro: Prisma.ComboCompraWhereInput) =>
      db.comboCompra.count({
        where: {
          ...filtro,
          itens: {
            some: { inscricao: { status: OCUPA_VAGA, id: { notIn: ignorar } } },
          },
        },
      });

    const opcao = combo.opcoes.find((o) => o.id === opcaoId)!;
    if (
      opcao.quantidade !== null &&
      (await contar({ opcaoId })) >= opcao.quantidade
    ) {
      throw new BadRequestException(`Os combos ${opcao.nome} esgotaram.`);
    }

    const vendidos = new Map<string, number>();
    for (const lote of combo.lotes) {
      if (lote.quantidade !== null) {
        vendidos.set(lote.id, await contar({ loteId: lote.id }));
      }
    }
    const vigente = loteVigente(combo, opcaoId, vendidos);
    if (!vigente) {
      throw new BadRequestException(
        'As vendas deste combo não estão abertas no momento.',
      );
    }
    return vigente;
  }
}
