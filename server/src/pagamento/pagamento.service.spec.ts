import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { PagamentoService } from './pagamento.service';
import { PrismaService } from '../prisma/prisma.service';
import { GATEWAY_PAGAMENTO } from './gateway.port';
import { MercadoPagoOAuthService } from './mercadopago/mercadopago-oauth.service';
import { EmailService } from '../email/email.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificacaoAdminService } from '../admin/notificacao-admin.service';
import { TarifaService } from './tarifa.service';
import { ConfigService } from '@nestjs/config';

describe('PagamentoService', () => {
  // Variaveis de ambiente lidas pelo TarifaService; vazio = padroes.
  let config: Record<string, string> = {};
  let service: PagamentoService;
  let prisma: any;
  let gateway: any;
  let mpOAuth: any;
  let emailService: any;
  let auditLogService: any;
  let notificacaoAdminService: any;

  const usuarioId = 'usuario-1';
  const clienteId = 'cliente-1';
  const inscricaoPadrao = {
    id: 'inscricao-1',
    clienteId,
    loteId: 'lote-1',
    status: 'PENDENTE_PAGAMENTO',
    categoria: {
      modalidadeId: 'modalidade-1',
      modalidade: {
        eventoId: 'evento-1',
        evento: {
          organizadorId: 'organizador-1',
          nome: 'Corrida Teste',
          dataInicio: new Date(),
          local: 'Rua Principal',
          cidade: 'Fortaleza',
          estado: 'CE',
          organizador: { asaasWalletId: 'wal_123', comissaoPercentual: 10 },
        },
      },
    },
    cliente: {
      pf: { nomeCompleto: 'Atleta Teste', cpf: '12345678900' },
      usuario: { email: 'atleta@teste.com' },
    },
  };

  beforeEach(async () => {
    prisma = {
      cliente: { findUnique: jest.fn() },
      inscricao: { findUnique: jest.fn(), findMany: jest.fn(), update: jest.fn(), updateMany: jest.fn() },
      evento: { findUnique: jest.fn().mockResolvedValue({ aplicaDescontoIdoso: false, organizador: { asaasWalletId: 'wal_123', comissaoPercentual: 10 } }) },
      cupom: { findUnique: jest.fn().mockResolvedValue(null) },
      pagamento: {
        findFirst: jest.fn(),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        findUnique: jest.fn(),
        update: jest.fn(),
        updateMany: jest.fn(),
      },
      pedido: { findUnique: jest.fn().mockResolvedValue(null) },
      comboCompra: { findFirst: jest.fn().mockResolvedValue(null) },
      loteModalidadePreco: { findUnique: jest.fn().mockResolvedValue({ id: 'preco-1', valor: '60' }) },
      $transaction: jest.fn(),
    };

    mpOAuth = {
      obterTokenValido: jest.fn().mockResolvedValue('TOKEN-ORG'),
      recebedorEhAPropriaPlataforma: jest.fn().mockResolvedValue(false),
    };

    gateway = {
      nome: 'mercadopago',
      gerarCobrancaPix: jest.fn().mockResolvedValue({
        gatewayPaymentId: 'mp_123',
        status: 'PENDENTE',
        pixCopiaECola: 'pix_copia_e_cola',
        pixQrCodeUrl: 'https://qr.url',
      }),
      processarPagamentoCartao: jest.fn().mockResolvedValue({
        gatewayPaymentId: 'mp_456',
        status: 'APROVADO',
      }),
      consultarCobranca: jest.fn().mockResolvedValue(null),
    };

    emailService = {
      enviarConfirmacaoInscricaoBatch: jest.fn().mockResolvedValue(true),
    };

    auditLogService = {
      log: jest.fn(),
    };

    notificacaoAdminService = {
      notificarComissao: jest.fn(),
    };

    config = {};
    const moduleRef = await Test.createTestingModule({
      providers: [
        PagamentoService,
        { provide: PrismaService, useValue: prisma },
        { provide: GATEWAY_PAGAMENTO, useValue: gateway },
        { provide: MercadoPagoOAuthService, useValue: mpOAuth },
        { provide: EmailService, useValue: emailService },
        { provide: AuditLogService, useValue: auditLogService },
        { provide: NotificacaoAdminService, useValue: notificacaoAdminService },
        TarifaService,
        // Sem overrides, o TarifaService usa os padroes: PIX R$ 1,99 fixo e
        // cartao 2,99% por parcela + R$ 0,49.
        { provide: ConfigService, useValue: { get: (k: string) => config[k] } },
      ],
    }).compile();

    service = moduleRef.get(PagamentoService);

    prisma.cliente.findUnique.mockResolvedValue({ id: clienteId, usuarioId });
    prisma.inscricao.findMany.mockResolvedValue([inscricaoPadrao]);
    prisma.inscricao.findUnique.mockResolvedValue(inscricaoPadrao);
    prisma.pagamento.findFirst.mockResolvedValue(null);
    prisma.loteModalidadePreco.findUnique.mockResolvedValue({
      id: 'preco-1',
      valor: '60',
    });
    prisma.pagamento.create.mockResolvedValue({
      id: 'pagamento-1',
      inscricaoId: inscricaoPadrao.id,
      status: 'PENDENTE',
    });
    // `create` usa a forma em array e `confirmarPagamento` a forma com callback.
    prisma.$transaction.mockImplementation((arg: any) =>
      typeof arg === 'function'
        ? arg(prisma)
        : Promise.resolve([
            { id: 'pagamento-1', inscricaoId: inscricaoPadrao.id, status: 'PENDENTE' },
          ]),
    );
  });

  describe('create', () => {
    const dto = { inscricaoId: 'inscricao-1', metodo: 'PIX' as const };

    it('lança NotFoundException se a inscrição não existir', async () => {
      prisma.inscricao.findMany.mockResolvedValue([]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lança ConflictException se a inscrição já estiver confirmada', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        {
          ...inscricaoPadrao,
          status: 'CONFIRMADA',
        },
      ]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        ConflictException,
      );
    });

    it('cria o pagamento no gateway configurado', async () => {
      const resultado = await service.create(usuarioId, dto);

      expect(prisma.pagamento.create).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({
            inscricaoId: inscricaoPadrao.id,
            // 60 de inscricao; a tarifa do PIX sai do repasse do organizador
            valor: 60,
            metodo: 'PIX',
            status: 'PENDENTE',
            gateway: 'mercadopago',
          }),
        }),
      );
      expect(resultado).toEqual(expect.objectContaining({ id: 'pagamento-1' }));
    });

    it('não cobra o servidor público isento num pedido misto', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        inscricaoPadrao,
        { ...inscricaoPadrao, id: 'inscricao-servidor', isServidorPublico: true },
      ]);

      await service.create(usuarioId, { pedidoId: 'pedido-1', metodo: 'PIX' as const });

      // So a inscricao pagante (60) entra; o servidor nao soma mais 60.
      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ valor: 60 }),
      );
    });

    it('usa a comissao propria do evento no lugar da do organizador', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        {
          ...inscricaoPadrao,
          categoria: {
            ...inscricaoPadrao.categoria,
            modalidade: {
              ...inscricaoPadrao.categoria.modalidade,
              evento: { ...inscricaoPadrao.categoria.modalidade.evento, comissaoPercentual: '5' },
            },
          },
        },
      ]);

      await service.create(usuarioId, dto);

      // 5% de 60, e nao os 10% do organizador.
      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ comissaoPlataforma: 3 }),
      );
    });

    it('cobra o funcionário com o percentual gravado na inscrição', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        inscricaoPadrao,
        {
          ...inscricaoPadrao,
          id: 'inscricao-funcionario',
          isFuncionario: true,
          percentualFuncionario: '50',
        },
      ]);

      await service.create(usuarioId, { pedidoId: 'pedido-1', metodo: 'PIX' as const });

      // 60 cheio + 30 do funcionario = 90 de base, e a comissao sobre os 90.
      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ valor: 90 }),
      );
      expect(prisma.pagamento.create).toHaveBeenCalledWith({
        data: expect.objectContaining({ comissaoPlataforma: 9 }),
      });
    });

    it('recusa gerar cobrança quando o pedido não tem valor a pagar', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        { ...inscricaoPadrao, isServidorPublico: true },
      ]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
      expect(gateway.gerarCobrancaPix).not.toHaveBeenCalled();
    });

    describe('combo', () => {
      const etapa = (id: string, eventoId: string, evento = {}, extra = {}) => ({
        ...inscricaoPadrao,
        id,
        pedidoId: 'pedido-combo',
        ...extra,
        categoria: {
          ...inscricaoPadrao.categoria,
          modalidade: {
            ...inscricaoPadrao.categoria.modalidade,
            eventoId,
            evento: {
              ...inscricaoPadrao.categoria.modalidade.evento,
              nome: eventoId,
              aceitaPix: true,
              aceitaCartao: true,
              comissaoPagaPeloAtleta: true,
              ...evento,
            },
          },
        },
      });
      const item = (extra = {}) => ({
        valor: '110',
        inscricao: { incluiCamisa: false, valorCamisa: null, ...extra },
      });

      beforeEach(() => {
        prisma.comboCompra.findFirst.mockResolvedValue({
          pedidoId: 'pedido-combo',
          comboNome: 'Garapa',
          opcaoNome: 'Curta',
          itens: [item(), item()],
        });
        prisma.inscricao.findMany.mockResolvedValue([etapa('i1', 'oros'), etapa('i2', 'iguatu')]);
      });

      it('pagar por uma etapa cobra o combo inteiro, pelo preco do combo', async () => {
        await service.create(usuarioId, { inscricaoId: 'i1', metodo: 'PIX' as const });

        // 220 + 10% de taxa = 242; a tarifa do PIX e do organizador. Nunca os 60 do lote.
        expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
          expect.objectContaining({
            valor: 242,
            comissaoPlataforma: 22,
            referenciaExterna: 'pedido-combo',
          }),
        );
        expect(prisma.pagamento.create.mock.calls[0][0].data).toMatchObject({
          pedidoId: 'pedido-combo',
          inscricaoId: null,
        });
        expect(prisma.loteModalidadePreco.findUnique).not.toHaveBeenCalled();
      });

      it('soma a camisa opcional gravada na etapa', async () => {
        prisma.comboCompra.findFirst.mockResolvedValue({
          pedidoId: 'pedido-combo',
          comboNome: 'Garapa',
          opcaoNome: 'Curta',
          itens: [item({ incluiCamisa: true, valorCamisa: '40' }), item()],
        });
        await service.create(usuarioId, { pedidoId: 'pedido-combo', metodo: 'PIX' as const });
        expect(gateway.gerarCobrancaPix.mock.calls[0][0].comissaoPlataforma).toBe(26);
      });

      it('nao cobra se uma das provas ja foi cancelada', async () => {
        prisma.inscricao.findMany.mockResolvedValue([
          etapa('i1', 'oros'),
          etapa('i2', 'iguatu', {}, { status: 'CANCELADA' }),
        ]);
        await expect(
          service.create(usuarioId, { inscricaoId: 'i1', metodo: 'PIX' as const }),
        ).rejects.toThrow('não pode mais ser pago');
        expect(gateway.gerarCobrancaPix).not.toHaveBeenCalled();
      });

      it('so aceita a forma de pagamento que todas as provas aceitam', async () => {
        prisma.inscricao.findMany.mockResolvedValue([
          etapa('i1', 'oros'),
          etapa('i2', 'iguatu', { aceitaPix: false }),
        ]);
        await expect(
          service.create(usuarioId, { pedidoId: 'pedido-combo', metodo: 'PIX' as const }),
        ).rejects.toThrow('não aceita pagamento via PIX');
      });

      it('manda um comprovante por prova, mesmo se o primeiro falhar', async () => {
        prisma.pagamento.findFirst.mockResolvedValue({
          id: 'pagamento-1',
          pedidoId: 'pedido-combo',
          valor: 244.42,
          status: 'PENDENTE',
        });
        prisma.pagamento.findUnique.mockResolvedValue({
          id: 'pagamento-1',
          pedidoId: 'pedido-combo',
          valor: 244.42,
        });
        emailService.enviarConfirmacaoInscricaoBatch.mockRejectedValueOnce(new Error('smtp'));

        await service.confirmarPagamento({
          gatewayPaymentId: 'mp_123',
          valorPago: 244.42,
          origem: 'webhook',
        });

        const enviados = emailService.enviarConfirmacaoInscricaoBatch.mock.calls.map((c: any) => c[0]);
        expect(enviados.map((e: any) => e.nomeEvento)).toEqual(['oros', 'iguatu']);
        expect(enviados.map((e: any) => e.atletas[0].inscricaoId)).toEqual(['i1', 'i2']);
        expect(enviados[0].valorTotal).toBe('244.42 (total das 2 provas)');
      });
    });

    it('recusa PIX quando o evento não aceita PIX', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        {
          ...inscricaoPadrao,
          categoria: {
            ...inscricaoPadrao.categoria,
            modalidade: {
              ...inscricaoPadrao.categoria.modalidade,
              evento: {
                ...inscricaoPadrao.categoria.modalidade.evento,
                aceitaPix: false,
              },
            },
          },
        },
      ]);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
      expect(gateway.gerarCobrancaPix).not.toHaveBeenCalled();
    });

    it('recusa cartão quando o evento não aceita cartão', async () => {
      prisma.inscricao.findMany.mockResolvedValue([
        {
          ...inscricaoPadrao,
          categoria: {
            ...inscricaoPadrao.categoria,
            modalidade: {
              ...inscricaoPadrao.categoria.modalidade,
              evento: {
                ...inscricaoPadrao.categoria.modalidade.evento,
                aceitaCartao: false,
              },
            },
          },
        },
      ]);

      await expect(
        service.create(usuarioId, {
          inscricaoId: 'inscricao-1',
          metodo: 'CARTAO_CREDITO' as const,
        }),
      ).rejects.toThrow(BadRequestException);
      expect(gateway.processarPagamentoCartao).not.toHaveBeenCalled();
    });

    it('retém apenas a comissão da plataforma, cobrando na conta do organizador', async () => {
      await service.create(usuarioId, dto);

      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        // base 60, comissão de 10% => R$ 6 para a plataforma; o restante fica
        // com o organizador, na conta dele
        expect.objectContaining({
          comissaoPlataforma: 6,
          tokenRecebedor: 'TOKEN-ORG',
        }),
      );
    });

    it('grava na cobranca a comissao que foi realmente retida', async () => {
      await service.create(usuarioId, dto);

      // Os painels liam este numero recalculando a partir do valor cobrado do
      // atleta — que ja embute a comissao e a tarifa —, e por isso nunca batiam
      // com o extrato. Agora a cobranca guarda o application_fee de verdade.
      const dadosGravados = prisma.pagamento.create.mock.calls[0][0].data;
      expect(dadosGravados.comissaoPlataforma).toBe(6);
      // E o valor cobrado segue sendo outro campo: um nao pode virar o outro.
      expect(dadosGravados.valor).toBeGreaterThan(dadosGravados.comissaoPlataforma);
    });

    it('grava comissao zero quando quem recebe e a propria plataforma', async () => {
      mpOAuth.recebedorEhAPropriaPlataforma.mockResolvedValue(true);

      await service.create(usuarioId, dto);

      // Nada foi retido, entao o painel tem de mostrar zero — nao 10% do valor.
      expect(prisma.pagamento.create.mock.calls[0][0].data.comissaoPlataforma).toBe(0);
    });

    it('não envia comissão quando quem recebe é a própria conta da plataforma', async () => {
      mpOAuth.recebedorEhAPropriaPlataforma.mockResolvedValue(true);

      await service.create(usuarioId, dto);

      // O Mercado Pago recusa application_fee quando o recebedor e a conta dona
      // da aplicacao, e a venda inteira falha. Nao ha o que reter: o dinheiro ja
      // cai todo aqui. O atleta continua pagando o mesmo.
      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ comissaoPlataforma: 0, valor: 60 }),
      );
    });

    it('recusa a cobrança quando o organizador não conectou a conta', async () => {
      mpOAuth.obterTokenValido.mockResolvedValue(null);

      await expect(service.create(usuarioId, dto)).rejects.toThrow(
        BadRequestException,
      );
      expect(gateway.gerarCobrancaPix).not.toHaveBeenCalled();
    });

    it('o atleta paga so a inscricao: a tarifa do gateway sai do organizador', async () => {
      await service.create(usuarioId, dto);

      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ valor: 60, comissaoPlataforma: 6 }),
      );
    });

    it('com TARIFA_PAGA_PELO_ATLETA=true volta a regra antiga', async () => {
      config.TARIFA_PAGA_PELO_ATLETA = 'true';
      await service.create(usuarioId, dto);

      // 60 / (1 - 0,0099): o gross-up faz sobrar exatamente 60 apos a tarifa
      expect(gateway.gerarCobrancaPix).toHaveBeenCalledWith(
        expect.objectContaining({ valor: 60.6 }),
      );
    });

    it('entrega ao organizador o mesmo valor no PIX e no cartão', async () => {
      await service.create(usuarioId, dto);
      const noPix = gateway.gerarCobrancaPix.mock.calls[0][0];

      await service.create(usuarioId, {
        inscricaoId: 'inscricao-1',
        metodo: 'CARTAO_CREDITO' as const,
        parcelas: 6,
        tokenCartao: 'tok_123',
      });
      const noCartao = gateway.processarPagamentoCartao.mock.calls[0][0];

      // A comissao da plataforma nao depende do meio de pagamento.
      expect(noPix.comissaoPlataforma).toBe(6);
      expect(noCartao.comissaoPlataforma).toBe(6);
      // A tarifa e do organizador nos dois: o atleta paga o mesmo.
      expect(noPix.valor).toBe(60);
      expect(noCartao.valor).toBe(60);
    });
  });

  describe('confirmarPagamento', () => {
    const pagamentoPendente = {
      id: 'pagamento-1',
      status: 'PENDENTE',
      valor: '60',
      inscricaoId: inscricaoPadrao.id,
      pedidoId: null,
      gatewayPaymentId: 'mp_123',
    };

    it('não reprocessa um pagamento já aprovado (webhook duplicado)', async () => {
      prisma.pagamento.findFirst.mockResolvedValue({
        ...pagamentoPendente,
        status: 'APROVADO',
      });

      const resultado = await service.confirmarPagamento({
        gatewayPaymentId: 'mp_123',
        valorPago: 60,
        origem: 'webhook',
      });

      expect(resultado).toEqual(
        expect.objectContaining({ jaProcessado: true }),
      );
      expect(prisma.$transaction).not.toHaveBeenCalled();
      expect(emailService.enviarConfirmacaoInscricaoBatch).not.toHaveBeenCalled();
    });

    it('confirma a linha do id do gateway, não um PIX antigo do mesmo pedido', async () => {
      const pixNovo = { ...pagamentoPendente, id: 'pagamento-novo', gatewayPaymentId: 'mp_novo' };
      prisma.pagamento.findFirst.mockImplementation(({ where }: any) =>
        Promise.resolve(where.gatewayPaymentId === 'mp_novo' ? pixNovo : null),
      );
      prisma.pagamento.findUnique.mockResolvedValue({ ...pixNovo, status: 'APROVADO' });

      const resultado = await service.confirmarPagamento({
        gatewayPaymentId: 'mp_novo',
        referenciaExterna: inscricaoPadrao.id,
        valorPago: 60,
        origem: 'reconciliacao',
      });

      expect(resultado).toEqual(
        expect.objectContaining({ confirmado: true, pagamentoId: 'pagamento-novo' }),
      );
      expect(prisma.pagamento.findFirst).toHaveBeenCalledTimes(1);
      expect(prisma.pagamento.update).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'pagamento-novo' } }),
      );
    });

    it('bloqueia a confirmação quando o valor pago é menor que o cobrado', async () => {
      prisma.pagamento.findFirst.mockResolvedValue(pagamentoPendente);

      const resultado = await service.confirmarPagamento({
        gatewayPaymentId: 'mp_123',
        valorPago: 1,
        origem: 'webhook',
      });

      expect(resultado).toEqual(
        expect.objectContaining({ valorDivergente: true }),
      );
      expect(prisma.inscricao.updateMany).not.toHaveBeenCalled();
      expect(emailService.enviarConfirmacaoInscricaoBatch).not.toHaveBeenCalled();
    });

    it('aprova o pagamento, confirma a inscrição e envia os vouchers', async () => {
      prisma.pagamento.findFirst.mockResolvedValue(pagamentoPendente);
      prisma.pagamento.findUnique.mockResolvedValue({
        ...pagamentoPendente,
        status: 'APROVADO',
      });

      const resultado = await service.confirmarPagamento({
        gatewayPaymentId: 'mp_123',
        valorPago: 60,
        origem: 'webhook',
      });

      expect(resultado).toEqual(
        expect.objectContaining({ confirmado: true, pagamentoId: 'pagamento-1' }),
      );
      expect(prisma.pagamento.update).toHaveBeenCalledWith(
        expect.objectContaining({
          data: expect.objectContaining({ status: 'APROVADO' }),
        }),
      );
      expect(prisma.inscricao.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'CONFIRMADA' },
        }),
      );
      expect(emailService.enviarConfirmacaoInscricaoBatch).toHaveBeenCalled();
      expect(notificacaoAdminService.notificarComissao).toHaveBeenCalledWith(6, 60);
    });
  });

  describe('cupom de 100% e gratis', () => {
    const dtoPix = { inscricaoId: inscricaoPadrao.id, metodo: 'PIX' as any };
    const inscricaoComCupom = { ...inscricaoPadrao, cupomId: 'cupom-1' };

    beforeEach(() => {
      prisma.inscricao.findMany.mockResolvedValue([inscricaoComCupom]);
      prisma.cupom.findUnique.mockResolvedValue({
        id: 'cupom-1',
        ativo: true,
        percentualDesconto: '100',
        cortesiaSemTaxa: false,
      });
    });

    it('nao gera cobranca nenhuma, nem so da taxa', async () => {
      await expect(service.create(usuarioId, dtoPix)).rejects.toThrow(
        'Não há valor a pagar neste pedido.',
      );
      expect(gateway.gerarCobrancaPix).not.toHaveBeenCalled();
    });

    it('venda sem cupom continua na conta do organizador', async () => {
      prisma.inscricao.findMany.mockResolvedValue([inscricaoPadrao]);
      await service.create(usuarioId, dtoPix);
      const params = gateway.gerarCobrancaPix.mock.calls[0][0];
      expect(params).toEqual(
        expect.objectContaining({ tokenRecebedor: 'TOKEN-ORG', comissaoPlataforma: 6 }),
      );
      expect(prisma.pagamento.create.mock.calls[0][0].data.naContaDaPlataforma).toBe(false);
    });

    // PIX so da taxa gerado antes da mudanca e pago depois: segue fechando certo.
    it('na confirmacao grava liquido zero do organizador e a tarifa certa', async () => {
      prisma.pagamento.findFirst.mockResolvedValue({
        id: 'pagamento-1',
        status: 'PENDENTE',
        valor: '6.12',
        comissaoPlataforma: '6',
        naContaDaPlataforma: true,
        inscricaoId: inscricaoPadrao.id,
        pedidoId: null,
        gatewayPaymentId: 'mp_123',
      });
      prisma.pagamento.findUnique.mockResolvedValue(null);

      await service.confirmarPagamento({
        gatewayPaymentId: 'mp_123',
        valorPago: 6.12,
        valorLiquido: 6.06,
        origem: 'webhook',
      });

      // Organizador nao recebe nada: liquido dele zero, e o que nao e comissao
      // fica como tarifa, para o repasse no painel fechar em zero.
      const data = prisma.pagamento.update.mock.calls[0][0].data;
      expect(data.valorLiquido).toBe(0);
      expect(data.taxaGateway).toBe(0.12);
    });
  });

  describe('obterStatus', () => {
    it('lança NotFoundException se o pagamento não existir', async () => {
      prisma.pagamento.findUnique.mockResolvedValue(null);

      await expect(service.obterStatus(usuarioId, 'pagamento-1')).rejects.toThrow(
        NotFoundException,
      );
    });

    it('lança ForbiddenException se o pagamento for de outro cliente', async () => {
      prisma.pagamento.findUnique.mockResolvedValue({
        id: 'pagamento-1',
        status: 'PENDENTE',
        inscricaoId: inscricaoPadrao.id,
        inscricao: { clienteId: 'outro-cliente' },
        pedido: null,
      });

      await expect(service.obterStatus(usuarioId, 'pagamento-1')).rejects.toThrow(
        ForbiddenException,
      );
    });

    it('marca como EXPIRADO um PIX vencido que o gateway não recebeu', async () => {
      gateway.consultarCobranca = jest
        .fn()
        .mockResolvedValue({ status: 'PENDING', valor: 60 });

      prisma.pagamento.findUnique.mockResolvedValue({
        id: 'pagamento-1',
        status: 'PENDENTE',
        inscricaoId: inscricaoPadrao.id,
        inscricao: { clienteId },
        pedido: null,
        gatewayPaymentId: 'mp_123',
        expiraEm: new Date(Date.now() - 1000),
      });

      await service.obterStatus(usuarioId, 'pagamento-1');

      expect(prisma.pagamento.updateMany).toHaveBeenCalledWith(
        expect.objectContaining({
          data: { status: 'EXPIRADO' },
        }),
      );
    });
  });

  describe('vaga ja liberada e tentativa anterior em aberto', () => {
    const dto = { pedidoId: 'pedido-1', metodo: 'CARTAO_CREDITO', tokenCartao: 't' } as any;

    it.each(['EXPIRADA', 'CANCELADA'])('nao cobra inscricao %s', async (status) => {
      prisma.inscricao.findMany.mockResolvedValue([{ ...inscricaoPadrao, status }]);
      await expect(service.create(usuarioId, dto)).rejects.toThrow(BadRequestException);
      expect(gateway.processarPagamentoCartao).not.toHaveBeenCalled();
    });

    const aberto = {
      id: 'pag-1',
      status: 'PENDENTE',
      metodo: 'CARTAO_CREDITO',
      gatewayPaymentId: 'mp-antigo',
    };

    it('cartao em analise: nao cobra de novo', async () => {
      prisma.pagamento.findMany.mockResolvedValue([aberto]);
      prisma.pagamento.findUnique.mockResolvedValue(aberto);
      gateway.consultarCobranca.mockResolvedValue({ status: 'PENDENTE', valor: 60 });
      await expect(service.create(usuarioId, dto)).rejects.toThrow(ConflictException);
      expect(gateway.processarPagamentoCartao).not.toHaveBeenCalled();
    });

    it('tentativa anterior ja paga: devolve a confirmada sem cobrar', async () => {
      prisma.pagamento.findMany.mockResolvedValue([aberto]);
      prisma.pagamento.findUnique.mockResolvedValue({ ...aberto, status: 'APROVADO' });
      const res = await service.create(usuarioId, dto);
      expect(res.status).toBe('APROVADO');
      expect(gateway.processarPagamentoCartao).not.toHaveBeenCalled();
    });

    it('cartao recusado no gateway sai de pendente', async () => {
      gateway.consultarCobranca.mockResolvedValue({ status: 'RECUSADO', valor: 60 });
      await service.sincronizarComGateway('mp-antigo', 'reconciliacao');
      expect(prisma.pagamento.updateMany).toHaveBeenCalledWith({
        where: { gatewayPaymentId: 'mp-antigo', status: 'PENDENTE' },
        data: { status: 'RECUSADO' },
      });
    });
  });
});
