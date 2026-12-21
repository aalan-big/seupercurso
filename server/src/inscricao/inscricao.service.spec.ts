import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { InscricaoService } from './inscricao.service';
import { PrismaService } from '../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { TentativaAnteriorService } from '../pagamento/tentativa-anterior.service';
import { StatusInscricao } from '../generated/prisma/enums';

describe('InscricaoService', () => {
  let service: InscricaoService;
  let prisma: any;
  let tx: any;
  let tentativa: any;

  const usuarioId = 'usuario-1';
  const clienteId = 'cliente-1';
  const eventoId = 'evento-1';
  const dto = { categoriaId: 'categoria-1', loteId: 'lote-1' };

  const dataEvento = new Date('2026-12-01');

  // Categoria sem restricao: idade, genero e PCD livres, e sem limite de vagas.
  // Cada teste aperta so o que quer verificar.
  const categoriaPadrao = {
    id: 'categoria-1',
    modalidadeId: 'modalidade-1',
    capacidade: null,
    idadeMinima: null,
    idadeMaxima: null,
    genero: 'LIVRE',
    pcd: false,
    modalidade: {
      id: 'modalidade-1',
      eventoId,
      capacidade: null,
      evento: { id: eventoId, capacidade: null, dataInicio: dataEvento },
    },
  };

  const lotePadrao = { id: 'lote-1', eventoId };

  // O lote so entra na lista quando esta dentro da janela de venda e tem preco
  // pra modalidade — a consulta ja filtra isso. `quantidade: null` = sem limite.
  const loteDisponivel = {
    id: 'lote-1',
    eventoId,
    quantidade: null,
    _count: { inscricoes: 0 },
  };

  beforeEach(async () => {
    tx = {
      cupom: { update: jest.fn() },
      inscricao: {
        create: jest.fn().mockResolvedValue({
          id: 'inscricao-1',
          clienteId,
          categoriaId: dto.categoriaId,
          loteId: dto.loteId,
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        }),
      },
    };

    prisma = {
      usuario: { findUnique: jest.fn() },
      cliente: { findUnique: jest.fn() },
      categoria: { findUnique: jest.fn() },
      lote: { findUnique: jest.fn(), findMany: jest.fn() },
      loteModalidadePreco: { findUnique: jest.fn() },
      cupom: { findUnique: jest.fn() },
      evento: { findUnique: jest.fn() },
      inscricao: {
        findFirst: jest.fn(),
        findMany: jest.fn(),
        create: jest.fn(),
        update: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      servidorPublico: {
        findFirst: jest.fn(),
        count: jest.fn().mockResolvedValue(0),
      },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };

    tentativa = {
      avaliar: jest.fn().mockResolvedValue({ ids: [], pixAbertos: [] }),
      cancelarPix: jest.fn(),
      substituir: jest.fn(),
    };

    const moduleRef = await Test.createTestingModule({
      providers: [
        InscricaoService,
        { provide: PrismaService, useValue: prisma },
        { provide: TentativaAnteriorService, useValue: tentativa },
        {
          provide: EmailService,
          useValue: {
            enviarEmail: jest.fn(),
            enviarEmailRecusaDocumentoIdoso: jest.fn(),
          },
        },
      ],
    }).compile();

    service = moduleRef.get(InscricaoService);

    // Caminho feliz por padrao; cada teste quebra so o que quer testar.
    prisma.usuario.findUnique.mockResolvedValue({ emailVerificado: true });
    prisma.cliente.findUnique.mockResolvedValue({
      id: clienteId,
      usuarioId,
      pf: {
        dataNascimento: new Date('1990-01-01'),
        genero: 'MASCULINO',
        pcd: false,
      },
    });
    prisma.categoria.findUnique.mockResolvedValue(categoriaPadrao);
    prisma.lote.findUnique.mockResolvedValue(lotePadrao);
    prisma.lote.findMany.mockResolvedValue([loteDisponivel]);
    prisma.inscricao.findFirst.mockResolvedValue(null);
    prisma.loteModalidadePreco.findUnique.mockResolvedValue({
      id: 'preco-1',
      valor: '60',
    });
    prisma.evento.findUnique.mockResolvedValue({
      aplicaDescontoIdoso: false,
      percentualDescontoIdoso: null,
      dataInicio: dataEvento,
    });
  });

  describe('atletas importados de outro site', () => {
    it('a compra nunca usa o lote interno dos importados', async () => {
      await service.create(usuarioId, dto);
      const where = prisma.lote.findMany.mock.calls[0][0].where;
      expect(where.somenteImportacao).toBe(false);
    });

    it('inscricao importada nao pode ser transferida nem trocar camisa ou categoria', async () => {
      prisma.inscricao.findUnique = jest.fn().mockResolvedValue({
        id: 'inscricao-1',
        clienteId,
        status: StatusInscricao.CONFIRMADA,
        kitEntregueEm: null,
        isFuncionario: false,
        importacaoId: 'imp-1',
        categoria: { modalidade: { evento: { permiteTransferencia: true, camisasBloqueadas: false } } },
      });
      await expect(
        service.transferirInscricao(usuarioId, 'inscricao-1', 'outro@exemplo.com'),
      ).rejects.toThrow('feita em outro site');
      await expect(
        service.atualizarTamanhoCamisa(usuarioId, 'inscricao-1', 'G' as any),
      ).rejects.toThrow('feita em outro site');
      await expect(
        service.trocarCategoria(usuarioId, 'inscricao-1', 'categoria-2' as any),
      ).rejects.toThrow('feita em outro site');
    });
  });

  describe('transferirInscricao', () => {
    const pfDestino = {
      nomeCompleto: 'Maria Nova',
      cpf: '22233344455',
      dataNascimento: new Date('1995-05-05'),
      genero: 'FEMININO',
      pcd: false,
    };

    beforeEach(() => {
      prisma.inscricao.findUnique = jest.fn().mockResolvedValue({
        id: 'inscricao-1',
        clienteId,
        status: StatusInscricao.CONFIRMADA,
        kitEntregueEm: null,
        isFuncionario: false,
        importacaoId: null,
        dependenteId: null,
        atletaNome: 'Ana Antiga',
        atletaCpf: '11122233344',
        categoria: {
          ...categoriaPadrao,
          modalidade: {
            ...categoriaPadrao.modalidade,
            evento: {
              id: eventoId,
              dataInicio: dataEvento,
              permiteTransferencia: true,
              camisasBloqueadas: false,
              limiteTrocaCamisaAté: null,
            },
          },
        },
      });
      prisma.usuario.findUnique.mockResolvedValue({
        id: 'usuario-2',
        cliente: { id: 'cliente-2', pf: pfDestino },
      });
      prisma.inscricao.update.mockResolvedValue({ id: 'inscricao-1' });
    });

    describe('combo', () => {
      const etapa = (id: string, evento = {}, extra = {}) => ({
        id,
        clienteId,
        status: StatusInscricao.CONFIRMADA,
        kitEntregueEm: null,
        isFuncionario: false,
        importacaoId: null,
        comboItem: { compraId: 'compra-1' },
        categoria: {
          ...categoriaPadrao,
          modalidade: {
            ...categoriaPadrao.modalidade,
            evento: {
              id: `ev-${id}`,
              nome: `Prova ${id}`,
              dataInicio: dataEvento,
              dataFim: new Date(Date.now() + 86_400_000),
              permiteTransferencia: true,
              camisasBloqueadas: false,
              limiteTrocaCamisaAté: null,
              ...evento,
            },
          },
        },
        ...extra,
      });
      const comEtapas = (...etapas: any[]) => {
        prisma.inscricao.findUnique.mockResolvedValue(etapas[0]);
        prisma.inscricao.findMany.mockResolvedValue(etapas);
        prisma.inscricao.updateMany = jest.fn();
      };
      const transferir = () => service.transferirInscricao(usuarioId, 'a', 'maria@exemplo.com');

      it('transfere todas as provas juntas', async () => {
        comEtapas(etapa('a'), etapa('b'));
        await transferir();
        expect(prisma.inscricao.updateMany).toHaveBeenCalledWith({
          where: { id: { in: ['a', 'b'] } },
          data: expect.objectContaining({ clienteId: 'cliente-2', atletaCpf: '22233344455', numeroPeito: null }),
        });
      });

      it.each([
        ['ainda nao pago', etapa('b', {}, { status: StatusInscricao.PENDENTE_PAGAMENTO }), 'Pague o combo'],
        ['uma prova cancelada', etapa('b', {}, { status: StatusInscricao.CANCELADA }), 'só pode ser transferido inteiro'],
        ['uma prova ja aconteceu', etapa('b', { dataFim: new Date('2020-01-01') }), 'já aconteceu'],
        ['kit de uma prova retirado', etapa('b', {}, { kitEntregueEm: new Date() }), 'já foi retirado'],
        ['uma prova nao permite', etapa('b', { permiteTransferencia: false }), 'não permite transferência'],
      ])('%s: nao transfere nenhuma', async (_nome, segunda, mensagem) => {
        comEtapas(etapa('a'), segunda);
        await expect(transferir()).rejects.toThrow(mensagem);
        expect(prisma.inscricao.updateMany).not.toHaveBeenCalled();
      });

      it('cancelar antes de pagar cancela todas as provas', async () => {
        comEtapas(etapa('a', {}, { status: StatusInscricao.PENDENTE_PAGAMENTO }));
        const r = await service.cancelar(usuarioId, 'a');
        expect(r.status).toBe(StatusInscricao.CANCELADA);
        expect(prisma.inscricao.updateMany.mock.calls[0][0].where.comboItem).toEqual({ compraId: 'compra-1' });
        expect(prisma.inscricao.update).not.toHaveBeenCalled();
      });

      it('trocar categoria nao muda a distancia', async () => {
        comEtapas(etapa('a'));
        prisma.categoria.findUnique.mockResolvedValue({
          ...categoriaPadrao,
          modalidadeId: 'outra-distancia',
        });
        await expect(service.trocarCategoria(usuarioId, 'a', 'categoria-2')).rejects.toThrow('não mistura distâncias');
      });

      it('trocar categoria nao vai para servidor publico', async () => {
        comEtapas(etapa('a'));
        prisma.categoria.findUnique.mockResolvedValue({ ...categoriaPadrao, id: 'categoria-2', servidorPublico: true });
        await expect(service.trocarCategoria(usuarioId, 'a', 'categoria-2')).rejects.toThrow('Servidor Público');
        expect(prisma.inscricao.update).not.toHaveBeenCalled();
      });

      it('trocar categoria olha a idade de quem corre, nao a do comprador', async () => {
        // Combo comprado para uma crianca; o comprador e adulto.
        comEtapas(
          etapa('a', {}, { atletaDataNascimento: new Date('2015-01-01'), atletaGenero: 'MASCULINO', atletaPcd: false }),
        );
        prisma.categoria.findUnique.mockResolvedValue({ ...categoriaPadrao, id: 'categoria-2', idadeMinima: 18 });
        await expect(service.trocarCategoria(usuarioId, 'a', 'categoria-2')).rejects.toThrow('idade mínima de 18');
        expect(prisma.inscricao.update).not.toHaveBeenCalled();
      });

      it('trocar categoria respeita as vagas da nova categoria', async () => {
        comEtapas(etapa('a'));
        prisma.categoria.findUnique.mockResolvedValue({ ...categoriaPadrao, id: 'categoria-2', capacidade: 1 });
        prisma.inscricao.count = jest.fn().mockResolvedValue(1);
        await expect(service.trocarCategoria(usuarioId, 'a', 'categoria-2')).rejects.toThrow('Não há mais vagas');
        expect(prisma.inscricao.update).not.toHaveBeenCalled();
      });
    });

    it('grava os dados de quem recebe, nao os de quem repassou', async () => {
      await service.transferirInscricao(usuarioId, 'inscricao-1', 'maria@exemplo.com');

      expect(prisma.inscricao.update).toHaveBeenCalledWith({
        where: { id: 'inscricao-1' },
        data: {
          clienteId: 'cliente-2',
          numeroPeito: null,
          dependenteId: null,
          atletaNome: 'Maria Nova',
          atletaCpf: '22233344455',
          atletaDataNascimento: pfDestino.dataNascimento,
          atletaGenero: 'FEMININO',
          atletaPcd: false,
          equipe: null,
        },
      });
    });

    it('recusa quem recebe sem perfil completo', async () => {
      prisma.usuario.findUnique.mockResolvedValue({
        id: 'usuario-2',
        cliente: { id: 'cliente-2', pf: null },
      });
      await expect(
        service.transferirInscricao(usuarioId, 'inscricao-1', 'maria@exemplo.com'),
      ).rejects.toThrow('completar o perfil');
      expect(prisma.inscricao.update).not.toHaveBeenCalled();
    });

    it('recusa quem nao cabe na categoria', async () => {
      const atual = await prisma.inscricao.findUnique();
      atual.categoria.genero = 'MASCULINO';
      prisma.inscricao.findUnique.mockResolvedValue(atual);
      await expect(
        service.transferirInscricao(usuarioId, 'inscricao-1', 'maria@exemplo.com'),
      ).rejects.toThrow('não pode receber esta vaga');
      expect(prisma.inscricao.update).not.toHaveBeenCalled();
    });

    it('recusa quem ja esta inscrito no evento', async () => {
      prisma.inscricao.findFirst.mockResolvedValue({ id: 'outra' });
      await expect(
        service.transferirInscricao(usuarioId, 'inscricao-1', 'maria@exemplo.com'),
      ).rejects.toThrow(ConflictException);
      expect(prisma.inscricao.findFirst.mock.calls[0][0].where.id).toEqual({
        not: 'inscricao-1',
      });
      expect(prisma.inscricao.update).not.toHaveBeenCalled();
    });
  });

  describe('create', () => {
    it('inscreve mesmo com e-mail ainda nao confirmado', async () => {
      // A trava barrava metade das compras; o e-mail agora e conferido na
      // tela de pagamento em vez de bloquear a inscricao.
      prisma.usuario.findUnique.mockResolvedValue({ emailVerificado: false });

      const resultado = await service.create(usuarioId, dto);

      expect(resultado).toEqual(expect.objectContaining({ id: 'inscricao-1' }));
    });

    it('lanca NotFoundException se o cliente ainda nao completou o perfil', async () => {
      prisma.cliente.findUnique.mockResolvedValue(null);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lanca NotFoundException se a categoria nao existir', async () => {
      prisma.categoria.findUnique.mockResolvedValue(null);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lanca NotFoundException se o lote nao existir', async () => {
      prisma.lote.findUnique.mockResolvedValue(null);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lanca BadRequestException se categoria e lote forem de eventos diferentes', async () => {
      prisma.lote.findUnique.mockResolvedValue({
        id: 'lote-1',
        eventoId: 'outro-evento',
      });

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('lanca BadRequestException se nenhum lote estiver aberto para a modalidade', async () => {
      prisma.lote.findMany.mockResolvedValue([]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    describe('mensagem quando nao ha lote para vender', () => {
      const horas = (h: number) => new Date(Date.now() + h * 3_600_000);

      it('venda que ainda nao abriu diz quando abre (horario de Brasilia)', async () => {
        const abre = new Date('2099-10-01T13:00:00.000Z'); // 10:00 em Brasilia
        prisma.lote.findMany
          .mockResolvedValueOnce([]) // nenhum lote vigente
          .mockResolvedValueOnce([{ inicioVenda: abre, fimVenda: new Date('2099-10-30T02:59:59Z') }]);

        await expect(service.create(usuarioId, dto)).rejects.toThrow(
          'As vendas desta modalidade abrem em 01/10/2099 às 10:00.',
        );
      });

      it('lote atual esgotado com proximo lote agendado', async () => {
        prisma.lote.findMany
          .mockResolvedValueOnce([{ ...loteDisponivel, quantidade: 10, _count: { inscricoes: 10 } }])
          .mockResolvedValueOnce([
            { inicioVenda: horas(-24), fimVenda: horas(24) },
            { inicioVenda: new Date('2099-12-01T03:00:00Z'), fimVenda: new Date('2099-12-10T02:59:59Z') },
          ]);

        await expect(service.create(usuarioId, dto)).rejects.toThrow(
          'As vagas do lote atual esgotaram. O próximo lote abre em 01/12/2099 às 00:00.',
        );
      });

      it('todos os lotes ja fecharam', async () => {
        prisma.lote.findMany
          .mockResolvedValueOnce([])
          .mockResolvedValueOnce([{ inicioVenda: horas(-72), fimVenda: horas(-1) }]);

        await expect(service.create(usuarioId, dto)).rejects.toThrow(
          'As vendas desta modalidade foram encerradas.',
        );
      });

      it('lote aberto e esgotado sem proximo continua com a mensagem de vagas', async () => {
        prisma.lote.findMany
          .mockResolvedValueOnce([{ ...loteDisponivel, quantidade: 10, _count: { inscricoes: 10 } }])
          .mockResolvedValueOnce([{ inicioVenda: horas(-24), fimVenda: horas(24) }]);

        await expect(service.create(usuarioId, dto)).rejects.toThrow(
          'Não há vagas disponíveis pra essa modalidade no momento.',
        );
      });
    });

    it('lanca BadRequestException se o lote ja esgotou as vagas', async () => {
      prisma.lote.findMany.mockResolvedValue([
        { ...loteDisponivel, quantidade: 10, _count: { inscricoes: 10 } },
      ]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('lanca BadRequestException se nao houver preco pra essa modalidade nesse lote', async () => {
      prisma.loteModalidadePreco.findUnique.mockResolvedValue(null);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
    });

    it('lanca ConflictException se o cliente ja tiver inscricao confirmada nesse evento', async () => {
      prisma.inscricao.findFirst
        .mockResolvedValueOnce(null) // nenhuma pendente
        .mockResolvedValueOnce({ id: 'inscricao-antiga' }); // ja confirmada

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        ConflictException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cancela a tentativa pendente anterior antes de criar outra', async () => {
      prisma.inscricao.findFirst
        .mockResolvedValueOnce({ id: 'inscricao-pendente' })
        .mockResolvedValueOnce(null);

      await service.create(usuarioId, dto);

      // Sem cancelar, a tentativa abandonada seguiria segurando vaga e cupom.
      expect(prisma.inscricao.update).toHaveBeenCalledWith({
        where: { id: 'inscricao-pendente' },
        data: { status: StatusInscricao.CANCELADA },
      });
    });

    it('cria a inscricao pendente e devolve com o valor resolvido', async () => {
      const resultado = await service.create(usuarioId, dto);

      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          clienteId,
          categoriaId: dto.categoriaId,
          loteId: 'lote-1',
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        }),
      });
      expect(resultado).toEqual(
        expect.objectContaining({ id: 'inscricao-1', valor: 60 }),
      );
    });
  });

  describe('createBatch com idoso e servidor público', () => {
    it('permite atleta com 60+ anos na categoria servidor público sem documento de idoso', async () => {
      const categoriaServidor = {
        ...categoriaPadrao,
        servidorPublico: true,
        modalidade: {
          ...categoriaPadrao.modalidade,
          evento: {
            ...categoriaPadrao.modalidade.evento,
            aplicaDescontoIdoso: true,
            percentualDescontoIdoso: 50,
            permiteServidorPublico: true,
            vagasServidorPublico: null,
          },
        },
      };

      prisma.categoria.findUnique.mockResolvedValue(categoriaServidor);
      prisma.lote.findUnique.mockResolvedValue(lotePadrao);
      prisma.lote.findMany.mockResolvedValue([loteDisponivel]);
      prisma.inscricao.findFirst.mockResolvedValue(null);
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: null,
        utilizadoEm: null,
      });

      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = { create: jest.fn().mockResolvedValue({ id: 'inscricao-servidor' }) };
      tx.servidorPublico = { updateMany: jest.fn().mockResolvedValue({ count: 1 }) };
      tx.pagamento = { create: jest.fn().mockResolvedValue({ id: 'pag-1' }) };

      const batchDto = {
        items: [
          {
            categoriaId: 'categoria-1',
            loteId: 'lote-1',
            matriculaServidor: '12345',
            atleta: {
              nomeCompleto: 'Atleta Idoso Servidor',
              cpf: '12345678900',
              dataNascimento: '1950-01-01',
              genero: 'FEMININO' as const,
              pcd: false,
            },
          },
        ],
      };

      const res = await service.createBatch(usuarioId, batchDto);

      expect(res.valorTotal).toBe(0);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          isServidorPublico: true,
          status: StatusInscricao.CONFIRMADA,
          documentoIdosoUrl: null,
        }),
      });
    });

    it('exige documento do idoso se for categoria normal e nao servidor publico', async () => {
      const categoriaNormal = {
        ...categoriaPadrao,
        servidorPublico: false,
        modalidade: {
          ...categoriaPadrao.modalidade,
          evento: {
            ...categoriaPadrao.modalidade.evento,
            aplicaDescontoIdoso: true,
            percentualDescontoIdoso: 50,
            permiteServidorPublico: true,
          },
        },
      };

      prisma.categoria.findUnique.mockResolvedValue(categoriaNormal);
      prisma.lote.findUnique.mockResolvedValue(lotePadrao);
      prisma.lote.findMany.mockResolvedValue([loteDisponivel]);
      prisma.inscricao.findFirst.mockResolvedValue(null);

      const batchDto = {
        items: [
          {
            categoriaId: 'categoria-1',
            loteId: 'lote-1',
            atleta: {
              nomeCompleto: 'Atleta Idoso Normal',
              cpf: '12345678900',
              dataNascimento: '1950-01-01',
              genero: 'FEMININO' as const,
              pcd: false,
            },
          },
        ],
      };

      await expect(service.createBatch(usuarioId, batchDto)).rejects.toThrow(
        BadRequestException,
      );
    });
  });

  describe('createBatch: nova tentativa substitui a nao paga', () => {
    const compra = {
      items: [
        {
          categoriaId: 'categoria-1',
          loteId: 'lote-1',
          atleta: {
            nomeCompleto: 'Atleta',
            cpf: '12345678900',
            dataNascimento: '1990-01-01',
            genero: 'MASCULINO' as const,
            pcd: false,
          },
        },
      ],
    };
    const substituicao = { ids: ['antiga'], pixAbertos: [] };

    beforeEach(() => {
      prisma.inscricao.findFirst.mockResolvedValue(null);
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-novo' }) };
      tentativa.avaliar.mockResolvedValue(substituicao);
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaPadrao,
        capacidade: 1,
        modalidade: {
          ...categoriaPadrao.modalidade,
          capacidade: 1,
          evento: { ...categoriaPadrao.modalidade.evento, capacidade: 1 },
        },
      });
      // Evento lotado pela propria tentativa antiga.
      prisma.inscricao.count.mockImplementation(({ where }: any) =>
        Promise.resolve(where.id?.notIn?.includes('antiga') ? 0 : 1),
      );
    });

    it('ultima vaga e da propria pessoa: deixa comprar', async () => {
      const res = await service.createBatch(usuarioId, compra);
      expect(res.pedidoId).toBe('pedido-novo');
      expect(prisma.lote.findMany.mock.calls[0][0].include._count.select.inscricoes.where.id).toEqual({
        notIn: ['antiga'],
      });
    });

    it('cancela o PIX, depois a antiga, e so entao cria a nova', async () => {
      await service.createBatch(usuarioId, compra);
      const ordem = (m: jest.Mock) => m.mock.invocationCallOrder[0];
      expect(ordem(tentativa.cancelarPix)).toBeLessThan(ordem(tentativa.substituir));
      expect(ordem(tentativa.substituir)).toBeLessThan(ordem(tx.pedido.create));
      expect(tentativa.substituir).toHaveBeenCalledWith(tx, clienteId, substituicao);
    });

    it('compra recusada na validacao nao mexe na antiga', async () => {
      prisma.lote.findUnique.mockResolvedValue(null);
      await expect(service.createBatch(usuarioId, compra)).rejects.toThrow(NotFoundException);
      expect(tentativa.cancelarPix).not.toHaveBeenCalled();
      expect(tentativa.substituir).not.toHaveBeenCalled();
    });

    it('PIX nao cancelado: nao cria pedido', async () => {
      tentativa.cancelarPix.mockRejectedValue(new ConflictException('x'));
      await expect(service.createBatch(usuarioId, compra)).rejects.toThrow(ConflictException);
      expect(tx.pedido.create).not.toHaveBeenCalled();
    });
  });

  describe('createBatch: atleta ja inscrito', () => {
    it('so conta o CPF de quem comprou quando a inscricao nao diz quem corre', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaPadrao);
      prisma.lote.findUnique.mockResolvedValue(lotePadrao);
      prisma.lote.findMany.mockResolvedValue([loteDisponivel]);
      prisma.inscricao.findFirst.mockResolvedValue({ id: 'inscricao-da-filha' });

      await expect(
        service.createBatch(usuarioId, {
          items: [
            {
              categoriaId: 'categoria-1',
              loteId: 'lote-1',
              atleta: {
                nomeCompleto: 'Mae Que Comprou Para A Filha',
                cpf: '12345678900',
                dataNascimento: '1980-01-01',
                genero: 'FEMININO' as const,
                pcd: false,
              },
            },
          ],
        }),
      ).rejects.toThrow(ConflictException);

      // Comprar a inscricao da filha na propria conta bloqueava a mae.
      expect(prisma.inscricao.findFirst).toHaveBeenCalledWith({
        where: expect.objectContaining({
          status: StatusInscricao.CONFIRMADA,
          OR: [
            { atletaCpf: '12345678900' },
            { dependente: { cpf: '12345678900' } },
            {
              atletaCpf: null,
              dependenteId: null,
              cliente: { pf: { cpf: '12345678900' } },
            },
          ],
        }),
      });
    });
  });

  describe('reuso da isencao do servidor publico', () => {
    const categoriaServidor = {
      ...categoriaPadrao,
      servidorPublico: true,
      modalidade: {
        ...categoriaPadrao.modalidade,
        evento: {
          ...categoriaPadrao.modalidade.evento,
          permiteServidorPublico: true,
          vagasServidorPublico: null as number | null,
        },
      },
    };

    const atletaServidor = (cpf: string) => ({
      categoriaId: 'categoria-1',
      loteId: 'lote-1',
      matriculaServidor: '12345',
      atleta: {
        nomeCompleto: `Servidor ${cpf}`,
        cpf,
        dataNascimento: '1990-01-01',
        genero: 'FEMININO' as const,
        pcd: false,
      },
    });

    beforeEach(() => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaServidor);
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = {
        create: jest.fn().mockResolvedValue({ id: 'inscricao-nova' }),
      };
      tx.servidorPublico = {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      tx.pagamento = { create: jest.fn().mockResolvedValue({ id: 'pag-1' }) };
    });

    it('libera a isencao quando a inscricao anterior foi cancelada', async () => {
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: 'inscricao-cancelada',
        utilizadoEm: new Date(),
        inscricao: { status: StatusInscricao.CANCELADA },
      });

      const res = await service.createBatch(usuarioId, {
        items: [atletaServidor('11111111111')],
      });

      expect(res.valorTotal).toBe(0);
      expect(tx.servidorPublico.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ inscricaoId: 'inscricao-nova' }),
        }),
      );
    });

    it('continua bloqueando quando a inscricao anterior ainda esta pendente', async () => {
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: 'inscricao-pendente',
        utilizadoEm: new Date(),
        inscricao: { status: StatusInscricao.PENDENTE_PAGAMENTO },
      });

      await expect(
        service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] }),
      ).rejects.toThrow(ConflictException);
    });

    it('desfaz o pedido se outra compra amarrou o servidor no meio do caminho', async () => {
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: null,
        utilizadoEm: null,
        inscricao: null,
      });
      tx.servidorPublico.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] }),
      ).rejects.toThrow(ConflictException);
    });

    describe('limite de vagas na ultima vaga', () => {
      const comLimite = (vagas: number) => ({
        ...categoriaServidor,
        modalidade: {
          ...categoriaServidor.modalidade,
          evento: { ...categoriaServidor.modalidade.evento, vagasServidorPublico: vagas },
        },
      });

      beforeEach(() => {
        prisma.categoria.findUnique.mockResolvedValue(comLimite(500));
        prisma.servidorPublico.findFirst.mockResolvedValue({
          id: 'servidor-1',
          matricula: '12345',
          inscricaoId: null,
          utilizadoEm: null,
          inscricao: null,
        });
        tx.$queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
        tx.servidorPublico.count = jest.fn().mockResolvedValue(499);
      });

      it('trava o evento e reconta dentro da transacao antes de gravar', async () => {
        // Fora da transacao ainda havia 1 vaga (499 de 500)
        prisma.servidorPublico.count.mockResolvedValue(499);

        const res = await service.createBatch(usuarioId, {
          items: [atletaServidor('11111111111')],
        });

        expect(res.valorTotal).toBe(0);
        expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
        expect(tx.servidorPublico.count).toHaveBeenCalledWith({
          where: expect.objectContaining({ eventoId: 'evento-1' }),
        });
        expect(tx.servidorPublico.updateMany).toHaveBeenCalled();
      });

      it('recusa quando outra compra levou a ultima vaga enquanto esta esperava', async () => {
        // Na checagem de fora: 499 (passa). Depois da trava: 500 (a outra entrou).
        prisma.servidorPublico.count.mockResolvedValue(499);
        tx.servidorPublico.count.mockResolvedValue(500);

        await expect(
          service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] }),
        ).rejects.toThrow(/já foram esgotadas/);
        expect(tx.inscricao.create).not.toHaveBeenCalled();
        expect(tx.servidorPublico.updateMany).not.toHaveBeenCalled();
      });

      it('evento sem limite nao usa a trava', async () => {
        prisma.categoria.findUnique.mockResolvedValue(categoriaServidor);

        await service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] });

        expect(tx.$queryRaw).not.toHaveBeenCalled();
      });
    });

    it('servidor da lista disputa categoria comum de graca', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaServidor,
        servidorPublico: false,
      });
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: null,
        utilizadoEm: null,
        inscricao: null,
      });

      const res = await service.createBatch(usuarioId, {
        items: [atletaServidor('11111111111')],
      });

      expect(res.valorTotal).toBe(0);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isServidorPublico: true }),
      });
    });

    it('pedido gratuito so de servidores leva o rotulo de isencao de servidor', async () => {
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        inscricaoId: null,
        utilizadoEm: null,
        inscricao: null,
      });

      await service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] });

      expect(tx.pagamento.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ gateway: 'ISENCAO_SERVIDOR_PUBLICO' }),
      });
    });

    it('recusa modelo de camisa que nao e do evento', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaPadrao,
        servidorPublico: false,
        modalidade: {
          ...categoriaPadrao.modalidade,
          evento: { ...categoriaPadrao.modalidade.evento, possuiCamisa: true },
        },
      });
      prisma.modeloCamisa = { findFirst: jest.fn().mockResolvedValue(null) };

      await expect(
        service.createBatch(usuarioId, {
          items: [
            {
              categoriaId: 'categoria-1',
              loteId: 'lote-1',
              tamanhoCamisa: 'M',
              modeloCamisaId: '00000000-0000-0000-0000-000000000000',
              atleta: {
                nomeCompleto: 'Atleta Comum',
                cpf: '33333333333',
                dataNascimento: '1990-01-01',
                genero: 'FEMININO' as const,
                pcd: false,
              },
            },
          ],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('matricula fora da lista em categoria comum nao sai de graca', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaServidor,
        servidorPublico: false,
      });
      prisma.servidorPublico.findFirst.mockResolvedValue(null);

      await expect(
        service.createBatch(usuarioId, { items: [atletaServidor('11111111111')] }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa a categoria de servidor pela inscricao individual', async () => {
      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('validar matricula nao devolve o nome do servidor', async () => {
      prisma.evento.findUnique.mockResolvedValue({
        permiteServidorPublico: true,
        vagasServidorPublico: null,
      });
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-1',
        matricula: '12345',
        cpf: '11111111111',
        nome: 'MARIA DA SILVA',
        inscricao: null,
      });

      const res = await service.validarServidor({
        eventoId,
        cpf: '111.111.111-11',
        matricula: '12345',
      });

      expect(res.valido).toBe(true);
      expect(JSON.stringify(res)).not.toContain('MARIA');
    });

    it('conta os servidores do proprio carrinho no limite de vagas', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaServidor,
        modalidade: {
          ...categoriaServidor.modalidade,
          evento: { ...categoriaServidor.modalidade.evento, vagasServidorPublico: 1 },
        },
      });
      prisma.servidorPublico.count.mockResolvedValue(0);
      prisma.servidorPublico.findFirst.mockResolvedValue({
        id: 'servidor-x',
        matricula: '12345',
        inscricaoId: null,
        utilizadoEm: null,
        inscricao: null,
      });

      // Sobrou 1 vaga e o carrinho traz 2 servidores: o segundo nao cabe.
      await expect(
        service.createBatch(usuarioId, {
          items: [atletaServidor('11111111111'), atletaServidor('22222222222')],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });
  });

  describe('evento 100% gratuito', () => {
    const categoriaGratuita = (vagas: number | null = null, extras: object = {}) => ({
      ...categoriaPadrao,
      servidorPublico: false,
      modalidade: {
        ...categoriaPadrao.modalidade,
        evento: {
          ...categoriaPadrao.modalidade.evento,
          eventoGratuito: true,
          vagasEventoGratuito: vagas,
          permiteServidorPublico: false,
          vagasServidorPublico: null,
          ...extras,
        },
      },
    });

    const atleta = (cpf: string, extras: object = {}) => ({
      categoriaId: 'categoria-1',
      loteId: 'lote-1',
      atleta: {
        nomeCompleto: `Atleta ${cpf}`,
        cpf,
        dataNascimento: '1990-01-01',
        genero: 'FEMININO' as const,
        pcd: false,
      },
      ...extras,
    });

    beforeEach(() => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita());
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = {
        create: jest.fn().mockResolvedValue({ id: 'inscricao-nova' }),
        count: jest.fn().mockResolvedValue(0),
      };
      tx.pagamento = { create: jest.fn().mockResolvedValue({ id: 'pag-1' }) };
      tx.$queryRaw = jest.fn().mockResolvedValue([{ '?column?': 1 }]);
    });

    it('confirma na hora a R$ 0 mesmo com preco cadastrado no lote', async () => {
      // O lote tem preco de R$ 60 (beforeEach geral)
      const res = await service.createBatch(usuarioId, { items: [atleta('11111111111')] });

      expect(res.valorTotal).toBe(0);
      expect(res.status).toBe('CONFIRMADA');
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          isGratuitoEvento: true,
          isServidorPublico: false,
          status: StatusInscricao.CONFIRMADA,
        }),
      });
      expect(tx.pagamento.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ valor: 0, comissaoPlataforma: 0, gateway: 'GRATUITO' }),
      });
    });

    it('camisa opcional tambem sai de graca', async () => {
      prisma.categoria.findUnique.mockResolvedValue(
        categoriaGratuita(null, {
          possuiCamisa: true,
          camisaOpcional: true,
          valorCamisaOpcional: '30',
        }),
      );

      const res = await service.createBatch(usuarioId, {
        items: [atleta('11111111111', { incluiCamisa: true, tamanhoCamisa: 'M' })],
      });

      expect(res.valorTotal).toBe(0);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ incluiCamisa: true, valorCamisa: null, tamanhoCamisa: 'M' }),
      });
    });

    it('ignora cupom e matricula de servidor', async () => {
      await service.createBatch(usuarioId, {
        items: [atleta('11111111111', { cupomCodigo: 'BB10', matriculaServidor: '123' })],
      });

      expect(prisma.cupom.findUnique).not.toHaveBeenCalled();
      expect(prisma.servidorPublico.findFirst).not.toHaveBeenCalled();
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ cupomId: null, isServidorPublico: false }),
      });
    });

    it('idoso nao precisa mandar documento', async () => {
      prisma.categoria.findUnique.mockResolvedValue(
        categoriaGratuita(null, { aplicaDescontoIdoso: true, percentualDescontoIdoso: '50' }),
      );

      const res = await service.createBatch(usuarioId, {
        items: [
          {
            categoriaId: 'categoria-1',
            loteId: 'lote-1',
            atleta: {
              nomeCompleto: 'Atleta Idoso',
              cpf: '11111111111',
              dataNascimento: '1950-01-01',
              genero: 'MASCULINO' as const,
              pcd: false,
            },
          },
        ],
      });

      expect(res.valorTotal).toBe(0);
    });

    it('recusa quando as vagas gratuitas ja acabaram', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita(2000));
      prisma.inscricao.count.mockResolvedValue(2000);

      await expect(
        service.createBatch(usuarioId, { items: [atleta('11111111111')] }),
      ).rejects.toThrow(/2000 vagas gratuitas/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('conta os atletas do proprio carrinho no limite', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita(2000));
      prisma.inscricao.count.mockResolvedValue(1999);

      await expect(
        service.createBatch(usuarioId, {
          items: [atleta('11111111111'), atleta('22222222222')],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('trava e reconta dentro da transacao na ultima vaga', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita(2000));
      prisma.inscricao.count.mockResolvedValue(1999);
      tx.inscricao.count.mockResolvedValue(1999);

      const res = await service.createBatch(usuarioId, { items: [atleta('11111111111')] });

      expect(res.valorTotal).toBe(0);
      expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
      expect(tx.inscricao.count).toHaveBeenCalledWith({
        where: expect.objectContaining({
          isGratuitoEvento: true,
          categoria: { modalidade: { eventoId } },
        }),
      });
    });

    it('recusa quando outra compra levou a ultima vaga enquanto esta esperava', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita(2000));
      prisma.inscricao.count.mockResolvedValue(1999);
      tx.inscricao.count.mockResolvedValue(2000);

      await expect(
        service.createBatch(usuarioId, { items: [atleta('11111111111')] }),
      ).rejects.toThrow(/já foram preenchidas/);
      expect(tx.inscricao.create).not.toHaveBeenCalled();
    });

    it('sem limite de vagas nao usa a trava', async () => {
      await service.createBatch(usuarioId, { items: [atleta('11111111111')] });

      expect(tx.$queryRaw).not.toHaveBeenCalled();
    });

    it('recusa a inscricao individual (sem carrinho) do evento gratuito', async () => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaGratuita(2000));

      await expect(service.create(usuarioId, dto)).rejects.toThrow(BadRequestException);
    });
  });

  describe('limite de usos do cupom', () => {
    const cupomLimitado = {
      id: 'cupom-1',
      codigo: 'BB10',
      ativo: true,
      validoAte: null,
      percentualDesconto: '10',
      quantidadeMaxima: 1 as number | null,
    };

    const atletaComCupom = (cpf: string) => ({
      categoriaId: 'categoria-1',
      loteId: 'lote-1',
      cupomCodigo: 'bb10',
      atleta: {
        nomeCompleto: `Atleta ${cpf}`,
        cpf,
        dataNascimento: '1990-01-01',
        genero: 'FEMININO' as const,
        pcd: false,
      },
    });

    beforeEach(() => {
      prisma.cupom.findFirst = jest.fn().mockResolvedValue(cupomLimitado);
      prisma.cupom.findUnique.mockResolvedValue(cupomLimitado);
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = {
        create: jest.fn().mockResolvedValue({ id: 'inscricao-nova' }),
      };
    });

    it('nao conta as pendentes do proprio comprador nem as antigas', async () => {
      await service.createBatch(usuarioId, { items: [atletaComCupom('11111111111')] });

      const where = prisma.inscricao.count.mock.calls[0][0].where;
      expect(where.cupomId).toBe('cupom-1');
      expect(where.OR).toEqual([
        { status: StatusInscricao.CONFIRMADA },
        {
          status: StatusInscricao.PENDENTE_PAGAMENTO,
          dataInscricao: { gte: expect.any(Date) },
          clienteId: { not: clienteId },
        },
      ]);
      // Janela de reserva = validade do PIX (24h).
      const limite: Date = where.OR[1].dataInscricao.gte;
      const horas = (Date.now() - limite.getTime()) / 3_600_000;
      expect(horas).toBeGreaterThan(23.9);
      expect(horas).toBeLessThan(24.1);
    });

    it('aceita o cupom de 1 uso quando so ha tentativa do proprio comprador', async () => {
      // A contagem ja exclui as pendentes dele, entao volta 0.
      prisma.inscricao.count.mockResolvedValue(0);

      await service.createBatch(usuarioId, { items: [atletaComCupom('11111111111')] });

      expect(tx.cupom.update).toHaveBeenCalledTimes(1);
      expect(tx.inscricao.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ cupomId: 'cupom-1' }),
        }),
      );
    });

    it('recusa quando o limite ja foi usado por outros', async () => {
      prisma.inscricao.count.mockResolvedValue(1);

      await expect(
        service.createBatch(usuarioId, { items: [atletaComCupom('11111111111')] }),
      ).rejects.toThrow('Este cupom já atingiu o limite máximo de usos.');
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('conta os atletas do proprio carrinho no limite do cupom', async () => {
      prisma.inscricao.count.mockResolvedValue(0);

      // Cupom de 1 uso com 2 atletas: o segundo nao cabe.
      await expect(
        service.createBatch(usuarioId, {
          items: [atletaComCupom('11111111111'), atletaComCupom('22222222222')],
        }),
      ).rejects.toThrow(/só tem 1 uso/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('cupom sem limite aceita o carrinho inteiro', async () => {
      prisma.cupom.findFirst.mockResolvedValue({ ...cupomLimitado, quantidadeMaxima: null });
      prisma.inscricao.count.mockResolvedValue(50);

      await service.createBatch(usuarioId, {
        items: [atletaComCupom('11111111111'), atletaComCupom('22222222222')],
      });

      expect(tx.inscricao.create).toHaveBeenCalledTimes(2);
    });

    it('grava a equipe informada (limpa) e deixa vazio como null', async () => {
      const semLimite = { ...cupomLimitado, quantidadeMaxima: null };
      prisma.cupom.findFirst.mockResolvedValue(semLimite);
      prisma.cupom.findUnique.mockResolvedValue(semLimite);
      await service.createBatch(usuarioId, {
        items: [
          { ...atletaComCupom('11111111111'), equipe: '  Corre   Iguatu  ' },
          { ...atletaComCupom('22222222222'), equipe: '   ' },
        ],
      });

      const equipes = tx.inscricao.create.mock.calls.map((c: any) => c[0].data.equipe);
      expect(equipes).toEqual(['Corre Iguatu', null]);
    });

    it('cupom de 100% entra de graca, sem taxa do site', async () => {
      const cupom100 = { ...cupomLimitado, percentualDesconto: '100', quantidadeMaxima: null, cortesiaSemTaxa: false };
      prisma.cupom.findFirst.mockResolvedValue(cupom100);
      prisma.cupom.findUnique.mockResolvedValue(cupom100);
      tx.pagamento = { create: jest.fn() };

      const res = await service.createBatch(usuarioId, { items: [atletaComCupom('11111111111')] });

      expect(res.valorTotal).toBe(0);
      expect(res.status).toBe('CONFIRMADA');
      expect(tx.pagamento.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ valor: 0, comissaoPlataforma: 0, gateway: 'GRATUITO' }),
      });
    });
  });

  describe('desconto para funcionarios', () => {
    const categoriaFuncionario = {
      ...categoriaPadrao,
      servidorPublico: false,
      modalidade: {
        ...categoriaPadrao.modalidade,
        evento: {
          ...categoriaPadrao.modalidade.evento,
          permiteFuncionarios: true,
          percentualFuncionarios: '50',
          vagasFuncionarios: null as number | null,
        },
      },
    };

    const atletaFuncionario = (
      cpf: string,
      nomeCompleto = 'José Uchôa de Lima',
      matriculaFuncionario = '18',
    ) => ({
      categoriaId: 'categoria-1',
      loteId: 'lote-1',
      matriculaFuncionario,
      atleta: {
        nomeCompleto,
        cpf,
        dataNascimento: '1990-01-01',
        genero: 'MASCULINO' as const,
        pcd: false,
      },
    });

    // Lista da Dakota: so contrato e nome, sem CPF.
    const linhaLista = (extra: Record<string, unknown> = {}) => ({
      id: 'func-18',
      eventoId,
      matricula: '18',
      nome: 'Jose Uchoa de Lima',
      cpf: null,
      inscricaoId: null,
      inscricao: null,
      ...extra,
    });

    beforeEach(() => {
      prisma.categoria.findUnique.mockResolvedValue(categoriaFuncionario);
      prisma.funcionarioEmpresa = {
        findFirst: jest.fn().mockResolvedValue(linhaLista()),
        count: jest.fn().mockResolvedValue(0),
      };
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = {
        create: jest.fn().mockResolvedValue({ id: 'inscricao-nova' }),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
      tx.funcionarioEmpresa = {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      };
    });

    it('aplica o desconto, grava o percentual e amarra o contrato', async () => {
      const res = await service.createBatch(usuarioId, {
        items: [atletaFuncionario('11111111111')],
      });

      // Preco 60 com 50% de funcionario.
      expect(res.valorTotal).toBe(30);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          isFuncionario: true,
          matriculaFuncionario: '18',
          percentualFuncionario: 50,
          status: StatusInscricao.PENDENTE_PAGAMENTO,
        }),
      });
      expect(tx.funcionarioEmpresa.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: expect.objectContaining({ id: 'func-18' }),
          data: expect.objectContaining({ inscricaoId: 'inscricao-nova' }),
        }),
      );
    });

    it('recusa quando o nome do atleta nao confere com o da lista', async () => {
      await expect(
        service.createBatch(usuarioId, {
          items: [atletaFuncionario('11111111111', 'Pedro Alves')],
        }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa contrato que nao esta na lista', async () => {
      prisma.funcionarioEmpresa.findFirst.mockResolvedValue(null);

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(NotFoundException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('com CPF na lista, vale o CPF', async () => {
      prisma.funcionarioEmpresa.findFirst.mockResolvedValue(
        linhaLista({ cpf: '99999999999' }),
      );

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(NotFoundException);
    });

    it('recusa contrato ja usado por outra conta', async () => {
      prisma.funcionarioEmpresa.findFirst.mockResolvedValue(
        linhaLista({
          inscricaoId: 'inscricao-outra',
          inscricao: {
            id: 'inscricao-outra',
            status: StatusInscricao.CONFIRMADA,
            clienteId: 'outro-cliente',
            atletaCpf: '22222222222',
          },
        }),
      );

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('pendente de outra conta tambem bloqueia', async () => {
      prisma.funcionarioEmpresa.findFirst.mockResolvedValue(
        linhaLista({
          inscricaoId: 'inscricao-outra',
          inscricao: {
            id: 'inscricao-outra',
            status: StatusInscricao.PENDENTE_PAGAMENTO,
            clienteId: 'outro-cliente',
            atletaCpf: '11111111111',
          },
        }),
      );

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(ConflictException);
    });

    it('nova tentativa da mesma conta cancela a anterior nao paga', async () => {
      prisma.funcionarioEmpresa.findFirst.mockResolvedValue(
        linhaLista({
          inscricaoId: 'inscricao-antiga',
          inscricao: {
            id: 'inscricao-antiga',
            status: StatusInscricao.PENDENTE_PAGAMENTO,
            clienteId,
            atletaCpf: '11111111111',
          },
        }),
      );

      const res = await service.createBatch(usuarioId, {
        items: [atletaFuncionario('11111111111')],
      });

      expect(res.valorTotal).toBe(30);
      expect(tx.inscricao.updateMany).toHaveBeenCalledWith({
        where: { id: 'inscricao-antiga', status: StatusInscricao.PENDENTE_PAGAMENTO },
        data: { status: StatusInscricao.CANCELADA },
      });
    });

    it('nao acumula com cupom', async () => {
      prisma.cupom.findFirst = jest.fn().mockResolvedValue({
        id: 'cupom-1',
        codigo: 'PROMO',
        ativo: true,
        validoAte: null,
        quantidadeMaxima: null,
      });

      await expect(
        service.createBatch(usuarioId, {
          items: [{ ...atletaFuncionario('11111111111'), cupomCodigo: 'PROMO' }],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa o mesmo contrato para dois atletas do carrinho', async () => {
      await expect(
        service.createBatch(usuarioId, {
          items: [
            atletaFuncionario('11111111111'),
            atletaFuncionario('22222222222'),
          ],
        }),
      ).rejects.toThrow(ConflictException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('respeita o limite de vagas contando o proprio carrinho', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaFuncionario,
        modalidade: {
          ...categoriaFuncionario.modalidade,
          evento: { ...categoriaFuncionario.modalidade.evento, vagasFuncionarios: 1 },
        },
      });
      prisma.funcionarioEmpresa.findFirst
        .mockResolvedValueOnce(linhaLista())
        .mockResolvedValueOnce(
          linhaLista({ id: 'func-20', matricula: '20', nome: 'Ana Claudia de Queiroz Lopes' }),
        );

      await expect(
        service.createBatch(usuarioId, {
          items: [
            atletaFuncionario('11111111111'),
            atletaFuncionario('22222222222', 'Ana Claudia Lopes', '20'),
          ],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('recusa quando o desconto nao esta liberado no evento', async () => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaFuncionario,
        modalidade: {
          ...categoriaFuncionario.modalidade,
          evento: { ...categoriaFuncionario.modalidade.evento, permiteFuncionarios: false },
        },
      });

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(BadRequestException);
    });

    it('desfaz o pedido se outra compra amarrou o contrato no meio do caminho', async () => {
      tx.funcionarioEmpresa.updateMany.mockResolvedValue({ count: 0 });

      await expect(
        service.createBatch(usuarioId, { items: [atletaFuncionario('11111111111')] }),
      ).rejects.toThrow(ConflictException);
    });

    it('atleta sem contrato no mesmo evento paga preco cheio', async () => {
      const { matriculaFuncionario: _, ...semContrato } = atletaFuncionario('11111111111');

      const res = await service.createBatch(usuarioId, { items: [semContrato] });

      expect(res.valorTotal).toBe(60);
      expect(prisma.funcionarioEmpresa.findFirst).not.toHaveBeenCalled();
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ isFuncionario: false, percentualFuncionario: null }),
      });
    });

    it('validar contrato devolve o percentual e nao devolve o nome da lista', async () => {
      prisma.evento.findUnique.mockResolvedValue({
        id: eventoId,
        permiteFuncionarios: true,
        percentualFuncionarios: '50',
        vagasFuncionarios: null,
      });

      const res = await service.validarFuncionario(usuarioId, {
        eventoId,
        matricula: '18',
        nome: 'José Uchôa de Lima',
        cpf: '111.111.111-11',
      });

      expect(res.valido).toBe(true);
      expect(res.percentual).toBe(50);
      expect(JSON.stringify(res)).not.toContain('Uchoa');
    });

    it('inscricao com desconto de funcionario nao pode ser transferida', async () => {
      prisma.inscricao.findUnique = jest.fn().mockResolvedValue({
        id: 'inscricao-1',
        clienteId,
        status: StatusInscricao.CONFIRMADA,
        kitEntregueEm: null,
        isFuncionario: true,
        categoria: {
          modalidade: {
            evento: { permiteTransferencia: true, camisasBloqueadas: false },
          },
        },
      });

      await expect(
        service.transferirInscricao(usuarioId, 'inscricao-1', 'outro@exemplo.com'),
      ).rejects.toThrow(BadRequestException);
    });
  });

  describe('desconto PCD', () => {
    const { mkdirSync, writeFileSync, rmSync } = require('fs');
    const { join } = require('path');
    const pasta = join(process.cwd(), 'uploads', 'documentos');
    const arquivo = 'teste-laudo-pcd.jpg';

    beforeAll(() => {
      mkdirSync(pasta, { recursive: true });
      writeFileSync(join(pasta, arquivo), 'x');
    });
    afterAll(() => {
      rmSync(join(pasta, arquivo), { force: true });
    });

    const eventoPcd = {
      ...categoriaPadrao.modalidade.evento,
      aplicaDescontoIdoso: false,
      percentualDescontoIdoso: null,
      aplicaDescontoPcd: true,
      percentualDescontoPcd: '50',
    };
    const atletaPcd = (extra: Record<string, unknown> = {}) => ({
      categoriaId: 'categoria-1',
      loteId: 'lote-1',
      atleta: {
        nomeCompleto: 'Atleta PCD',
        cpf: '52998224725',
        dataNascimento: '1990-01-01',
        genero: 'FEMININO' as const,
        pcd: true,
      },
      ...extra,
    });

    beforeEach(() => {
      prisma.categoria.findUnique.mockResolvedValue({
        ...categoriaPadrao,
        servidorPublico: false,
        modalidade: { ...categoriaPadrao.modalidade, evento: eventoPcd },
      });
      prisma.evento.findUnique.mockResolvedValue(eventoPcd);
      tx.pedido = { create: jest.fn().mockResolvedValue({ id: 'pedido-1' }) };
      tx.inscricao = { create: jest.fn().mockResolvedValue({ id: 'inscricao-nova' }) };
    });

    it('exige o documento do PCD', async () => {
      await expect(
        service.createBatch(usuarioId, { items: [atletaPcd()] }),
      ).rejects.toThrow(/desconto PCD/);
      expect(prisma.$transaction).not.toHaveBeenCalled();
    });

    it('com documento, leva o desconto e marca a inscricao como PCD', async () => {
      const res = await service.createBatch(usuarioId, {
        items: [atletaPcd({ documentoIdosoUrl: `/uploads/documentos/${arquivo}` })],
      });

      expect(res.valorTotal).toBe(30);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({
          descontoPcd: true,
          documentoIdosoUrl: `/uploads/documentos/${arquivo}`,
          documentoIdosoStatus: 'PENDENTE',
        }),
      });
    });

    it('atleta que nao e PCD paga cheio e nao precisa de documento', async () => {
      const item = atletaPcd();
      item.atleta.pcd = false;

      const res = await service.createBatch(usuarioId, { items: [item] });

      expect(res.valorTotal).toBe(60);
      expect(tx.inscricao.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ descontoPcd: false, documentoIdosoUrl: null }),
      });
    });
  });
});
