import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { access } from 'fs/promises';
import { join } from 'path';
import { PrismaService } from '../prisma/prisma.service';
import {
  MetodoPagamento,
  StatusDocumentoIdoso,
  StatusInscricao,
  StatusPagamento,
} from '../generated/prisma/enums';
import {
  calcularValorInscricao,
  calcularValoresInscricao,
} from '../common/calcular-valor-inscricao';
import { calcularIdade } from '../common/calcular-idade';
import {
  EventoDescontoPerfil,
  resolverDescontoPerfil,
} from '../common/desconto-perfil';
import { contarUsosCupom } from '../common/contar-usos-cupom';
import { formatarDataHoraBrasilia } from '../common/formatar-data-brasilia';
import { provaJaPassou } from '../common/dia-da-prova';
import { percentualComissaoDoEvento } from '../common/comissao-do-evento';
import {
  FILTRO_SERVIDOR_EM_USO,
  FILTRO_SERVIDOR_LIVRE,
  servidorEstaEmUso,
} from '../common/servidor-publico-em-uso';
import {
  FILTRO_FUNCIONARIO_EM_USO,
  FILTRO_FUNCIONARIO_LIVRE,
  funcionarioEstaEmUso,
} from '../common/funcionario-empresa-em-uso';
import { nomesConferem } from '../common/nomes-conferem';
import {
  filtroVagaGratuitaEmUso,
  mensagemVagasGratuitasEsgotadas,
} from '../common/evento-gratuito';
import { CreateInscricaoDto } from './dto/create-inscricao.dto';
import { CreateInscricaoBatchDto } from './dto/create-inscricao-batch.dto';
import { ValidarServidorDto } from './dto/validar-servidor.dto';
import { ValidarFuncionarioDto } from './dto/validar-funcionario.dto';
import { EmailService } from '../email/email.service';
import { TentativaAnteriorService } from '../pagamento/tentativa-anterior.service';

/** Equipe digitada na compra: sem espacos sobrando; vazia vira null. */
export function normalizarEquipe(equipe?: string | null): string | null {
  const limpa = (equipe ?? '').replace(/\s+/g, ' ').trim().slice(0, 60);
  return limpa || null;
}

@Injectable()
export class InscricaoService {
  private readonly logger = new Logger(InscricaoService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly emailService: EmailService,
    private readonly tentativaAnterior: TentativaAnteriorService,
  ) {}

  async create(usuarioId: string, dto: CreateInscricaoDto) {
    const cliente = await this.getClienteComPfOuFalhar(usuarioId);
    const clienteId = cliente.id;

    const categoria = await this.prisma.categoria.findUnique({
      where: { id: dto.categoriaId },
      include: { modalidade: { include: { evento: true } } },
    });
    if (!categoria) {
      throw new NotFoundException('Categoria não encontrada.');
    }

    // A validacao da matricula so existe no carrinho (createBatch). Por aqui a
    // categoria de servidor seria cobrada a preco cheio sem conferir a lista.
    if (categoria.servidorPublico) {
      throw new BadRequestException(
        'Inscrições na categoria Servidor Público são feitas pela página do evento.',
      );
    }
    // Mesmo motivo: o limite de vagas gratuitas so e conferido no carrinho.
    if (categoria.modalidade.evento.eventoGratuito) {
      throw new BadRequestException(
        'As inscrições gratuitas deste evento são feitas pela página do evento.',
      );
    }

    this.validarElegibilidadeCategoria(
      categoria,
      cliente.pf,
      categoria.modalidade.evento.dataInicio,
    );

    await this.garantirVagaNaCategoria(categoria.id, categoria.capacidade);
    await this.garantirVagaNaModalidade(
      categoria.modalidadeId,
      categoria.modalidade.capacidade,
    );
    await this.garantirVagaNoEvento(
      categoria.modalidade.eventoId,
      categoria.modalidade.evento.capacidade,
    );

    const loteRequisitado = await this.prisma.lote.findUnique({
      where: { id: dto.loteId },
    });
    if (!loteRequisitado) {
      throw new NotFoundException('Lote não encontrado.');
    }

    if (categoria.modalidade.eventoId !== loteRequisitado.eventoId) {
      throw new BadRequestException(
        'A categoria e o lote precisam ser do mesmo evento.',
      );
    }

    const lote = await this.resolverLoteDisponivel(
      loteRequisitado.eventoId,
      categoria.modalidadeId,
    );

    const inscricaoPendenteAnterior = await this.prisma.inscricao.findFirst({
      where: {
        clienteId,
        status: StatusInscricao.PENDENTE_PAGAMENTO,
        categoria: { modalidade: { eventoId: lote.eventoId } },
      },
      include: { comboItem: true },
    });

    if (inscricaoPendenteAnterior?.comboItem) {
      throw new ConflictException(
        'Você tem um combo aguardando pagamento que inclui esta prova. Pague ou cancele o combo em "Meus Eventos" antes de continuar.',
      );
    }
    if (inscricaoPendenteAnterior) {
      // Se havia uma tentativa pendente anterior não paga, cancela para liberar a vaga e o cupom
      await this.prisma.inscricao.update({
        where: { id: inscricaoPendenteAnterior.id },
        data: { status: StatusInscricao.CANCELADA },
      });
    }

    const inscricaoConfirmada = await this.prisma.inscricao.findFirst({
      where: {
        clienteId,
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId: lote.eventoId } },
      },
    });
    if (inscricaoConfirmada) {
      throw new ConflictException(
        'Você já tem uma inscrição confirmada e paga para este evento.',
      );
    }

    const cupomId = dto.cupomCodigo
      ? await this.resolverCupomOuFalhar(lote.eventoId, dto.cupomCodigo, clienteId)
      : null;

    // validarElegibilidadeCategoria ja barrou perfil sem PF; o `!` so repete
    // isso para o compilador.
    const documentoDesconto = await this.resolverDocumentoDesconto(
      categoria.modalidade.evento,
      { dataNascimento: cliente.pf!.dataNascimento, pcd: cliente.pf!.pcd },
      cliente.pf!.nomeCompleto,
      dto.documentoIdosoUrl,
      !categoria.servidorPublico,
    );
    const documentoIdosoUrl = documentoDesconto.url;

    const evento = categoria.modalidade.evento;
    const querCamisa =
      evento.possuiCamisa && (!evento.camisaOpcional || !!dto.incluiCamisa);

    const valor = await calcularValorInscricao(this.prisma, {
      loteId: lote.id,
      modalidadeId: categoria.modalidadeId,
      clienteId,
      eventoId: lote.eventoId,
      cupomId,
      incluiCamisa: querCamisa,
      atletaPcd: documentoDesconto.pcd,
    });

    const modeloCamisaId = querCamisa
      ? await this.resolverModeloCamisa(lote.eventoId, dto.modeloCamisaId)
      : null;

    const inscricao = await this.prisma.$transaction(async (tx) => {
      if (cupomId) {
        await tx.cupom.update({
          where: { id: cupomId },
          data: { usosAtuais: { increment: 1 } },
        });
      }

      return tx.inscricao.create({
        data: {
          clienteId,
          categoriaId: dto.categoriaId,
          loteId: lote.id,
          cupomId,
          incluiCamisa: querCamisa,
          valorCamisa:
            evento.camisaOpcional && querCamisa && evento.valorCamisaOpcional
              ? evento.valorCamisaOpcional
              : null,
          modeloCamisaId,
          tamanhoCamisa: querCamisa ? dto.tamanhoCamisa || null : null,
          documentoIdosoUrl,
          documentoIdosoStatus: documentoIdosoUrl
            ? StatusDocumentoIdoso.PENDENTE
            : null,
          descontoPcd: documentoDesconto.pcd,
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        },
      });
    });

    return { ...inscricao, valor };
  }

  async validarServidor(dto: ValidarServidorDto) {
    const cpfLimpo = dto.cpf.replace(/\D/g, '');
    const matriculaLimpa = dto.matricula.trim();

    const evento = await this.prisma.evento.findUnique({
      where: { id: dto.eventoId },
      select: { permiteServidorPublico: true, vagasServidorPublico: true, nome: true },
    });

    if (!evento) {
      throw new NotFoundException('Evento não encontrado.');
    }

    if (!evento.permiteServidorPublico) {
      throw new BadRequestException('A categoria de servidor público com isenção não está liberada para este evento.');
    }

    // Checa se o limite de vagas gratuitas já foi atingido
    if (evento.vagasServidorPublico !== null) {
      const vagasUtilizadas = await this.prisma.servidorPublico.count({
        where: { eventoId: dto.eventoId, ...FILTRO_SERVIDOR_EM_USO },
      });
      if (vagasUtilizadas >= evento.vagasServidorPublico) {
        throw new BadRequestException(
          `O limite de vagas gratuitas para servidores públicos neste evento (${evento.vagasServidorPublico} vagas) já foi esgotado.`,
        );
      }
    }

    const servidor = await this.prisma.servidorPublico.findFirst({
      where: {
        eventoId: dto.eventoId,
        cpf: cpfLimpo,
        matricula: { equals: matriculaLimpa, mode: 'insensitive' },
      },
      include: { inscricao: { select: { status: true } } },
    });

    if (!servidor) {
      throw new NotFoundException(
        'Matrícula ou CPF não localizados na lista oficial de servidores públicos deste evento.',
      );
    }

    if (servidorEstaEmUso(servidor)) {
      throw new ConflictException(
        'Esta matrícula e CPF já foram utilizados para uma inscrição gratuita neste evento.',
      );
    }

    // Sem o nome: a resposta confirmaria a identidade de quem esta na lista
    // para qualquer um que acertasse CPF + matricula.
    return {
      valido: true,
      matricula: servidor.matricula,
      mensagem: 'Matrícula confirmada. Inscrição 100% gratuita liberada.',
    };
  }

  async validarFuncionario(usuarioId: string, dto: ValidarFuncionarioDto) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);
    const evento = await this.prisma.evento.findUnique({
      where: { id: dto.eventoId },
      select: {
        id: true,
        permiteFuncionarios: true,
        percentualFuncionarios: true,
        vagasFuncionarios: true,
      },
    });
    if (!evento) {
      throw new NotFoundException('Evento não encontrado.');
    }

    const { funcionario, percentual } = await this.resolverFuncionarioOuFalhar(
      evento,
      dto.matricula,
      { nome: dto.nome.trim(), cpf: dto.cpf.replace(/\D/g, '') },
      clienteId,
    );

    // Sem o nome da lista, pelo mesmo motivo do servidor publico.
    return {
      valido: true,
      matricula: funcionario.matricula,
      percentual,
      mensagem: `Contrato confirmado. Desconto de ${percentual}% liberado.`,
    };
  }

  // Nao exige mais e-mail confirmado: em 24/09 metade das tentativas de compra
  // parava nessa trava (189 contas sem confirmar em 3 dias). O pagamento passa
  // pelo Mercado Pago de qualquer jeito; o e-mail certo e conferido na tela de
  // pagamento, e o voucher fica sempre em "Meus Eventos".
  async createBatch(usuarioId: string, dto: CreateInscricaoBatchDto) {
    const cliente = await this.getClienteComPfOuFalhar(usuarioId);
    const clienteId = cliente.id;

    if (!dto.items || dto.items.length === 0) {
      throw new BadRequestException('Selecione ao menos um participante para a inscrição.');
    }

    // A vaga da tentativa nao paga da propria pessoa nao conta contra ela.
    const substituicao = await this.tentativaAnterior.avaliar(cliente, dto.items);
    const substituidas = substituicao.ids;

    const inscricoesParaCriar: Array<{
      categoriaId: string;
      loteId: string;
      cupomId: string | null;
      incluiCamisa?: boolean;
      valorCamisa?: any;
      modeloCamisaId?: string | null;
      tamanhoCamisa: string | null;
      dependenteId: string | null;
      atletaNome: string;
      atletaCpf: string;
      atletaDataNascimento: Date;
      atletaGenero: any;
      atletaPcd: boolean;
      documentoIdosoUrl: string | null;
      descontoPcd: boolean;
      valor: number;
      /** Base da taxa do site (ver calcularValoresInscricao). */
      baseComissao: number;
      isServidorPublico?: boolean;
      matriculaServidor?: string | null;
      servidorPublicoId?: string | null;
      isFuncionario?: boolean;
      matriculaFuncionario?: string | null;
      percentualFuncionario?: number | null;
      funcionarioEmpresaId?: string | null;
      inscricaoPendenteParaCancelar?: string | null;
      isGratuitoEvento?: boolean;
      equipe: string | null;
    }> = [];

    const cpfsNoCarrinho = new Set<string>();
    // Servidores ja aceitos neste carrinho: ainda nao estao no banco, entao a
    // contagem de vagas nao os enxerga sozinha.
    let servidoresNoCarrinho = 0;
    // Por evento com limite de vagas: a contagem e refeita dentro da transacao
    // com trava (ver abaixo).
    const vagasServidorPorEvento = new Map<string, { vagas: number; noCarrinho: number }>();
    // Mesma ideia para o limite de usos de cada cupom.
    const cuponsNoCarrinho = new Map<string, number>();
    // E para os contratos de funcionario (vagas e o mesmo contrato duas vezes).
    const funcionariosNoCarrinho = { quantidade: 0, matriculas: new Set<string>() };
    // Evento gratuito com limite: mesma contagem do servidor, refeita na
    // transacao com trava.
    const vagasGratuitasPorEvento = new Map<string, { vagas: number; noCarrinho: number }>();

    for (const item of dto.items) {
      let atletaNome: string;
      let atletaCpf: string;
      let atletaDataNascimento: Date;
      let atletaGenero: any;
      let atletaPcd = false;
      let dependenteId: string | null = null;

      if (item.dependenteId) {
        const dependente = await this.prisma.dependente.findFirst({
          where: { id: item.dependenteId, clienteId },
        });
        if (!dependente) {
          throw new NotFoundException(`Dependente informado não encontrado.`);
        }
        dependenteId = dependente.id;
        atletaNome = dependente.nomeCompleto;
        atletaCpf = dependente.cpf;
        atletaDataNascimento = dependente.dataNascimento;
        atletaGenero = dependente.genero;
        atletaPcd = dependente.pcd;
      } else if (item.atleta) {
        atletaNome = item.atleta.nomeCompleto.trim();
        atletaCpf = item.atleta.cpf.replace(/\D/g, '');
        atletaDataNascimento = new Date(item.atleta.dataNascimento);
        atletaGenero = item.atleta.genero;
        atletaPcd = item.atleta.pcd ?? false;
      } else {
        if (!cliente.pf) {
          throw new BadRequestException('Complete seu perfil de pessoa física antes de se inscrever.');
        }
        atletaNome = cliente.pf.nomeCompleto;
        atletaCpf = cliente.pf.cpf;
        atletaDataNascimento = cliente.pf.dataNascimento;
        atletaGenero = cliente.pf.genero;
        atletaPcd = cliente.pf.pcd;
      }

      if (cpfsNoCarrinho.has(atletaCpf)) {
        throw new ConflictException(`O atleta com CPF ${atletaCpf} foi adicionado mais de uma vez no mesmo pedido.`);
      }
      cpfsNoCarrinho.add(atletaCpf);

      const categoria = await this.prisma.categoria.findUnique({
        where: { id: item.categoriaId },
        include: { modalidade: { include: { evento: true } } },
      });
      if (!categoria) {
        throw new NotFoundException('Categoria não encontrada.');
      }

      this.validarElegibilidadeCategoria(
        categoria,
        { dataNascimento: atletaDataNascimento, genero: atletaGenero, pcd: atletaPcd },
        categoria.modalidade.evento.dataInicio,
      );

      await this.garantirVagaNaCategoria(
        categoria.id,
        categoria.capacidade,
        substituidas,
      );
      await this.garantirVagaNaModalidade(
        categoria.modalidadeId,
        categoria.modalidade.capacidade,
        substituidas,
      );
      await this.garantirVagaNoEvento(
        categoria.modalidade.eventoId,
        categoria.modalidade.evento.capacidade,
        substituidas,
      );

      const loteRequisitado = await this.prisma.lote.findUnique({
        where: { id: item.loteId },
      });
      if (!loteRequisitado) {
        throw new NotFoundException('Lote não encontrado.');
      }

      if (categoria.modalidade.eventoId !== loteRequisitado.eventoId) {
        throw new BadRequestException('A categoria e o lote precisam ser do mesmo evento.');
      }

      const lote = await this.resolverLoteDisponivel(
        loteRequisitado.eventoId,
        categoria.modalidadeId,
        substituidas,
      );

      // Checa se o mesmo atleta já tem inscrição confirmada no evento. O CPF de
      // quem comprou so vale quando a inscricao nao diz quem corre (inscricoes
      // antigas, sem atleta*/dependente): comprar para a filha nao pode bloquear
      // a mae de se inscrever.
      const jaInscrito = await this.prisma.inscricao.findFirst({
        where: {
          status: StatusInscricao.CONFIRMADA,
          categoria: { modalidade: { eventoId: lote.eventoId } },
          OR: [
            { atletaCpf: atletaCpf },
            { dependente: { cpf: atletaCpf } },
            {
              atletaCpf: null,
              dependenteId: null,
              cliente: { pf: { cpf: atletaCpf } },
            },
          ],
        },
      });
      if (jaInscrito) {
        throw new ConflictException(`O atleta ${atletaNome} (CPF ${atletaCpf}) já possui uma inscrição confirmada para este evento.`);
      }

      // Evento gratuito: tudo sai a R$ 0, entao cupom, servidor, funcionario e
      // documento de idoso/PCD nao entram.
      const eventoGratuito = categoria.modalidade.evento.eventoGratuito;
      if (eventoGratuito) {
        const vagas = categoria.modalidade.evento.vagasEventoGratuito;
        if (vagas !== null) {
          const eventoId = categoria.modalidade.eventoId;
          const atual = vagasGratuitasPorEvento.get(eventoId) ?? { vagas, noCarrinho: 0 };
          const usadas = await this.prisma.inscricao.count({
            where: filtroVagaGratuitaEmUso(eventoId),
          });
          if (usadas + atual.noCarrinho >= vagas) {
            throw new BadRequestException(mensagemVagasGratuitasEsgotadas(vagas));
          }
          atual.noCarrinho++;
          vagasGratuitasPorEvento.set(eventoId, atual);
        }
      }

      const cupomId = item.cupomCodigo && !eventoGratuito
        ? await this.resolverCupomOuFalhar(
            lote.eventoId,
            item.cupomCodigo,
            clienteId,
            cuponsNoCarrinho,
          )
        : null;
      if (cupomId) {
        cuponsNoCarrinho.set(cupomId, (cuponsNoCarrinho.get(cupomId) ?? 0) + 1);
      }

      let isServidorPublico = false;
      let matriculaServidor: string | null = null;
      let servidorPublicoId: string | null = null;

      // O servidor da lista disputa qualquer categoria de graca (Geral, faixa de
      // idade...). Na categoria marcada como Servidor Publico a matricula e
      // obrigatoria; nas demais, so conta se vier informada.
      if (!eventoGratuito && (categoria.servidorPublico || item.matriculaServidor)) {
        if (!categoria.modalidade.evento.permiteServidorPublico) {
          throw new BadRequestException('A categoria de servidor público com isenção não está liberada para este evento.');
        }

        if (!item.matriculaServidor) {
          throw new BadRequestException(`Informe a matrícula do servidor público para o atleta ${atletaNome}.`);
        }

        const matriculaLimpa = item.matriculaServidor.trim();

        if (categoria.modalidade.evento.vagasServidorPublico !== null) {
          const vagasUtilizadas = await this.prisma.servidorPublico.count({
            where: {
              eventoId: categoria.modalidade.eventoId,
              ...FILTRO_SERVIDOR_EM_USO,
              ...(substituidas.length ? { inscricaoId: { notIn: substituidas } } : {}),
            },
          });
          if (
            vagasUtilizadas + servidoresNoCarrinho >=
            categoria.modalidade.evento.vagasServidorPublico
          ) {
            throw new BadRequestException(
              `As vagas gratuitas para servidores públicos deste evento (${categoria.modalidade.evento.vagasServidorPublico} vagas) já foram esgotadas.`,
            );
          }
        }

        const servidor = await this.prisma.servidorPublico.findFirst({
          where: {
            eventoId: categoria.modalidade.eventoId,
            cpf: atletaCpf,
            matricula: { equals: matriculaLimpa, mode: 'insensitive' },
          },
          include: { inscricao: { select: { status: true } } },
        });

        if (!servidor) {
          throw new NotFoundException(
            `A matrícula "${matriculaLimpa}" com o CPF ${atletaCpf} não foi encontrada na lista oficial de servidores deste evento.`,
          );
        }

        if (
          servidorEstaEmUso(servidor) &&
          !(servidor.inscricaoId && substituidas.includes(servidor.inscricaoId))
        ) {
          throw new ConflictException(
            `A matrícula "${matriculaLimpa}" do servidor ${atletaNome} já foi utilizada para outra inscrição gratuita neste evento.`,
          );
        }

        isServidorPublico = true;
        matriculaServidor = servidor.matricula;
        servidorPublicoId = servidor.id;
        servidoresNoCarrinho++;

        const vagasEvento = categoria.modalidade.evento.vagasServidorPublico;
        if (vagasEvento !== null) {
          const eventoId = categoria.modalidade.eventoId;
          const atual = vagasServidorPorEvento.get(eventoId) ?? { vagas: vagasEvento, noCarrinho: 0 };
          atual.noCarrinho++;
          vagasServidorPorEvento.set(eventoId, atual);
        }
      }

      let isFuncionario = false;
      let matriculaFuncionario: string | null = null;
      let percentualFuncionario: number | null = null;
      let funcionarioEmpresaId: string | null = null;
      let inscricaoPendenteParaCancelar: string | null = null;

      // Desconto de funcionario: nao acumula com servidor, cupom nem idoso.
      if (!eventoGratuito && item.matriculaFuncionario?.trim()) {
        if (isServidorPublico) {
          throw new BadRequestException(
            `${atletaNome} já tem a isenção de servidor público; o desconto de funcionário não se aplica junto.`,
          );
        }
        if (cupomId) {
          throw new BadRequestException(
            `O desconto de funcionário não acumula com cupom. Remova o cupom para ${atletaNome}.`,
          );
        }

        const resolvido = await this.resolverFuncionarioOuFalhar(
          categoria.modalidade.evento,
          item.matriculaFuncionario,
          { nome: atletaNome, cpf: atletaCpf },
          clienteId,
          funcionariosNoCarrinho,
        );

        isFuncionario = true;
        matriculaFuncionario = resolvido.funcionario.matricula;
        percentualFuncionario = resolvido.percentual;
        funcionarioEmpresaId = resolvido.funcionario.id;
        inscricaoPendenteParaCancelar = resolvido.inscricaoPendenteParaCancelar;
        funcionariosNoCarrinho.quantidade++;
        funcionariosNoCarrinho.matriculas.add(matriculaFuncionario.toUpperCase());
      }

      // Servidor público tem isenção total (100% gratuito); não usufrui do
      // desconto do idoso e não deve ser obrigado a comprovar documento do idoso.
      // O funcionario tambem nao: o desconto dele substitui o do idoso.
      const documentoDesconto = await this.resolverDocumentoDesconto(
        categoria.modalidade.evento,
        { dataNascimento: atletaDataNascimento, pcd: atletaPcd },
        atletaNome,
        isFuncionario || eventoGratuito ? undefined : item.documentoIdosoUrl,
        !isServidorPublico && !isFuncionario && !eventoGratuito,
      );
      const documentoIdosoUrl = documentoDesconto.url;
      const descontoPcd = documentoDesconto.pcd;

      const evento = categoria.modalidade.evento;
      const querCamisa =
        evento.possuiCamisa && (!evento.camisaOpcional || !!item.incluiCamisa);

      let valor = 0;
      let baseComissao = 0;
      if (isServidorPublico || eventoGratuito) {
        valor = 0;
      } else {
        ({ valor, baseComissao } = await calcularValoresInscricao(this.prisma, {
          loteId: lote.id,
          modalidadeId: categoria.modalidadeId,
          clienteId,
          eventoId: lote.eventoId,
          cupomId,
          dataNascimentoAtleta: atletaDataNascimento,
          atletaPcd: descontoPcd,
          incluiCamisa: querCamisa,
          percentualFuncionario,
        }));
      }

      inscricoesParaCriar.push({
        categoriaId: item.categoriaId,
        loteId: lote.id,
        cupomId,
        incluiCamisa: querCamisa,
        valorCamisa:
          !eventoGratuito && evento.camisaOpcional && querCamisa && evento.valorCamisaOpcional
            ? evento.valorCamisaOpcional
            : null,
        modeloCamisaId: querCamisa
          ? await this.resolverModeloCamisa(lote.eventoId, item.modeloCamisaId)
          : null,
        tamanhoCamisa: querCamisa ? item.tamanhoCamisa || null : null,
        dependenteId,
        atletaNome,
        atletaCpf,
        atletaDataNascimento,
        atletaGenero,
        atletaPcd,
        documentoIdosoUrl,
        descontoPcd,
        valor,
        baseComissao,
        isServidorPublico,
        matriculaServidor,
        servidorPublicoId,
        isFuncionario,
        matriculaFuncionario,
        percentualFuncionario,
        funcionarioEmpresaId,
        inscricaoPendenteParaCancelar,
        isGratuitoEvento: eventoGratuito,
        equipe: normalizarEquipe(item.equipe),
      });
    }

    const valorTotal = inscricoesParaCriar.reduce((acc, i) => acc + i.valor, 0);
    // R$ 0 entra de graca (cupom de 100%, servidor isento, evento gratuito).
    // A taxa do site sai do valor pago, entao com R$ 0 ela tambem e zero; a
    // checagem fica como garantia caso a base da taxa volte a diferir do valor.
    const taxaSemValor =
      valorTotal === 0
        ? await this.taxaDoSiteNoPedido(inscricoesParaCriar, dto.items[0]?.categoriaId)
        : 0;
    const ehTotalmenteGratuito = valorTotal === 0 && taxaSemValor <= 0;

    // Depois de toda a validacao: se a compra for recusada antes daqui, a
    // tentativa antiga segue intacta.
    await this.tentativaAnterior.cancelarPix(substituicao);

    const resultado = await this.prisma.$transaction(async (tx) => {
      await this.tentativaAnterior.substituir(tx, clienteId, substituicao);

      // A checagem de vagas la de cima roda fora da transacao: duas compras na
      // ultima vaga passavam juntas e o evento fechava com 501. A trava por
      // evento faz as compras com servidor entrarem uma de cada vez, e a
      // contagem refeita aqui ja enxerga a que acabou de entrar. So pega quem
      // tem servidor num evento com limite; o resto do checkout nao espera.
      for (const eventoId of [...vagasServidorPorEvento.keys()].sort()) {
        const { vagas, noCarrinho } = vagasServidorPorEvento.get(eventoId)!;
        await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${eventoId}))) AS trava`;
        const vagasUtilizadas = await tx.servidorPublico.count({
          where: { eventoId, ...FILTRO_SERVIDOR_EM_USO },
        });
        if (vagasUtilizadas + noCarrinho > vagas) {
          throw new BadRequestException(
            `As vagas gratuitas para servidores públicos deste evento (${vagas} vagas) já foram esgotadas.`,
          );
        }
      }

      // Mesma trava para o evento gratuito: na ultima vaga, so uma compra
      // passa. Chave propria para nao misturar com a do servidor.
      for (const eventoId of [...vagasGratuitasPorEvento.keys()].sort()) {
        const { vagas, noCarrinho } = vagasGratuitasPorEvento.get(eventoId)!;
        const chave = `evento-gratuito:${eventoId}`;
        await tx.$queryRaw`SELECT 1 FROM (SELECT pg_advisory_xact_lock(hashtext(${chave}))) AS trava`;
        const usadas = await tx.inscricao.count({
          where: filtroVagaGratuitaEmUso(eventoId),
        });
        if (usadas + noCarrinho > vagas) {
          throw new BadRequestException(mensagemVagasGratuitasEsgotadas(vagas));
        }
      }

      const pedido = await tx.pedido.create({
        data: { clienteId },
      });

      const inscricoesCriadas: any[] = [];
      for (const itemData of inscricoesParaCriar) {
        // Tentativa anterior nao paga da mesma conta para o mesmo atleta: sem
        // isso o contrato ficava preso nela e o funcionario nao conseguia
        // tentar de novo (nada expira inscricao pendente sozinho).
        if (itemData.inscricaoPendenteParaCancelar) {
          await tx.inscricao.updateMany({
            where: {
              id: itemData.inscricaoPendenteParaCancelar,
              status: StatusInscricao.PENDENTE_PAGAMENTO,
            },
            data: { status: StatusInscricao.CANCELADA },
          });
        }

        if (itemData.cupomId) {
          await tx.cupom.update({
            where: { id: itemData.cupomId },
            data: { usosAtuais: { increment: 1 } },
          });
        }

        const inscricao = await tx.inscricao.create({
          data: {
            clienteId,
            pedidoId: pedido.id,
            categoriaId: itemData.categoriaId,
            loteId: itemData.loteId,
            cupomId: itemData.cupomId,
            dependenteId: itemData.dependenteId,
            atletaNome: itemData.atletaNome,
            atletaCpf: itemData.atletaCpf,
            atletaDataNascimento: itemData.atletaDataNascimento,
            atletaGenero: itemData.atletaGenero,
            atletaPcd: itemData.atletaPcd,
            incluiCamisa: itemData.incluiCamisa ?? false,
            valorCamisa: itemData.valorCamisa ?? null,
            modeloCamisaId: itemData.modeloCamisaId ?? null,
            tamanhoCamisa: itemData.tamanhoCamisa,
            documentoIdosoUrl: itemData.documentoIdosoUrl,
            documentoIdosoStatus: itemData.documentoIdosoUrl
              ? StatusDocumentoIdoso.PENDENTE
              : null,
            descontoPcd: itemData.descontoPcd,
            isServidorPublico: itemData.isServidorPublico ?? false,
            matriculaServidor: itemData.matriculaServidor || null,
            isFuncionario: itemData.isFuncionario ?? false,
            matriculaFuncionario: itemData.matriculaFuncionario || null,
            percentualFuncionario: itemData.percentualFuncionario ?? null,
            isGratuitoEvento: itemData.isGratuitoEvento ?? false,
            equipe: itemData.equipe,
            status: ehTotalmenteGratuito
              ? StatusInscricao.CONFIRMADA
              : StatusInscricao.PENDENTE_PAGAMENTO,
          },
        });

        // Se era servidor público, amarra o id da inscrição para travar reuso.
        // A condicao de "livre" vai no proprio update: duas compras simultaneas
        // passam pela checagem la de cima, mas so uma consegue amarrar; a outra
        // desfaz o pedido inteiro.
        if (itemData.servidorPublicoId) {
          const { count } = await tx.servidorPublico.updateMany({
            where: { id: itemData.servidorPublicoId, ...FILTRO_SERVIDOR_LIVRE },
            data: {
              inscricaoId: inscricao.id,
              utilizadoEm: new Date(),
            },
          });
          if (count === 0) {
            throw new ConflictException(
              `A matrícula do servidor ${itemData.atletaNome} acabou de ser utilizada em outra inscrição gratuita.`,
            );
          }
        }

        // Mesma trava do servidor: so uma compra simultanea amarra o contrato.
        if (itemData.funcionarioEmpresaId) {
          const { count } = await tx.funcionarioEmpresa.updateMany({
            where: { id: itemData.funcionarioEmpresaId, ...FILTRO_FUNCIONARIO_LIVRE },
            data: {
              inscricaoId: inscricao.id,
              utilizadoEm: new Date(),
            },
          });
          if (count === 0) {
            throw new ConflictException(
              `O contrato de ${itemData.atletaNome} acabou de ser utilizado em outra inscrição.`,
            );
          }
        }

        inscricoesCriadas.push({ ...inscricao, valor: itemData.valor });
      }

      // Pedido de R$ 0 (servidores isentos, cupom de 100%...) vira pagamento
      // aprovado zerado. O rotulo so diz "servidor" quando todos do pedido
      // sao servidores; antes um cupom de 100% aparecia como isencao de servidor.
      if (ehTotalmenteGratuito) {
        const todosServidores = inscricoesParaCriar.every((i) => i.isServidorPublico);
        await tx.pagamento.create({
          data: {
            pedidoId: pedido.id,
            valor: 0,
            comissaoPlataforma: 0,
            metodo: MetodoPagamento.PIX,
            status: StatusPagamento.APROVADO,
            gateway: todosServidores ? 'ISENCAO_SERVIDOR_PUBLICO' : 'GRATUITO',
            codigoTransacao: `FREE-${pedido.id.slice(0, 8)}`,
            dataPagamento: new Date(),
          },
        });
      }

      return {
        pedidoId: pedido.id,
        inscricoes: inscricoesCriadas,
        // Pedido so da taxa (cupom de 100%): devolve a taxa, nao zero. A tela
        // antiga, ainda aberta no navegador de alguem na hora do deploy, tratava
        // valorTotal 0 como "inscricao gratuita confirmada"; assim ela segue
        // para gerar o PIX. O valor exato cobrado sai do PagamentoService.
        valorTotal: ehTotalmenteGratuito ? valorTotal : valorTotal || taxaSemValor,
        status: ehTotalmenteGratuito ? 'CONFIRMADA' : 'PENDENTE_PAGAMENTO',
      };
    });

    if (resultado.status === 'CONFIRMADA') {
      try {
        // Cada atleta pode estar numa modalidade/categoria diferente; antes
        // todos saiam no e-mail com a categoria do primeiro.
        const categorias = await this.prisma.categoria.findMany({
          where: { id: { in: resultado.inscricoes.map((i) => i.categoriaId) } },
          include: { modalidade: { include: { evento: true } } },
        });
        const categoriaPorId = new Map(categorias.map((c) => [c.id, c]));
        const evento = categorias[0]?.modalidade.evento;
        const usuario = await this.prisma.usuario.findUnique({
          where: { id: usuarioId },
          select: { email: true },
        });
        if (evento && usuario?.email) {
          await this.emailService.enviarConfirmacaoInscricaoBatch({
            emailComprador: usuario.email,
            nomeComprador: cliente.pf?.nomeCompleto || 'Atleta',
            nomeEvento: evento.nome,
            dataEvento: new Date(evento.dataInicio).toLocaleDateString('pt-BR'),
            localEvento: evento.local,
            cidadeEstado: `${evento.cidade}/${evento.estado}`,
            valorTotal: '0.00',
            atletas: resultado.inscricoes.map((i: any) => {
              const categoria = categoriaPorId.get(i.categoriaId);
              return {
                inscricaoId: i.id,
                nomeAtleta: i.atletaNome || 'Atleta',
                cpfAtleta: i.atletaCpf || '',
                modalidade: categoria?.modalidade.nome ?? '',
                categoria: categoria?.nome ?? '',
                tamanhoCamisa: i.tamanhoCamisa,
                valor: '0.00',
              };
            }),
          });
        }
      } catch (err: any) {
        // A inscricao ja esta confirmada; falhar o e-mail nao pode derruba-la.
        this.logger.error(
          `Falha ao enviar confirmação do pedido gratuito ${resultado.pedidoId}: ${err?.message ?? err}`,
        );
      }
    }

    return resultado;
  }

  async findMinhas(usuarioId: string) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    return this.prisma.inscricao.findMany({
      where: { clienteId },
      include: {
        dependente: true,
        pedido: { include: { pagamentos: true } },
        categoria: {
          include: {
            modalidade: {
              include: {
                evento: {
                  include: {
                    modalidades: {
                      include: {
                        categorias: true,
                      },
                    },
                  },
                },
              },
            },
          },
        },
        lote: true,
        modeloCamisa: true,
        pagamentos: { orderBy: { createdAt: 'desc' } },
        resultado: true,
        certificado: true,
        comboItem: {
          select: {
            compra: {
              select: {
                id: true,
                comboNome: true,
                opcaoNome: true,
                _count: { select: { itens: true } },
              },
            },
          },
        },
      },
      orderBy: { dataInscricao: 'desc' },
    });
  }

  async cancelar(usuarioId: string, inscricaoId: string) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: { comboItem: true },
    });

    if (!inscricao || inscricao.clienteId !== clienteId) {
      throw new NotFoundException('Inscrição não encontrada.');
    }

    if (inscricao.status !== StatusInscricao.PENDENTE_PAGAMENTO) {
      throw new BadRequestException(
        'Inscrições já pagas não podem ser canceladas. Você pode transferir a titularidade da sua vaga para outro atleta cadastrado na plataforma pelo e-mail.',
      );
    }

    // Combo ainda nao pago: e um pagamento so, entao cancela todas as provas.
    if (inscricao.comboItem) {
      await this.prisma.inscricao.updateMany({
        where: {
          comboItem: { compraId: inscricao.comboItem.compraId },
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        },
        data: { status: StatusInscricao.CANCELADA },
      });
      return { ...inscricao, status: StatusInscricao.CANCELADA };
    }

    return this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: { status: StatusInscricao.CANCELADA },
    });
  }

  async atualizarTamanhoCamisa(
    usuarioId: string,
    inscricaoId: string,
    tamanhoCamisa: string,
  ) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: {
        categoria: { include: { modalidade: { include: { evento: true } } } },
      },
    });

    if (!inscricao || inscricao.clienteId !== clienteId) {
      throw new NotFoundException('Inscrição não encontrada.');
    }

    // Importada de outro site: o pagamento foi la, quem mexe e o organizador.
    this.garantirNaoImportada(inscricao);

    if (inscricao.kitEntregueEm) {
      throw new BadRequestException(
        'O kit já foi retirado e o tamanho da camisa não pode mais ser alterado.',
      );
    }

    const evento = inscricao.categoria.modalidade.evento;

    if (!evento.possuiCamisa) {
      throw new BadRequestException(
        'Este evento não entrega camisa, então não há tamanho para alterar.',
      );
    }

    const agora = new Date();
    if (
      evento.camisasBloqueadas ||
      (evento.limiteTrocaCamisaAté && evento.limiteTrocaCamisaAté < agora)
    ) {
      throw new BadRequestException(
        'As camisetas deste evento já foram enviadas para a gráfica/produção e o tamanho não pode mais ser alterado.',
      );
    }

    return this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: { tamanhoCamisa },
    });
  }

  async trocarCategoria(
    usuarioId: string,
    inscricaoId: string,
    novaCategoriaId: string,
  ) {
    const cliente = await this.getClienteComPfOuFalhar(usuarioId);
    const clienteId = cliente.id;

    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include: {
        categoria: { include: { modalidade: { include: { evento: true } } } },
        comboItem: true,
      },
    });

    if (!inscricao || inscricao.clienteId !== clienteId) {
      throw new NotFoundException('Inscrição não encontrada.');
    }

    // Importada de outro site: o pagamento foi la, quem mexe e o organizador.
    this.garantirNaoImportada(inscricao);

    if (inscricao.kitEntregueEm) {
      throw new BadRequestException(
        'O kit já foi retirado e a modalidade não pode mais ser alterada.',
      );
    }

    const evento = inscricao.categoria.modalidade.evento;
    const agora = new Date();
    if (
      evento.camisasBloqueadas ||
      (evento.limiteTrocaCamisaAté && evento.limiteTrocaCamisaAté < agora)
    ) {
      throw new BadRequestException(
        'As alterações de modalidade e kit deste evento já foram encerradas pelo organizador para a produção dos kits.',
      );
    }

    const novaCategoria = await this.prisma.categoria.findUnique({
      where: { id: novaCategoriaId },
      include: { modalidade: { include: { evento: true } } },
    });

    if (!novaCategoria) {
      throw new NotFoundException('Nova categoria não encontrada.');
    }

    if (
      novaCategoria.modalidade.eventoId !==
      inscricao.categoria.modalidade.eventoId
    ) {
      throw new BadRequestException(
        'A nova modalidade precisa ser do mesmo evento.',
      );
    }

    if (
      inscricao.comboItem &&
      novaCategoria.modalidadeId !== inscricao.categoria.modalidadeId
    ) {
      throw new BadRequestException(
        'Esta inscrição faz parte de um combo, que não mistura distâncias. Você pode trocar só a categoria.',
      );
    }

    if (inscricao.comboItem) {
      // Mesmas regras da compra do combo: sem categoria de servidor, com vaga,
      // e a idade de quem corre (pode ser um dependente), nao a do comprador.
      if (novaCategoria.servidorPublico) {
        throw new BadRequestException(
          'A categoria Servidor Público não entra em combo.',
        );
      }
      if (novaCategoriaId !== inscricao.categoriaId) {
        await this.garantirVagaNaCategoria(
          novaCategoria.id,
          novaCategoria.capacidade,
        );
      }
      this.validarElegibilidadeCategoria(
        novaCategoria,
        inscricao.atletaDataNascimento && inscricao.atletaGenero
          ? {
              dataNascimento: inscricao.atletaDataNascimento,
              genero: inscricao.atletaGenero,
              pcd: inscricao.atletaPcd,
            }
          : cliente.pf,
        novaCategoria.modalidade.evento.dataInicio,
      );
    } else {
      this.validarElegibilidadeCategoria(
        novaCategoria,
        cliente.pf,
        novaCategoria.modalidade.evento.dataInicio,
      );
    }

    return this.prisma.inscricao.update({
      where: { id: inscricaoId },
      data: { categoriaId: novaCategoriaId },
    });
  }

  async transferirInscricao(
    usuarioId: string,
    inscricaoId: string,
    emailDestino: string,
  ) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    const include = {
      categoria: { include: { modalidade: { include: { evento: true } } } },
      comboItem: true,
    } as const;
    const inscricao = await this.prisma.inscricao.findUnique({
      where: { id: inscricaoId },
      include,
    });

    if (!inscricao || inscricao.clienteId !== clienteId) {
      throw new NotFoundException('Inscrição não encontrada.');
    }

    // Combo foi comprado junto e so muda de dono junto: cada regra abaixo
    // precisa valer em todas as provas, ou nada e transferido.
    const inscricoes = inscricao.comboItem
      ? await this.prisma.inscricao.findMany({
          where: { comboItem: { compraId: inscricao.comboItem.compraId } },
          include,
        })
      : [inscricao];
    if (inscricao.comboItem) {
      this.garantirComboTransferivel(inscricoes, clienteId);
    }
    for (const i of inscricoes) this.garantirTransferivel(i);

    const usuarioDestino = await this.prisma.usuario.findUnique({
      where: { email: emailDestino.toLowerCase().trim() },
      include: { cliente: { include: { pf: true } } },
    });

    if (!usuarioDestino || !usuarioDestino.cliente) {
      throw new NotFoundException(
        `O atleta com e-mail "${emailDestino}" não possui cadastro na plataforma. Peça para ele criar uma conta primeiro!`,
      );
    }

    if (usuarioDestino.cliente.id === clienteId) {
      throw new BadRequestException('Você não pode transferir a inscrição para você mesmo.');
    }

    // Quem recebe passa a ser quem corre: os dados do atleta saem do perfil
    // dele. Sem perfil completo nao ha nome/CPF/nascimento para gravar.
    const pfDestino = usuarioDestino.cliente.pf;
    if (!pfDestino) {
      throw new BadRequestException(
        `O atleta com e-mail "${emailDestino}" ainda não completou o cadastro (nome, CPF e data de nascimento). Peça para ele completar o perfil antes da transferência.`,
      );
    }

    for (const i of inscricoes) {
      await this.garantirDestinoPodeReceber(i, pfDestino);
    }

    const data = {
      clienteId: usuarioDestino.cliente.id,
      numeroPeito: null, // reseta o número de peito para reassociação
      // Antes ficavam os dados de quem repassou: a conta nova, a lista do
      // organizador, o check-in e a cronometragem mostravam o nome antigo.
      dependenteId: null,
      atletaNome: pfDestino.nomeCompleto,
      atletaCpf: pfDestino.cpf,
      atletaDataNascimento: pfDestino.dataNascimento,
      atletaGenero: pfDestino.genero,
      atletaPcd: pfDestino.pcd,
      // A equipe era de quem repassou; o novo atleta nao informou nenhuma.
      equipe: null,
    };

    if (inscricao.comboItem) {
      await this.prisma.inscricao.updateMany({
        where: { id: { in: inscricoes.map((i) => i.id) } },
        data,
      });
      return { ...inscricao, ...data };
    }

    return this.prisma.inscricao.update({ where: { id: inscricaoId }, data });
  }

  private garantirComboTransferivel(
    inscricoes: Array<{
      clienteId: string;
      status: StatusInscricao;
      categoria: { modalidade: { evento: { nome: string; dataFim: Date } } };
    }>,
    clienteId: string,
  ) {
    if (inscricoes.some((i) => i.status === StatusInscricao.PENDENTE_PAGAMENTO)) {
      throw new BadRequestException(
        'Pague o combo antes de transferir as inscrições.',
      );
    }
    if (
      inscricoes.some(
        (i) => i.status !== StatusInscricao.CONFIRMADA || i.clienteId !== clienteId,
      )
    ) {
      throw new BadRequestException(
        'O combo só pode ser transferido inteiro, e uma das provas não está mais ativa. Fale com o organizador.',
      );
    }
    const passada = inscricoes.find(
      (i) => provaJaPassou(i.categoria.modalidade.evento.dataFim),
    );
    if (passada) {
      throw new BadRequestException(
        `O combo só pode ser transferido inteiro, e "${passada.categoria.modalidade.evento.nome}" já aconteceu.`,
      );
    }
  }

  /** Regras da propria inscricao (nao de quem recebe) para mudar de dono. */
  private garantirTransferivel(inscricao: {
    importacaoId: string | null;
    status: StatusInscricao;
    kitEntregueEm: Date | null;
    isFuncionario: boolean;
    categoria: {
      modalidade: {
        evento: {
          permiteTransferencia: boolean;
          camisasBloqueadas: boolean;
          limiteTrocaCamisaAté: Date | null;
        };
      };
    };
  }) {
    // Importada de outro site: o pagamento foi la, quem mexe e o organizador.
    this.garantirNaoImportada(inscricao);

    if (inscricao.status === StatusInscricao.CANCELADA || inscricao.status === StatusInscricao.EXPIRADA) {
      throw new BadRequestException(
        'Inscrições canceladas ou expiradas não podem ser transferidas.',
      );
    }

    if (inscricao.kitEntregueEm) {
      throw new BadRequestException(
        'O kit desta inscrição já foi retirado e ela não pode mais ser transferida.',
      );
    }

    // O desconto e da pessoa da lista: transferido, iria para quem nao e
    // funcionario pagando o preco de funcionario.
    if (inscricao.isFuncionario) {
      throw new BadRequestException(
        'Inscrições com desconto de funcionário são pessoais e não podem ser transferidas.',
      );
    }

    const evento = inscricao.categoria.modalidade.evento;
    if (!evento.permiteTransferencia) {
      throw new BadRequestException(
        'Este evento não permite transferência de titulares.',
      );
    }

    if (
      evento.camisasBloqueadas ||
      (evento.limiteTrocaCamisaAté && evento.limiteTrocaCamisaAté < new Date())
    ) {
      throw new BadRequestException(
        'O prazo para transferência de titularidade já foi encerrado, pois os kits deste evento já foram enviados para produção.',
      );
    }
  }

  private async garantirDestinoPodeReceber(
    inscricao: {
      id: string;
      categoria: Parameters<InscricaoService['validarElegibilidadeCategoria']>[0] & {
        modalidade: { evento: { id: string; dataInicio: Date } };
      };
    },
    pfDestino: {
      nomeCompleto: string;
      cpf: string;
      dataNascimento: Date;
      genero: string;
      pcd: boolean;
    },
  ) {
    const evento = inscricao.categoria.modalidade.evento;
    try {
      this.validarElegibilidadeCategoria(
        inscricao.categoria,
        pfDestino,
        evento.dataInicio,
      );
    } catch (e) {
      if (e instanceof BadRequestException) {
        throw new BadRequestException(
          `${pfDestino.nomeCompleto} não pode receber esta vaga: ${e.message} Troque a categoria antes de transferir, se o evento permitir.`,
        );
      }
      throw e;
    }

    const jaInscrito = await this.prisma.inscricao.findFirst({
      where: {
        id: { not: inscricao.id },
        status: StatusInscricao.CONFIRMADA,
        categoria: { modalidade: { eventoId: evento.id } },
        OR: [
          { atletaCpf: pfDestino.cpf },
          { dependente: { cpf: pfDestino.cpf } },
          {
            atletaCpf: null,
            dependenteId: null,
            cliente: { pf: { cpf: pfDestino.cpf } },
          },
        ],
      },
    });
    if (jaInscrito) {
      throw new ConflictException(
        `${pfDestino.nomeCompleto} já possui uma inscrição confirmada neste evento.`,
      );
    }
  }

  // Garante que o atleta realmente se encaixa nas regras da categoria
  // (idade na data do evento, gênero e PCD) antes de deixar a inscrição seguir.
  /**
   * Decide se esta inscricao leva o desconto do idoso e, se leva, exige o
   * documento. A idade vem da data que a propria pessoa digitou, entao sem o
   * documento qualquer um se declarava 60+ e pagava metade. Quem nao se
   * qualifica nao guarda documento nenhum, mesmo que o cliente mande um.
   */
  /**
   * Aceita so modelo ativo do proprio evento. Antes o id ia direto para o
   * banco: um id qualquer dava erro 500 e o de outro evento era gravado.
   */
  /**
   * Taxa do site que um pedido de R$ 0 ainda teria de pagar. Mesma conta do
   * PagamentoService.create: percentual do organizador sobre o preco antes do
   * cupom. Zero quando o organizador nao cobra comissao.
   */
  private async taxaDoSiteNoPedido(
    itens: Array<{ baseComissao: number }>,
    categoriaId?: string,
  ): Promise<number> {
    const base = itens.reduce((acc, i) => acc + i.baseComissao, 0);
    if (base <= 0 || !categoriaId) return 0;

    const categoria = await this.prisma.categoria.findUnique({
      where: { id: categoriaId },
      select: {
        modalidade: {
          select: {
            evento: {
              select: {
                comissaoPercentual: true,
                organizador: { select: { comissaoPercentual: true } },
              },
            },
          },
        },
      },
    });
    const percentual = categoria
      ? percentualComissaoDoEvento(categoria.modalidade.evento)
      : 10;
    return Number((base * (percentual / 100)).toFixed(2));
  }

  async resolverModeloCamisa(
    eventoId: string,
    modeloCamisaId?: string | null,
  ): Promise<string | null> {
    if (!modeloCamisaId) return null;
    const modelo = await this.prisma.modeloCamisa.findFirst({
      where: { id: modeloCamisaId, eventoId, ativo: true },
      select: { id: true },
    });
    if (!modelo) {
      throw new BadRequestException(
        'O modelo de camisa escolhido não está mais disponível. Volte e escolha outro modelo.',
      );
    }
    return modelo.id;
  }

  async resolverDocumentoDesconto(
    evento: EventoDescontoPerfil,
    atleta: { dataNascimento: Date; pcd: boolean },
    nomeAtleta: string,
    documentoIdosoUrl?: string,
    exigirDocumento: boolean = true,
  ): Promise<{ url: string | null; pcd: boolean }> {
    const nenhum = { url: null, pcd: false };
    const desconto = resolverDescontoPerfil(evento, atleta);
    if (!desconto) return nenhum;
    const pcd = desconto.tipo === 'PCD';

    const caminho = (documentoIdosoUrl || '').trim();
    if (!exigirDocumento && !caminho) {
      return nenhum;
    }

    // Aceita so o que o proprio upload devolveu: um caminho qualquer viraria
    // link para fora da pasta, e "../" leria arquivo do servidor.
    const prefixo = '/uploads/documentos/';
    const idx = caminho.indexOf(prefixo);
    const caminhoLimpo = idx !== -1 ? caminho.slice(idx) : caminho;

    const nomeArquivo = caminhoLimpo.startsWith(prefixo)
      ? caminhoLimpo.slice(prefixo.length)
      : '';
    const valido =
      nomeArquivo.length > 0 &&
      !nomeArquivo.includes('/') &&
      !nomeArquivo.includes('\\') &&
      !nomeArquivo.includes('..');
    if (!valido) {
      if (!exigirDocumento) return nenhum;
      throw new BadRequestException(
        pcd
          ? `${nomeAtleta} tem direito ao desconto PCD neste evento. Envie um laudo ou documento que comprove a condição de PCD.`
          : `${nomeAtleta} tem direito ao desconto do idoso neste evento. Envie um documento com foto (RG ou CNH) para comprovar a idade.`,
      );
    }

    try {
      await access(join(process.cwd(), caminhoLimpo));
    } catch {
      if (!exigirDocumento) return nenhum;
      throw new BadRequestException(
        `O documento enviado para ${nomeAtleta} não foi encontrado. Envie o arquivo novamente.`,
      );
    }

    return { url: caminhoLimpo, pcd };
  }

  validarElegibilidadeCategoria(
    categoria: {
      idadeMinima: number | null;
      idadeMaxima: number | null;
      genero: string;
      pcd: boolean;
    },
    pf: { dataNascimento: Date; genero: string; pcd: boolean } | null,
    dataEvento: Date,
  ) {
    if (!pf) {
      throw new BadRequestException(
        'Complete seu perfil de pessoa física antes de se inscrever.',
      );
    }

    if (categoria.idadeMinima !== null || categoria.idadeMaxima !== null) {
      const idade = calcularIdade(pf.dataNascimento, dataEvento);
      if (categoria.idadeMinima !== null && idade < categoria.idadeMinima) {
        throw new BadRequestException(
          `Essa categoria exige idade mínima de ${categoria.idadeMinima} anos na data do evento.`,
        );
      }
      if (categoria.idadeMaxima !== null && idade > categoria.idadeMaxima) {
        throw new BadRequestException(
          `Essa categoria é só até ${categoria.idadeMaxima} anos na data do evento.`,
        );
      }
    }

    if (categoria.genero !== 'LIVRE' && categoria.genero !== pf.genero) {
      throw new BadRequestException(
        'Essa categoria não corresponde ao gênero informado no seu perfil.',
      );
    }

    if (categoria.pcd && !pf.pcd) {
      throw new BadRequestException(
        'Essa categoria é exclusiva pra pessoas com deficiência (PCD).',
      );
    }
  }

  // Escolhe, entre os lotes do evento com preço definido pra essa modalidade
  // e dentro da própria janela de venda, o mais antigo que ainda tem vaga —
  // isso implementa a "virada automática" quando um lote esgota por quantidade.
  async resolverLoteDisponivel(
    eventoId: string,
    modalidadeId: string,
    ignorar: string[] = [],
  ) {
    const agora = new Date();

    const lotes = await this.prisma.lote.findMany({
      where: {
        eventoId,
        // O lote interno dos importados nunca vende (nem tem preco).
        somenteImportacao: false,
        inicioVenda: { lte: agora },
        fimVenda: { gte: agora },
        precos: { some: { modalidadeId } },
      },
      include: {
        _count: {
          select: {
            inscricoes: {
              where: {
                status: {
                  notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA],
                },
                ...(ignorar.length ? { id: { notIn: ignorar } } : {}),
              },
            },
          },
        },
      },
      orderBy: { inicioVenda: 'asc' },
    });

    const disponivel = lotes.find(
      (lote) => lote.quantidade === null || lote._count.inscricoes < lote.quantidade,
    );

    if (!disponivel) {
      throw new BadRequestException(
        await this.motivoSemLoteDisponivel(eventoId, modalidadeId, agora),
      );
    }

    return disponivel;
  }

  // So roda quando a compra ja vai ser recusada. Antes a mensagem era sempre
  // "nao ha vagas", e venda que ainda nao abriu parecia esgotada.
  private async motivoSemLoteDisponivel(
    eventoId: string,
    modalidadeId: string,
    agora: Date,
  ): Promise<string> {
    const generica = 'Não há vagas disponíveis pra essa modalidade no momento.';
    const lotes = await this.prisma.lote.findMany({
      where: { eventoId, somenteImportacao: false, precos: { some: { modalidadeId } } },
      select: { inicioVenda: true, fimVenda: true },
      orderBy: { inicioVenda: 'asc' },
    });
    const temData = (d: unknown) => d instanceof Date && !isNaN(d.getTime());
    const validos = (lotes || []).filter((l) => temData(l.inicioVenda) && temData(l.fimVenda));
    if (validos.length === 0) return generica;

    const aberto = validos.some((l) => l.inicioVenda <= agora && l.fimVenda >= agora);
    const proximo = validos.find((l) => l.inicioVenda > agora);
    const quando = proximo ? formatarDataHoraBrasilia(proximo.inicioVenda) : '';

    if (!aberto && proximo) return `As vendas desta modalidade abrem em ${quando}.`;
    if (aberto && proximo) return `As vagas do lote atual esgotaram. O próximo lote abre em ${quando}.`;
    if (!aberto && validos.every((l) => l.fimVenda < agora)) {
      return 'As vendas desta modalidade foram encerradas.';
    }
    return generica;
  }

  // Mesmo padrão de resolverLoteDisponivel, mas pro limite de vagas da
  // categoria (capacidade null = sem limite).
  private async garantirVagaNaCategoria(
    categoriaId: string,
    capacidade: number | null,
    ignorar: string[] = [],
  ) {
    if (capacidade === null) return;

    const inscritos = await this.prisma.inscricao.count({
      where: {
        categoriaId,
        status: { notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA] },
        ...(ignorar.length ? { id: { notIn: ignorar } } : {}),
      },
    });

    if (inscritos >= capacidade) {
      throw new BadRequestException(
        'Não há mais vagas disponíveis para essa categoria.',
      );
    }
  }

  // Mesmo padrão, mas pro limite de vagas da modalidade inteira (percurso) —
  // soma todas as categorias dela, já que a maioria das plataformas de
  // corrida controla vaga por percurso/distância, não por categoria.
  private async garantirVagaNaModalidade(
    modalidadeId: string,
    capacidade: number | null,
    ignorar: string[] = [],
  ) {
    if (capacidade === null) return;

    const inscritos = await this.prisma.inscricao.count({
      where: {
        categoria: { modalidadeId },
        status: { notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA] },
        ...(ignorar.length ? { id: { notIn: ignorar } } : {}),
      },
    });

    if (inscritos >= capacidade) {
      throw new BadRequestException(
        'Não há mais vagas disponíveis para esse percurso.',
      );
    }
  }

  // Mesmo padrão, mas pro limite total de vagas do evento inteiro
  // (evento.capacidade null = sem limite).
  private async garantirVagaNoEvento(
    eventoId: string,
    capacidade: number | null,
    ignorar: string[] = [],
  ) {
    if (capacidade === null) return;

    const inscritos = await this.prisma.inscricao.count({
      where: {
        categoria: { modalidade: { eventoId } },
        status: { notIn: [StatusInscricao.CANCELADA, StatusInscricao.EXPIRADA] },
        ...(ignorar.length ? { id: { notIn: ignorar } } : {}),
      },
    });

    if (inscritos >= capacidade) {
      throw new BadRequestException(
        'Não há mais vagas disponíveis para este evento.',
      );
    }
  }

  /**
   * Confere o contrato/cracha na lista de funcionarios do evento. A lista do RH
   * costuma vir so com contrato e nome: com CPF na lista vale o CPF; sem ele, o
   * nome do atleta precisa conferir com o da lista (nomesConferem).
   *
   * Se o contrato estiver preso numa tentativa nao paga da mesma conta e do
   * mesmo atleta, devolve o id dela para ser cancelada na gravacao.
   */
  private async resolverFuncionarioOuFalhar(
    evento: {
      id: string;
      permiteFuncionarios: boolean;
      percentualFuncionarios: unknown;
      vagasFuncionarios: number | null;
    },
    matricula: string,
    atleta: { nome: string; cpf: string },
    clienteId: string,
    noCarrinho: { quantidade: number; matriculas: Set<string> } = {
      quantidade: 0,
      matriculas: new Set(),
    },
  ) {
    const percentual = Number(evento.percentualFuncionarios ?? 0);
    if (!evento.permiteFuncionarios || !(percentual > 0)) {
      throw new BadRequestException(
        'O desconto para funcionários não está liberado para este evento.',
      );
    }

    const matriculaLimpa = matricula.trim();
    if (!matriculaLimpa) {
      throw new BadRequestException('Informe o número do contrato/crachá.');
    }
    if (noCarrinho.matriculas.has(matriculaLimpa.toUpperCase())) {
      throw new ConflictException(
        `O contrato "${matriculaLimpa}" foi informado para mais de um atleta no mesmo pedido.`,
      );
    }

    const funcionario = await this.prisma.funcionarioEmpresa.findFirst({
      where: {
        eventoId: evento.id,
        matricula: { equals: matriculaLimpa, mode: 'insensitive' },
      },
      include: {
        inscricao: {
          select: { id: true, status: true, clienteId: true, atletaCpf: true },
        },
      },
    });

    const confere =
      !!funcionario &&
      (funcionario.cpf
        ? funcionario.cpf === atleta.cpf
        : funcionario.nome
          ? nomesConferem(funcionario.nome, atleta.nome)
          : true);

    // Uma mensagem so para "nao existe" e "nome nao confere": separar diria a
    // quem testa numeros quais contratos existem.
    if (!funcionario || !confere) {
      throw new NotFoundException(
        `Contrato "${matriculaLimpa}" não encontrado na lista de funcionários deste evento para ${atleta.nome}. Confira o número e se o nome do cadastro é o mesmo da empresa.`,
      );
    }

    let inscricaoPendenteParaCancelar: string | null = null;
    if (funcionarioEstaEmUso(funcionario)) {
      const atual = funcionario.inscricao!;
      const tentativaAnteriorDoMesmoAtleta =
        atual.status === StatusInscricao.PENDENTE_PAGAMENTO &&
        atual.clienteId === clienteId &&
        atual.atletaCpf === atleta.cpf;
      if (!tentativaAnteriorDoMesmoAtleta) {
        throw new ConflictException(
          `O contrato "${matriculaLimpa}" já foi utilizado em outra inscrição neste evento.`,
        );
      }
      inscricaoPendenteParaCancelar = atual.id;
    }

    if (evento.vagasFuncionarios !== null) {
      const emUso = await this.prisma.funcionarioEmpresa.count({
        where: { eventoId: evento.id, ...FILTRO_FUNCIONARIO_EM_USO },
      });
      // A tentativa que sera cancelada devolve a propria vaga.
      const ocupadas =
        emUso - (inscricaoPendenteParaCancelar ? 1 : 0) + noCarrinho.quantidade;
      if (ocupadas >= evento.vagasFuncionarios) {
        throw new BadRequestException(
          `As vagas com desconto para funcionários deste evento (${evento.vagasFuncionarios} vagas) já foram esgotadas.`,
        );
      }
    }

    return { funcionario, percentual, inscricaoPendenteParaCancelar };
  }

  /**
   * @param clienteId comprador: as pendentes dele nao ocupam o limite.
   * @param cuponsNoCarrinho vezes que cada cupom ja entrou neste mesmo pedido;
   *   esses itens ainda nao estao no banco e a contagem sozinha nao os enxerga.
   */
  private async resolverCupomOuFalhar(
    eventoId: string,
    codigo: string,
    clienteId: string,
    cuponsNoCarrinho?: Map<string, number>,
  ) {
    const codigoLimpo = codigo.trim();
    if (!codigoLimpo) {
      throw new BadRequestException('Informe o código do cupom.');
    }

    const cupom = await this.prisma.cupom.findFirst({
      where: {
        eventoId,
        codigo: { equals: codigoLimpo, mode: 'insensitive' },
      },
    });

    if (!cupom) {
      throw new BadRequestException(`Cupom "${codigoLimpo}" não foi encontrado para este evento.`);
    }
    if (!cupom.ativo) {
      throw new BadRequestException('Este cupom está inativo no momento.');
    }
    if (cupom.validoAte && cupom.validoAte < new Date()) {
      throw new BadRequestException('Este cupom expirou.');
    }
    const usosEfetivos = await contarUsosCupom(this.prisma, cupom.id, clienteId);
    const usosNoCarrinho = cuponsNoCarrinho?.get(cupom.id) ?? 0;

    if (
      cupom.quantidadeMaxima !== null &&
      usosEfetivos + usosNoCarrinho >= cupom.quantidadeMaxima
    ) {
      const restantes = Math.max(0, cupom.quantidadeMaxima - usosEfetivos);
      throw new BadRequestException(
        usosNoCarrinho > 0 && restantes > 0
          ? `O cupom "${cupom.codigo}" só tem ${restantes} uso(s) disponível(is) e o pedido tem mais atletas com ele.`
          : 'Este cupom já atingiu o limite máximo de usos.',
      );
    }

    return cupom.id;
  }

  private garantirNaoImportada(inscricao: { importacaoId: string | null }) {
    if (inscricao.importacaoId) {
      throw new BadRequestException(
        'Esta inscrição foi feita em outro site. Para trocar camisa, categoria ou transferir, fale com o organizador do evento.',
      );
    }
  }

  async getClienteComPfOuFalhar(usuarioId: string) {
    const cliente = await this.prisma.cliente.findUnique({
      where: { usuarioId },
      include: { pf: true },
    });
    if (!cliente) {
      throw new NotFoundException(
        'Complete seu perfil (PF ou PJ) antes de se inscrever em um evento.',
      );
    }
    return cliente;
  }

  private async getClienteIdOuFalhar(usuarioId: string): Promise<string> {
    const cliente = await this.prisma.cliente.findUnique({
      where: { usuarioId },
    });
    if (!cliente) {
      throw new NotFoundException(
        'Complete seu perfil (PF ou PJ) antes de se inscrever em um evento.',
      );
    }
    return cliente.id;
  }
}
