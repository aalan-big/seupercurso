import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ComboVitrineService } from './combo-vitrine.service';

const daqui = (dias: number) => new Date(Date.now() + dias * 86_400_000);

describe('ComboVitrineService', () => {
  let prisma: any;
  let compra: any;
  let inscricao: any;
  let combo: any;
  let service: ComboVitrineService;

  const etapa = (id: string, dias: number) => ({
    id: `et-${id}`,
    eventoId: id,
    evento: {
      id,
      nome: id,
      organizadorId: 'org-1',
      status: 'PUBLICADO',
      dataInicio: daqui(dias),
      capacidade: null,
      eventoGratuito: false,
      comissaoPagaPeloAtleta: true,
      aceitaPix: true,
      aceitaCartao: id === 'oros',
      observacaoInterna: 'segredo',
    },
  });
  const opcao = (id: string) => ({
    id,
    nome: id,
    ativo: true,
    quantidade: null,
    etapas: ['oros', 'iguatu'].map((eventoId) => ({
      etapaId: `et-${eventoId}`,
      modalidadeId: `${id}-${eventoId}`,
      modalidade: { id: `${id}-${eventoId}`, nome: id, eventoId, ativo: true },
    })),
  });
  const categoria = (modalidadeId: string, resto = {}) => ({
    id: `cat-${modalidadeId}`,
    modalidadeId,
    nome: 'Geral',
    capacidade: null,
    _count: { inscricoes: 5 },
    ...resto,
  });

  beforeEach(() => {
    combo = {
      id: 'combo-1',
      nome: 'Garapa',
      descricao: null,
      ativo: true,
      organizadorId: 'org-1',
      organizador: { status: 'APROVADO', combosLiberados: true },
      etapas: [etapa('oros', 60), etapa('iguatu', 150)],
      opcoes: [opcao('curta'), opcao('media')],
      lotes: [{ inicioVenda: daqui(-1), fimVenda: daqui(30) }],
    };
    const todas = ['curta', 'media'].flatMap((o) => [
      categoria(`${o}-oros`),
      categoria(`${o}-iguatu`),
    ]);
    prisma = {
      combo: {
        findUnique: jest.fn(() => Promise.resolve(combo)),
        findMany: jest.fn(() => Promise.resolve([combo])),
      },
      categoria: {
        findMany: jest.fn().mockResolvedValue(todas),
        create: jest.fn(),
      },
      modalidade: { findMany: jest.fn().mockResolvedValue([]) },
      modeloCamisa: { findMany: jest.fn().mockResolvedValue([]) },
    };
    compra = {
      loteDaOpcao: jest.fn((_db, _combo, id: string) =>
        Promise.resolve({
          lote: { nome: '1o lote' },
          precos: id === 'curta' ? [100, 120] : [130, 150],
        }),
      ),
      garantirVagas: jest.fn(),
    };
    inscricao = {
      resolverLoteDisponivel: jest.fn().mockResolvedValue({ id: 'l1' }),
    };
    service = new ComboVitrineService(prisma, compra, inscricao);
  });

  it('mostra o preco por prova, o total e so a forma de pagamento em comum', async () => {
    const r = await service.detalhar('combo-1');
    expect(r.disponivel).toBe(true);
    expect(r.opcoes.map((o) => o.total)).toEqual([220, 280]);
    expect(r.opcoes[0].etapas.map((e) => e.valor)).toEqual([100, 120]);
    expect([r.aceitaPix, r.aceitaCartao]).toEqual([true, false]);
  });

  it('distancia sem categoria ganha uma "Geral" so, mesmo com dois visitantes juntos', async () => {
    prisma.modalidade.findMany.mockResolvedValue([{ id: 'curta-oros' }]);
    // O primeiro cria; o segundo, depois da trava, ja encontra a categoria.
    let criadas = 0;
    const tx = {
      $queryRaw: jest.fn(),
      categoria: {
        count: jest.fn(() => Promise.resolve(criadas)),
        create: jest.fn(() => {
          criadas++;
          return Promise.resolve({});
        }),
      },
    };
    // Como a trava do banco: uma transacao de cada vez.
    let fila: Promise<unknown> = Promise.resolve();
    prisma.$transaction = jest.fn((fn: any) => {
      const vez = fila.then(() => fn(tx));
      fila = vez.catch(() => undefined);
      return vez;
    });

    await Promise.all([service.detalhar('combo-1'), service.detalhar('combo-1')]);

    expect(tx.$queryRaw).toHaveBeenCalledTimes(2);
    expect(tx.categoria.create).toHaveBeenCalledTimes(1);
    expect(prisma.categoria.create).not.toHaveBeenCalled();
  });

  it('nao entrega dado interno do evento nem quantidade de inscritos', async () => {
    const texto = JSON.stringify(await service.detalhar('combo-1'));
    expect(texto).not.toMatch(/segredo|organizador|capacidade|_count/);
  });

  it('prova sem vaga tira so a distancia dela, com o motivo', async () => {
    compra.garantirVagas.mockImplementation((_db: any, [e]: any[]) => {
      if (e.modalidade.id === 'curta-oros') {
        throw new BadRequestException('Não há mais vagas em "oros"');
      }
    });
    const r = await service.detalhar('combo-1');
    expect(r.opcoes.map((o) => o.disponivel)).toEqual([false, true]);
    expect(r.opcoes[0].motivo).toContain('oros');
    const [aviso] = await service.listarDoEvento('oros');
    expect(aviso.valorApartirDe).toBe(280);
  });

  it('todas as categorias lotadas em uma prova param a distancia', async () => {
    prisma.categoria.findMany.mockResolvedValue([
      categoria('curta-oros'),
      categoria('curta-iguatu', { capacidade: 5 }),
    ]);
    const { opcoes } = await service.detalhar('combo-1');
    expect(opcoes[0].motivo).toBe('Não há mais vagas em "iguatu".');
  });

  it('combo impedido nao vende nem aparece na pagina da prova', async () => {
    combo.etapas[0].evento.status = 'RASCUNHO';
    expect((await service.detalhar('combo-1')).disponivel).toBe(false);
    expect(await service.listarDoEvento('oros')).toEqual([]);
  });

  it('desligado ou nao liberado: nao existe para o site', async () => {
    combo.organizador.combosLiberados = false;
    await expect(service.detalhar('combo-1')).rejects.toThrow(
      NotFoundException,
    );
  });

  it('falha do banco continua sendo erro, e nao "esgotado"', async () => {
    inscricao.resolverLoteDisponivel.mockRejectedValue(new Error('caiu'));
    await expect(service.detalhar('combo-1')).rejects.toThrow('caiu');
  });
});
