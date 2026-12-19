import { NotFoundException } from '@nestjs/common';
import { ComboVendasService } from './combo-vendas.service';

describe('ComboVendasService', () => {
  const inscricao = (eventoId: string, status: string) => ({
    inscricao: {
      id: `i-${eventoId}`,
      status,
      numeroPeito: eventoId === 'oros' ? '7' : null,
      atletaNome: 'Ana',
      atletaCpf: '52998224725',
      dependente: null,
      cliente: { pf: null, usuario: { email: 'a@t.com' } },
      categoria: { nome: 'Geral', modalidade: { nome: 'Curta', eventoId } },
    },
  });
  const compra = (id: string, status: string[], pagamentos: object[]) => ({
    id,
    opcaoId: 'curta',
    createdAt: new Date(),
    percentualDesconto: 0,
    pedido: { pagamentos },
    // Fora da ordem das provas de proposito.
    itens: [inscricao('iguatu', status[1]), inscricao('oros', status[0])],
  });
  const pagamento = (status: string) => ({
    status,
    metodo: 'PIX',
    gateway: 'mercadopago',
    valor: 222.2,
    valorLiquido: 198,
    taxaGateway: null,
    comissaoPlataforma: 22,
  });

  const painel = (compras: object[]) => {
    const prisma = {
      combo: {
        findFirst: jest.fn().mockResolvedValue({
          id: 'c1',
          nome: 'Garapa',
          ativo: true,
          organizador: { comissaoPercentual: 10 },
          etapas: ['oros', 'iguatu'].map((id) => ({
            evento: { id, nome: id, dataInicio: new Date() },
          })),
          opcoes: [{ id: 'curta', nome: 'Curta', quantidade: null }],
          compras,
        }),
      },
    };
    return new ComboVendasService(prisma as any).painel('u1', 'c1');
  };

  it('soma so o que foi pago e poe os peitos na ordem das provas', async () => {
    const p = await painel([
      compra('a', ['CONFIRMADA', 'CONFIRMADA'], [pagamento('APROVADO')]),
      compra(
        'b',
        ['PENDENTE_PAGAMENTO', 'PENDENTE_PAGAMENTO'],
        [pagamento('PENDENTE')],
      ),
      compra('c', ['EXPIRADA', 'EXPIRADA'], [pagamento('EXPIRADO')]),
    ]);
    expect(p.resumo).toEqual({
      vendidos: 1,
      aguardando: 1,
      encerrados: 1,
      recebido: 222.2,
      recebidoLiquido: 198,
    });
    expect(p.compras[0].etapas.map((e) => e?.numeroPeito)).toEqual(['7', null]);
    expect(p.compras.map((c) => c.pagamento)).toEqual([
      'PAGO',
      'AGUARDANDO',
      'NAO_PAGO',
    ]);
  });

  it('marca estorno, confirmacao sem pagamento e prova cancelada sozinha', async () => {
    const p = await painel([
      compra('a', ['CANCELADA', 'CONFIRMADA'], [pagamento('ESTORNADO')]),
      compra('b', ['CONFIRMADA', 'CONFIRMADA'], []),
    ]);
    expect(p.compras.map((c) => c.pagamento)).toEqual([
      'ESTORNADO',
      'SEM_PAGAMENTO',
    ]);
    expect(p.resumo.recebido).toBe(0);
    expect(p.eventos.map((e) => e.confirmados)).toEqual([1, 2]);
  });

  it('combo de outra conta nao aparece', async () => {
    const prisma = {
      combo: { findFirst: jest.fn().mockResolvedValue(null) },
    };
    await expect(
      new ComboVendasService(prisma as any).painel('u1', 'c1'),
    ).rejects.toThrow(NotFoundException);
  });
});
