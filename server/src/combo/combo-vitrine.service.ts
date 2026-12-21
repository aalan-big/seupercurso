import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { StatusInscricao } from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { InscricaoService } from '../inscricao/inscricao.service';
import { ComboCompraService } from './combo-compra.service';
import {
  COMBO_INCLUDE,
  descontoDoCombo,
  modalidadesDaOpcao,
  problemasDoCombo,
  type ComboCompleto,
} from './combo-regras';

/**
 * O que o site mostra do combo, sem login. So sai daqui o que esta listado: o
 * evento e o combo completos tem dado interno do organizador.
 *
 * A disponibilidade usa as mesmas conferencias da compra, para a tela nunca
 * oferecer o que o servidor vai recusar.
 */
@Injectable()
export class ComboVitrineService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly compra: ComboCompraService,
    private readonly inscricaoService: InscricaoService,
  ) {}

  /** Combos a venda que incluem a prova, para o aviso na pagina dela. */
  async listarDoEvento(eventoId: string) {
    const combos = await this.prisma.combo.findMany({
      where: {
        ativo: true,
        organizador: { combosLiberados: true },
        etapas: { some: { eventoId } },
      },
      include: COMBO_INCLUDE,
      orderBy: { createdAt: 'asc' },
    });

    const aVenda = await Promise.all(
      combos.map(async (combo) => {
        if (problemasDoCombo(combo).length > 0) return null;
        const opcoes = await this.montarOpcoes(combo);
        const totais = opcoes.flatMap((o) => (o.disponivel ? [o.total] : []));
        if (totais.length === 0) return null;
        return {
          id: combo.id,
          nome: combo.nome,
          valorApartirDe: Math.min(...totais),
          eventos: combo.etapas.map(({ evento }) => ({
            id: evento.id,
            nome: evento.nome,
            dataInicio: evento.dataInicio,
          })),
        };
      }),
    );
    return aVenda.filter((c) => c !== null);
  }

  async detalhar(comboId: string) {
    const combo = await this.prisma.combo.findUnique({
      where: { id: comboId },
      include: COMBO_INCLUDE,
    });
    if (!combo?.ativo || !combo.organizador.combosLiberados) {
      throw new NotFoundException('Combo não encontrado.');
    }

    const impedido = problemasDoCombo(combo).length > 0;
    await this.garantirCategoriaPadrao(combo);
    const opcoes = await this.montarOpcoes(combo);
    const modelos = await this.prisma.modeloCamisa.findMany({
      where: {
        ativo: true,
        eventoId: { in: combo.etapas.map((e) => e.eventoId) },
      },
      select: {
        id: true,
        eventoId: true,
        nome: true,
        descricao: true,
        fotoFrenteUrl: true,
        fotoVersoUrl: true,
        ordem: true,
      },
      orderBy: [{ ordem: 'asc' }, { createdAt: 'asc' }],
    });

    const agora = new Date();
    const eventos = combo.etapas.map((e) => e.evento);
    const { dataInicio, ...desconto } = descontoDoCombo(combo);
    return {
      id: combo.id,
      nome: combo.nome,
      descricao: combo.descricao,
      disponivel: !impedido && opcoes.some((o) => o.disponivel),
      // Nenhum lote aberto e um por abrir: a tela diz quando, em vez de
      // parecer esgotado.
      vendasAbremEm:
        impedido ||
        combo.lotes.some((l) => l.inicioVenda <= agora && l.fimVenda >= agora)
          ? null
          : (combo.lotes.find((l) => l.inicioVenda > agora)?.inicioVenda ??
            null),
      aceitaPix: eventos.every((e) => e.aceitaPix),
      aceitaCartao: eventos.every((e) => e.aceitaCartao),
      comissaoPagaPeloAtleta: eventos.every((e) => e.comissaoPagaPeloAtleta),
      ...desconto,
      /** Data em que se conta a idade do desconto do idoso. */
      dataReferenciaDesconto: dataInicio,
      eventos: eventos.map((e) => ({
        id: e.id,
        nome: e.nome,
        dataInicio: e.dataInicio,
        local: e.local,
        cidade: e.cidade,
        estado: e.estado,
        bannerUrl: e.bannerUrl,
        regulamentoUrl: e.regulamentoUrl,
        possuiCamisa: e.possuiCamisa,
        camisaOpcional: e.camisaOpcional,
        valorCamisaOpcional: e.valorCamisaOpcional,
        modelosCamisa: modelos.filter((m) => m.eventoId === e.id),
      })),
      opcoes: impedido
        ? opcoes.map((o) => ({
            ...o,
            disponivel: false,
            motivo: 'Este combo não está à venda no momento.',
          }))
        : opcoes,
    };
  }

  private async montarOpcoes(combo: ComboCompleto) {
    const escolhas = combo.opcoes.flatMap(
      (o) => modalidadesDaOpcao(combo, o.id) ?? [],
    );
    const categorias = await this.categoriasDe(
      escolhas.flatMap((e) => e.etapas.map((x) => x.modalidade.id)),
    );

    return Promise.all(
      escolhas.map(async ({ opcao, etapas }) => {
        const situacao = await this.conferir(combo, opcao.id, etapas);
        const detalhes = etapas.map(({ evento, modalidade }, i) => ({
          eventoId: evento.id,
          valor: situacao.precos?.[i] ?? null,
          modalidade: {
            id: modalidade.id,
            nome: modalidade.nome,
            distanciaKm: modalidade.distanciaKm,
            descricao: modalidade.descricao,
          },
          categorias: categorias.filter(
            (c) => c.modalidadeId === modalidade.id,
          ),
        }));
        const lotada = etapas.find((_, i) =>
          detalhes[i].categorias.every((c) => c.esgotada),
        );
        const motivo =
          situacao.motivo ??
          (lotada ? `Não há mais vagas em "${lotada.evento.nome}".` : null);
        const total = (situacao.precos ?? []).reduce((a, b) => a + b, 0);
        return {
          id: opcao.id,
          nome: opcao.nome,
          disponivel: motivo === null,
          motivo,
          loteNome: situacao.loteNome,
          total: Number(total.toFixed(2)),
          etapas: detalhes,
        };
      }),
    );
  }

  /** Preco de agora e, se nao da para vender, por que. */
  private async conferir(
    combo: ComboCompleto,
    opcaoId: string,
    etapas: NonNullable<ReturnType<typeof modalidadesDaOpcao>>['etapas'],
  ): Promise<{
    precos: number[] | null;
    loteNome: string | null;
    motivo: string | null;
  }> {
    let precos: number[] | null = null;
    let loteNome: string | null = null;
    try {
      const vigente = await this.compra.loteDaOpcao(
        this.prisma,
        combo,
        opcaoId,
      );
      precos = vigente.precos;
      loteNome = vigente.lote.nome;
      for (const { evento, modalidade } of etapas) {
        const lote = await this.inscricaoService.resolverLoteDisponivel(
          evento.id,
          modalidade.id,
        );
        await this.compra.garantirVagas(this.prisma, [
          { evento, modalidade, lote },
        ]);
      }
      return { precos, loteNome, motivo: null };
    } catch (e) {
      // So a recusa prevista vira aviso; banco fora do ar continua sendo erro.
      if (!(e instanceof BadRequestException)) throw e;
      return { precos, loteNome, motivo: e.message };
    }
  }

  private async categoriasDe(modalidadeIds: string[]) {
    const categorias = await this.prisma.categoria.findMany({
      // Servidor Publico nao entra em combo (ver ComboCompraService).
      where: { modalidadeId: { in: modalidadeIds }, servidorPublico: false },
      select: {
        id: true,
        modalidadeId: true,
        nome: true,
        idadeMinima: true,
        idadeMaxima: true,
        genero: true,
        pcd: true,
        capacidade: true,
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
    });
    return categorias.map(({ capacidade, _count, ...c }) => ({
      ...c,
      esgotada: capacidade !== null && _count.inscricoes >= capacidade,
    }));
  }

  /**
   * Distancia sem categoria ganha a "Geral", como ja acontece ao abrir a pagina
   * da prova; sem ela o atleta nao teria o que escolher.
   */
  private async garantirCategoriaPadrao(combo: ComboCompleto) {
    const ids = combo.opcoes.flatMap((o) =>
      o.etapas.map((e) => e.modalidadeId),
    );
    const semCategoria = await this.prisma.modalidade.findMany({
      where: { id: { in: ids }, categorias: { none: {} } },
      select: { id: true },
    });
    for (const { id } of semCategoria) {
      // Dois visitantes abrindo o combo juntos criavam duas "Geral". Com a
      // trava, o segundo espera e ja encontra a categoria do primeiro.
      await this.prisma.$transaction(async (tx) => {
        const chave = `categoria-padrao:${id}`;
        await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${chave}))) AS trava`;
        const existentes = await tx.categoria.count({ where: { modalidadeId: id } });
        if (existentes > 0) return;
        await tx.categoria.create({
          data: { modalidadeId: id, nome: 'Geral', genero: 'LIVRE', pcd: false },
        });
      });
    }
  }
}
