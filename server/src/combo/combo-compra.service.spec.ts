import { ComboCompraService } from './combo-compra.service';

const daqui = (dias: number) => new Date(Date.now() + dias * 86_400_000);

describe('ComboCompraService', () => {
  let prisma: any;
  let tx: any;
  let inscricaoService: any;
  let tentativa: any;
  let service: ComboCompraService;
  let combo: any;

  const evento = (id: string, dias: number) => ({
    id,
    nome: id,
    organizadorId: 'org-1',
    status: 'PUBLICADO',
    dataInicio: daqui(dias),
    capacidade: 100,
    eventoGratuito: false,
    comissaoPagaPeloAtleta: true,
    aceitaPix: true,
    aceitaCartao: true,
    possuiCamisa: true,
    camisaOpcional: false,
  });
  const modalidade = (id: string, eventoId: string) => ({
    id,
    eventoId,
    ativo: true,
    capacidade: null,
  });
  const dto = () => ({
    opcaoId: 'curta',
    etapas: [
      { eventoId: 'oros', categoriaId: 'cat-m1' },
      { eventoId: 'iguatu', categoriaId: 'cat-m2' },
    ],
  });

  beforeEach(() => {
    combo = {
      id: 'combo-1',
      nome: 'Garapa',
      ativo: true,
      updatedAt: new Date('2027-01-01'),
      organizadorId: 'org-1',
      organizador: { status: 'APROVADO', combosLiberados: true },
      aplicaDescontoIdoso: false,
      aplicaDescontoPcd: false,
      etapas: [
        { id: 'et-1', eventoId: 'oros', evento: evento('oros', 60) },
        { id: 'et-2', eventoId: 'iguatu', evento: evento('iguatu', 150) },
      ],
      opcoes: [
        {
          id: 'curta',
          nome: 'Curta',
          ativo: true,
          quantidade: null,
          etapas: [
            { etapaId: 'et-1', modalidade: modalidade('m1', 'oros') },
            { etapaId: 'et-2', modalidade: modalidade('m2', 'iguatu') },
          ],
        },
      ],
      lotes: [
        {
          id: 'cl-1',
          nome: '1o lote',
          quantidade: null,
          inicioVenda: daqui(-1),
          fimVenda: daqui(30),
          precos: [
            { opcaoId: 'curta', etapaId: 'et-1', valor: 100 },
            { opcaoId: 'curta', etapaId: 'et-2', valor: 120 },
          ],
        },
      ],
    };
    let n = 0;
    tx = {
      $queryRaw: jest.fn(),
      combo: {
        findUnique: jest.fn(() =>
          Promise.resolve({ updatedAt: combo.updatedAt }),
        ),
      },
      pedido: { create: jest.fn().mockResolvedValue({ id: 'ped-1' }) },
      inscricao: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn(({ data }: any) =>
          Promise.resolve({ id: `i${++n}`, ...data }),
        ),
      },
      comboCompra: {
        count: jest.fn().mockResolvedValue(0),
        create: jest.fn().mockResolvedValue({ id: 'compra-1' }),
      },
    };
    prisma = {
      combo: { findUnique: jest.fn(() => Promise.resolve(combo)) },
      categoria: {
        findUnique: jest.fn(({ where }: any) =>
          Promise.resolve({
            id: where.id,
            modalidadeId: where.id.replace('cat-', ''),
            capacidade: null,
          }),
        ),
      },
      inscricao: {
        findFirst: jest.fn().mockResolvedValue(null),
        count: jest.fn().mockResolvedValue(0),
      },
      comboCompra: { count: jest.fn().mockResolvedValue(0) },
      $transaction: jest.fn((fn: any) => fn(tx)),
    };
    inscricaoService = {
      getClienteComPfOuFalhar: jest.fn().mockResolvedValue({
        id: 'cli-1',
        pf: {
          nomeCompleto: 'Ana',
          cpf: '11122233344',
          dataNascimento: new Date('1990-01-01'),
          genero: 'FEMININO',
          pcd: false,
        },
      }),
      validarElegibilidadeCategoria: jest.fn(),
      resolverLoteDisponivel: jest.fn((eventoId: string) =>
        Promise.resolve({ id: `lote-${eventoId}`, quantidade: null }),
      ),
      resolverModeloCamisa: jest.fn().mockResolvedValue(null),
      resolverDocumentoDesconto: jest
        .fn()
        .mockResolvedValue({ url: null, pcd: false }),
    };
    tentativa = {
      avaliar: jest.fn().mockResolvedValue({ ids: [] }),
      cancelarPix: jest.fn(),
      substituir: jest.fn(),
    };
    service = new ComboCompraService(prisma, inscricaoService, tentativa);
  });

  it('cria uma inscricao por prova, no mesmo pedido e CPF, com o preco de cada prova', async () => {
    const r = await service.comprar('u1', 'combo-1', dto());

    expect(r).toMatchObject({
      pedidoId: 'ped-1',
      valorCombo: 220,
      valorTotal: 220,
    });
    const criadas = tx.inscricao.create.mock.calls.map((c: any) => c[0].data);
    expect(criadas).toHaveLength(2);
    expect(
      criadas.every(
        (d: any) => d.pedidoId === 'ped-1' && d.atletaCpf === '11122233344',
      ),
    ).toBe(true);
    expect(tx.comboCompra.create.mock.calls[0][0].data.itens.create).toEqual([
      { inscricaoId: 'i1', valor: 100 },
      { inscricaoId: 'i2', valor: 120 },
    ]);
  });

  it('camisa opcional entra cheia, fora do valor do combo', async () => {
    Object.assign(combo.etapas[0].evento, {
      camisaOpcional: true,
      valorCamisaOpcional: 40,
    });
    const pedido = dto();
    Object.assign(pedido.etapas[0], { incluiCamisa: true });
    const r = await service.comprar('u1', 'combo-1', pedido);
    expect(r).toMatchObject({ valorCombo: 220, valorTotal: 260 });
  });

  it('nao deixa misturar distancias', async () => {
    const pedido = dto();
    pedido.etapas[1].categoriaId = 'cat-media';
    await expect(service.comprar('u1', 'combo-1', pedido)).rejects.toThrow(
      'não é da distância Curta',
    );
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('a mesma prova duas vezes nao substitui a outra', async () => {
    const pedido = dto();
    pedido.etapas[1].eventoId = 'oros';
    await expect(service.comprar('u1', 'combo-1', pedido)).rejects.toThrow(
      'todas as provas',
    );
  });

  it('sem vaga em uma prova: nao vende e nao cancela o PIX anterior', async () => {
    prisma.inscricao.count.mockImplementation(({ where }: any) =>
      Promise.resolve(
        where.categoria?.modalidade?.eventoId === 'iguatu' ? 100 : 0,
      ),
    );
    await expect(service.comprar('u1', 'combo-1', dto())).rejects.toThrow(
      'Não há mais vagas em "iguatu"',
    );
    expect(tentativa.cancelarPix).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('vaga que acabou no meio da compra: nada e gravado', async () => {
    tx.inscricao.count.mockResolvedValue(100);
    await expect(service.comprar('u1', 'combo-1', dto())).rejects.toThrow(
      'Não há mais vagas',
    );
    expect(tx.pedido.create).not.toHaveBeenCalled();
  });

  it('organizador mudou o combo no meio da compra: nada e gravado', async () => {
    tx.combo.findUnique.mockResolvedValue({ updatedAt: new Date() });
    await expect(service.comprar('u1', 'combo-1', dto())).rejects.toThrow(
      'acabou de alterar',
    );
    expect(tx.pedido.create).not.toHaveBeenCalled();
  });

  it('combo desligado nao e encontrado', async () => {
    combo.ativo = false;
    await expect(service.comprar('u1', 'combo-1', dto())).rejects.toThrow(
      'Combo não encontrado',
    );
  });
});
