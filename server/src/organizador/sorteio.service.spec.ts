import { BadRequestException, NotFoundException } from '@nestjs/common';
import { SorteioService } from './sorteio.service';

const EVENTO = 'evento-1';
const SORTEIO = 'sorteio-1';

function inscricao(id: string, nome: string, email = `${id}@ex.com`) {
  return {
    id,
    numeroPeito: '101',
    atletaNome: nome,
    atletaEmail: null,
    dependente: null,
    cliente: { pf: { nomeCompleto: nome }, usuario: { email } },
    categoria: { nome: 'Geral', modalidade: { nome: '5 km' } },
  };
}

function sorteio(extra: object = {}) {
  return {
    id: SORTEIO,
    eventoId: EVENTO,
    brinde: 'Camiseta',
    quantidade: 1,
    modalidadeId: null,
    modalidadeNome: null,
    categoriaId: null,
    categoriaNome: null,
    excluirGanhadoresAnteriores: true,
    createdAt: new Date(),
    ganhadores: [] as any[],
    ...extra,
  };
}

describe('SorteioService', () => {
  let prisma: any;
  let email: any;
  let service: SorteioService;

  beforeEach(() => {
    prisma = {
      cliente: { findUnique: jest.fn().mockResolvedValue({ organizador: { id: 'org-1' } }) },
      evento: {
        findUnique: jest.fn().mockResolvedValue({ id: EVENTO, nome: 'Corrida X', organizadorId: 'org-1' }),
      },
      sorteio: {
        findUnique: jest.fn().mockResolvedValue(sorteio()),
        findMany: jest.fn().mockResolvedValue([]),
        create: jest.fn(),
        delete: jest.fn(),
      },
      sorteioGanhador: {
        create: jest.fn().mockResolvedValue({ id: 'g-novo' }),
        update: jest.fn(),
      },
      inscricao: {
        findMany: jest.fn().mockResolvedValue([inscricao('i1', 'Ana Maria Souza'), inscricao('i2', 'Bruno Lima')]),
        count: jest.fn().mockResolvedValue(2),
      },
      modalidade: { findMany: jest.fn().mockResolvedValue([]), findUnique: jest.fn() },
      categoria: { findUnique: jest.fn() },
      $queryRaw: jest.fn(),
      $transaction: jest.fn((fn: any) => fn(prisma)),
    };
    email = {
      enviarGanhadorSorteio: jest.fn().mockResolvedValue({}),
      enviarSorteioRefeitoAusente: jest.fn().mockResolvedValue({}),
    };
    service = new SorteioService(prisma, email);
  });

  it('nao deixa outro organizador mexer no sorteio', async () => {
    prisma.evento.findUnique.mockResolvedValue({ id: EVENTO, organizadorId: 'outro' });
    await expect(service.sortear('u1', EVENTO, SORTEIO)).rejects.toThrow(NotFoundException);
    expect(prisma.sorteioGanhador.create).not.toHaveBeenCalled();
  });

  it('sorteia um atleta do pool, trava o sorteio e avisa por e-mail', async () => {
    await service.sortear('u1', EVENTO, SORTEIO);

    expect(prisma.$queryRaw).toHaveBeenCalled();
    const criado = prisma.sorteioGanhador.create.mock.calls[0][0].data;
    expect(['i1', 'i2']).toContain(criado.inscricaoId);
    expect(criado.sorteioId).toBe(SORTEIO);
    await new Promise((r) => setImmediate(r));
    expect(email.enviarGanhadorSorteio).toHaveBeenCalledWith(
      expect.objectContaining({ brinde: 'Camiseta', nomeEvento: 'Corrida X' }),
    );
  });

  it('so concorre confirmado do evento, fora quem ja saiu neste sorteio e quem ganhou outro brinde', async () => {
    await service.sortear('u1', EVENTO, SORTEIO);

    const where = prisma.inscricao.findMany.mock.calls[0][0].where;
    expect(where.status).toBe('CONFIRMADA');
    expect(where.categoria.modalidade).toEqual({ eventoId: EVENTO });
    expect(where.sorteiosGanhos.none.OR).toEqual([
      { sorteioId: SORTEIO },
      { status: 'GANHADOR', sorteio: { eventoId: EVENTO } },
    ]);
  });

  it('com a opcao desligada, quem ganhou outro brinde concorre de novo', async () => {
    prisma.sorteio.findUnique.mockResolvedValue(sorteio({ excluirGanhadoresAnteriores: false }));
    await service.sortear('u1', EVENTO, SORTEIO);

    const where = prisma.inscricao.findMany.mock.calls[0][0].where;
    expect(where.sorteiosGanhos.none.OR).toEqual([{ sorteioId: SORTEIO }]);
  });

  it('filtra por categoria e modalidade quando o sorteio tem filtro', async () => {
    prisma.sorteio.findUnique.mockResolvedValue(sorteio({ modalidadeId: 'mod-1', categoriaId: 'cat-1' }));
    await service.sortear('u1', EVENTO, SORTEIO);

    const where = prisma.inscricao.findMany.mock.calls[0][0].where;
    expect(where.categoriaId).toBe('cat-1');
    expect(where.categoria.modalidadeId).toBe('mod-1');
  });

  it('recusa quando todos os brindes ja sairam', async () => {
    prisma.sorteio.findUnique.mockResolvedValue(
      sorteio({ ganhadores: [{ id: 'g1', status: 'GANHADOR', inscricao: inscricao('i1', 'Ana') }] }),
    );
    await expect(service.sortear('u1', EVENTO, SORTEIO)).rejects.toThrow('Este brinde já foi sorteado.');
    expect(prisma.sorteioGanhador.create).not.toHaveBeenCalled();
  });

  it('recusa quando nao sobra ninguem para sortear', async () => {
    prisma.inscricao.findMany.mockResolvedValue([]);
    await expect(service.sortear('u1', EVENTO, SORTEIO)).rejects.toThrow(BadRequestException);
    expect(prisma.sorteioGanhador.create).not.toHaveBeenCalled();
  });

  it('ganhador ausente: marca ausente, sorteia outro e avisa os dois', async () => {
    const anterior = { id: 'g1', status: 'GANHADOR', inscricao: inscricao('i1', 'Ana Souza', 'ana@ex.com') };
    prisma.sorteio.findUnique.mockResolvedValue(sorteio({ ganhadores: [anterior] }));
    prisma.inscricao.findMany.mockResolvedValue([inscricao('i2', 'Bruno Lima', 'bruno@ex.com')]);

    await service.ressortear('u1', EVENTO, SORTEIO, 'g1');

    expect(prisma.sorteioGanhador.update).toHaveBeenCalledWith({
      where: { id: 'g1' },
      data: expect.objectContaining({ status: 'AUSENTE' }),
    });
    expect(prisma.sorteioGanhador.create.mock.calls[0][0].data.inscricaoId).toBe('i2');
    await new Promise((r) => setImmediate(r));
    expect(email.enviarGanhadorSorteio).toHaveBeenCalledWith(expect.objectContaining({ email: 'bruno@ex.com' }));
    expect(email.enviarSorteioRefeitoAusente).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'ana@ex.com', brinde: 'Camiseta' }),
    );
  });

  it('nao ressorteia quem ja esta marcado como ausente', async () => {
    prisma.sorteio.findUnique.mockResolvedValue(
      sorteio({ ganhadores: [{ id: 'g1', status: 'AUSENTE', inscricao: inscricao('i1', 'Ana') }] }),
    );
    await expect(service.ressortear('u1', EVENTO, SORTEIO, 'g1')).rejects.toThrow(BadRequestException);
    expect(prisma.sorteioGanhador.update).not.toHaveBeenCalled();
  });

  it('falha no e-mail nao desfaz o sorteio', async () => {
    email.enviarGanhadorSorteio.mockRejectedValue(new Error('smtp fora'));
    await expect(service.sortear('u1', EVENTO, SORTEIO)).resolves.toBeDefined();
    expect(prisma.sorteioGanhador.create).toHaveBeenCalled();
  });

  it('nao remove sorteio que ja tem ganhador', async () => {
    prisma.sorteio.findUnique.mockResolvedValue(
      sorteio({ ganhadores: [{ id: 'g1', status: 'GANHADOR', inscricao: inscricao('i1', 'Ana') }] }),
    );
    await expect(service.remover('u1', EVENTO, SORTEIO)).rejects.toThrow(BadRequestException);
    expect(prisma.sorteio.delete).not.toHaveBeenCalled();
  });

  it('nao aceita categoria de outro evento', async () => {
    prisma.categoria.findUnique.mockResolvedValue({
      id: 'cat-x',
      nome: 'X',
      modalidade: { id: 'mod-x', nome: 'X', eventoId: 'outro-evento' },
    });
    await expect(
      service.criar('u1', EVENTO, { brinde: 'Boné', categoriaId: 'cat-x' }),
    ).rejects.toThrow(BadRequestException);
    expect(prisma.sorteio.create).not.toHaveBeenCalled();
  });
});
