import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { randomInt } from 'crypto';
import type { Prisma } from '../generated/prisma/client';
import {
  StatusGanhadorSorteio,
  StatusInscricao,
} from '../generated/prisma/enums';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { EMAIL_CONTA_IMPORTACAO } from '../common/conta-importacao';
import { CriarSorteioDto } from './dto/criar-sorteio.dto';

/** Nomes que a tela do telao embaralha antes de mostrar o ganhador. */
const MAX_NOMES_ANIMACAO = 40;

type Db = Prisma.TransactionClient | PrismaService;

const SELECT_INSCRICAO = {
  id: true,
  numeroPeito: true,
  atletaNome: true,
  atletaEmail: true,
  dependente: { select: { nomeCompleto: true } },
  cliente: {
    select: {
      pf: { select: { nomeCompleto: true } },
      usuario: { select: { email: true } },
    },
  },
  categoria: { select: { nome: true, modalidade: { select: { nome: true } } } },
} as const;

type InscricaoSorteio = Prisma.InscricaoGetPayload<{
  select: typeof SELECT_INSCRICAO;
}>;

const INCLUDE_SORTEIO = {
  ganhadores: {
    orderBy: { sorteadoEm: 'asc' as const },
    include: { inscricao: { select: SELECT_INSCRICAO } },
  },
};

type SorteioCompleto = Prisma.SorteioGetPayload<{
  include: typeof INCLUDE_SORTEIO;
}>;

function nomeDoAtleta(i: InscricaoSorteio): string {
  return (
    i.dependente?.nomeCompleto ||
    i.atletaNome ||
    i.cliente.pf?.nomeCompleto ||
    'Atleta'
  ).trim();
}

/** Primeiro e ultimo nome, para a animacao do telao. */
function nomeCurto(nome: string): string {
  const partes = nome.split(/\s+/).filter(Boolean);
  if (partes.length <= 2) return partes.join(' ');
  return `${partes[0]} ${partes[partes.length - 1]}`;
}

/** Inscricao importada fica na conta interna: o e-mail certo e o da planilha. */
function emailDoAtleta(i: InscricaoSorteio): string | null {
  const email = i.cliente.usuario.email;
  if (email === EMAIL_CONTA_IMPORTACAO) return i.atletaEmail || null;
  return email || null;
}

/**
 * Sorteio de brinde do organizador. O ganhador sai no servidor, com numero
 * aleatorio criptografico, nunca no navegador. Cada sorteio e travado por um
 * advisory lock: dois cliques (ou duas abas) nao tiram dois ganhadores para a
 * mesma vaga.
 */
@Injectable()
export class SorteioService {
  private readonly logger = new Logger(SorteioService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
  ) {}

  async listar(usuarioId: string, eventoId: string) {
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      usuarioId,
      eventoId,
    );

    const [sorteios, modalidades, totalConfirmados] = await Promise.all([
      this.prisma.sorteio.findMany({
        where: { eventoId },
        include: INCLUDE_SORTEIO,
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.modalidade.findMany({
        where: { eventoId },
        select: {
          id: true,
          nome: true,
          categorias: {
            select: { id: true, nome: true },
            orderBy: { nome: 'asc' },
          },
        },
        orderBy: { nome: 'asc' },
      }),
      this.prisma.inscricao.count({
        where: {
          categoria: { modalidade: { eventoId } },
          status: StatusInscricao.CONFIRMADA,
        },
      }),
    ]);

    const comDisponiveis = await Promise.all(
      sorteios.map(async (s) => ({
        ...this.formatarSorteio(s),
        participantesDisponiveis: await this.prisma.inscricao.count({
          where: this.wherePool(s),
        }),
      })),
    );

    return {
      evento: { id: evento.id, nome: evento.nome },
      modalidades,
      totalConfirmados,
      sorteios: comDisponiveis,
    };
  }

  async obter(usuarioId: string, eventoId: string, sorteioId: string) {
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      usuarioId,
      eventoId,
    );
    const sorteio = await this.getSorteioOuFalhar(
      this.prisma,
      eventoId,
      sorteioId,
    );
    return {
      evento: { id: evento.id, nome: evento.nome },
      sorteio: {
        ...this.formatarSorteio(sorteio),
        participantesDisponiveis: await this.prisma.inscricao.count({
          where: this.wherePool(sorteio),
        }),
      },
    };
  }

  async criar(usuarioId: string, eventoId: string, dto: CriarSorteioDto) {
    await this.getEventoDoOrganizadorOuFalhar(usuarioId, eventoId);

    const brinde = dto.brinde.replace(/\s+/g, ' ').trim();
    if (!brinde) throw new BadRequestException('Informe o brinde.');

    let modalidadeId: string | null = null;
    let modalidadeNome: string | null = null;
    let categoriaId: string | null = null;
    let categoriaNome: string | null = null;

    if (dto.categoriaId) {
      const categoria = await this.prisma.categoria.findUnique({
        where: { id: dto.categoriaId },
        select: {
          id: true,
          nome: true,
          modalidade: { select: { id: true, nome: true, eventoId: true } },
        },
      });
      if (!categoria || categoria.modalidade.eventoId !== eventoId) {
        throw new BadRequestException('Categoria não encontrada neste evento.');
      }
      if (dto.modalidadeId && dto.modalidadeId !== categoria.modalidade.id) {
        throw new BadRequestException('A categoria não é dessa modalidade.');
      }
      categoriaId = categoria.id;
      categoriaNome = categoria.nome;
      modalidadeId = categoria.modalidade.id;
      modalidadeNome = categoria.modalidade.nome;
    } else if (dto.modalidadeId) {
      const modalidade = await this.prisma.modalidade.findUnique({
        where: { id: dto.modalidadeId },
        select: { id: true, nome: true, eventoId: true },
      });
      if (!modalidade || modalidade.eventoId !== eventoId) {
        throw new BadRequestException(
          'Modalidade não encontrada neste evento.',
        );
      }
      modalidadeId = modalidade.id;
      modalidadeNome = modalidade.nome;
    }

    await this.prisma.sorteio.create({
      data: {
        eventoId,
        brinde,
        quantidade: dto.quantidade ?? 1,
        modalidadeId,
        modalidadeNome,
        categoriaId,
        categoriaNome,
        excluirGanhadoresAnteriores: dto.excluirGanhadoresAnteriores ?? true,
      },
    });

    return this.listar(usuarioId, eventoId);
  }

  /** So sorteio sem ninguem sorteado: depois disso ele vira registro. */
  async remover(usuarioId: string, eventoId: string, sorteioId: string) {
    await this.getEventoDoOrganizadorOuFalhar(usuarioId, eventoId);
    const sorteio = await this.getSorteioOuFalhar(
      this.prisma,
      eventoId,
      sorteioId,
    );
    if (sorteio.ganhadores.length > 0) {
      throw new BadRequestException(
        'Este sorteio já tem ganhador e fica registrado. Não é possível removê-lo.',
      );
    }
    await this.prisma.sorteio.delete({ where: { id: sorteioId } });
    return this.listar(usuarioId, eventoId);
  }

  /** Tira o proximo ganhador do brinde. */
  async sortear(usuarioId: string, eventoId: string, sorteioId: string) {
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      usuarioId,
      eventoId,
    );

    const resultado = await this.prisma.$transaction(async (tx) => {
      await this.travar(tx, sorteioId);
      const sorteio = await this.getSorteioOuFalhar(tx, eventoId, sorteioId);

      const vigentes = sorteio.ganhadores.filter(
        (g) => g.status === StatusGanhadorSorteio.GANHADOR,
      ).length;
      if (vigentes >= sorteio.quantidade) {
        throw new BadRequestException(
          sorteio.quantidade === 1
            ? 'Este brinde já foi sorteado.'
            : `Os ${sorteio.quantidade} brindes já foram sorteados.`,
        );
      }

      return this.tirarGanhador(tx, sorteio);
    });

    void this.avisarGanhador(
      resultado.inscricao,
      evento.nome,
      resultado.brinde,
    );

    return this.montarResposta(usuarioId, eventoId, sorteioId, resultado);
  }

  /**
   * Ganhador nao estava presente: fica registrado como ausente, sai outro no
   * lugar (entre quem ainda nao foi sorteado neste brinde) e os dois recebem
   * e-mail. Sem outro atleta para sortear nada muda.
   */
  async ressortear(
    usuarioId: string,
    eventoId: string,
    sorteioId: string,
    ganhadorId: string,
  ) {
    const evento = await this.getEventoDoOrganizadorOuFalhar(
      usuarioId,
      eventoId,
    );

    const { novo, ausente } = await this.prisma.$transaction(async (tx) => {
      await this.travar(tx, sorteioId);
      const sorteio = await this.getSorteioOuFalhar(tx, eventoId, sorteioId);

      const anterior = sorteio.ganhadores.find((g) => g.id === ganhadorId);
      if (!anterior) {
        throw new NotFoundException('Ganhador não encontrado neste sorteio.');
      }
      if (anterior.status !== StatusGanhadorSorteio.GANHADOR) {
        throw new BadRequestException(
          'Este ganhador já foi marcado como ausente.',
        );
      }

      await tx.sorteioGanhador.update({
        where: { id: anterior.id },
        data: { status: StatusGanhadorSorteio.AUSENTE, ausenteEm: new Date() },
      });

      // O pool ja exclui todo mundo deste sorteio, inclusive o ausente.
      const novo = await this.tirarGanhador(tx, sorteio);
      return { novo, ausente: anterior.inscricao };
    });

    void this.avisarGanhador(novo.inscricao, evento.nome, novo.brinde);
    void this.avisarAusente(ausente, evento.nome, novo.brinde);

    return this.montarResposta(usuarioId, eventoId, sorteioId, novo);
  }

  // ---------------------------------------------------------------------------

  private async tirarGanhador(tx: Db, sorteio: SorteioCompleto) {
    const pool = await tx.inscricao.findMany({
      where: this.wherePool(sorteio),
      select: SELECT_INSCRICAO,
      orderBy: { id: 'asc' },
    });

    if (pool.length === 0) {
      throw new BadRequestException(
        'Não há mais atletas confirmados para sortear com esse filtro.',
      );
    }

    const escolhido = pool[randomInt(pool.length)];

    const ganhador = await tx.sorteioGanhador.create({
      data: { sorteioId: sorteio.id, inscricaoId: escolhido.id },
    });

    return {
      ganhadorId: ganhador.id,
      brinde: sorteio.brinde,
      inscricao: escolhido,
      nomesAnimacao: this.nomesParaAnimacao(pool, escolhido.id),
    };
  }

  /** Amostra aleatoria do pool (sem o ganhador) para a tela embaralhar. */
  private nomesParaAnimacao(
    pool: InscricaoSorteio[],
    ganhadorId: string,
  ): string[] {
    const outros = pool.filter((p) => p.id !== ganhadorId);
    for (let i = outros.length - 1; i > 0; i--) {
      const j = randomInt(i + 1);
      [outros[i], outros[j]] = [outros[j], outros[i]];
    }
    return outros
      .slice(0, MAX_NOMES_ANIMACAO)
      .map((p) => nomeCurto(nomeDoAtleta(p)));
  }

  private wherePool(sorteio: {
    id: string;
    eventoId: string;
    modalidadeId: string | null;
    categoriaId: string | null;
    excluirGanhadoresAnteriores: boolean;
  }): Prisma.InscricaoWhereInput {
    const jaSorteados: Prisma.SorteioGanhadorWhereInput[] = [
      { sorteioId: sorteio.id },
    ];
    if (sorteio.excluirGanhadoresAnteriores) {
      jaSorteados.push({
        status: StatusGanhadorSorteio.GANHADOR,
        sorteio: { eventoId: sorteio.eventoId },
      });
    }

    return {
      status: StatusInscricao.CONFIRMADA,
      ...(sorteio.categoriaId ? { categoriaId: sorteio.categoriaId } : {}),
      categoria: {
        modalidade: { eventoId: sorteio.eventoId },
        ...(sorteio.modalidadeId ? { modalidadeId: sorteio.modalidadeId } : {}),
      },
      sorteiosGanhos: { none: { OR: jaSorteados } },
    };
  }

  private async montarResposta(
    usuarioId: string,
    eventoId: string,
    sorteioId: string,
    resultado: {
      ganhadorId: string;
      inscricao: InscricaoSorteio;
      nomesAnimacao: string[];
    },
  ) {
    const { sorteio } = await this.obter(usuarioId, eventoId, sorteioId);
    return {
      ganhador: sorteio.ganhadores.find((g) => g.id === resultado.ganhadorId)!,
      nomesAnimacao: resultado.nomesAnimacao,
      sorteio,
    };
  }

  private formatarSorteio(s: SorteioCompleto) {
    const ganhadores = s.ganhadores.map((g) => ({
      id: g.id,
      status: g.status,
      sorteadoEm: g.sorteadoEm,
      ausenteEm: g.ausenteEm,
      nome: nomeDoAtleta(g.inscricao),
      numeroPeito: g.inscricao.numeroPeito,
      modalidade: g.inscricao.categoria.modalidade.nome,
      categoria: g.inscricao.categoria.nome,
    }));
    return {
      id: s.id,
      brinde: s.brinde,
      quantidade: s.quantidade,
      modalidadeId: s.modalidadeId,
      modalidadeNome: s.modalidadeNome,
      categoriaId: s.categoriaId,
      categoriaNome: s.categoriaNome,
      excluirGanhadoresAnteriores: s.excluirGanhadoresAnteriores,
      createdAt: s.createdAt,
      sorteados: ganhadores.filter(
        (g) => g.status === StatusGanhadorSorteio.GANHADOR,
      ).length,
      ganhadores,
    };
  }

  private async avisarGanhador(
    i: InscricaoSorteio,
    nomeEvento: string,
    brinde: string,
  ) {
    const email = emailDoAtleta(i);
    if (!email) return;
    try {
      await this.emailService.enviarGanhadorSorteio({
        email,
        nomeAtleta: nomeDoAtleta(i),
        nomeEvento,
        brinde,
      });
    } catch (err: any) {
      this.logger.error(
        `Falha ao avisar ganhador do sorteio (${i.id}): ${err?.message ?? err}`,
      );
    }
  }

  private async avisarAusente(
    i: InscricaoSorteio,
    nomeEvento: string,
    brinde: string,
  ) {
    const email = emailDoAtleta(i);
    if (!email) return;
    try {
      await this.emailService.enviarSorteioRefeitoAusente({
        email,
        nomeAtleta: nomeDoAtleta(i),
        nomeEvento,
        brinde,
      });
    } catch (err: any) {
      this.logger.error(
        `Falha ao avisar ausente do sorteio (${i.id}): ${err?.message ?? err}`,
      );
    }
  }

  private async travar(tx: Db, sorteioId: string) {
    await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${`sorteio:${sorteioId}`}))) AS trava`;
  }

  private async getSorteioOuFalhar(
    db: Db,
    eventoId: string,
    sorteioId: string,
  ) {
    const sorteio = await db.sorteio.findUnique({
      where: { id: sorteioId },
      include: INCLUDE_SORTEIO,
    });
    if (!sorteio || sorteio.eventoId !== eventoId) {
      throw new NotFoundException('Sorteio não encontrado.');
    }
    return sorteio;
  }

  private async getEventoDoOrganizadorOuFalhar(
    usuarioId: string,
    eventoId: string,
  ) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { usuarioId },
      include: { organizador: true },
    });
    if (!cliente?.organizador) {
      throw new ForbiddenException(
        'Apenas organizadores podem fazer sorteios.',
      );
    }
    const evento = await this.prisma.evento.findUnique({
      where: { id: eventoId },
    });
    if (!evento || evento.organizadorId !== cliente.organizador.id) {
      throw new NotFoundException(
        'Evento não encontrado ou não pertence a você.',
      );
    }
    return evento;
  }
}
