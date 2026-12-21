import {
  calcularValorCombo,
  loteVigente,
  modalidadesDaOpcao,
  problemasDoCombo,
  problemasParaAtivar,
  type ComboCompleto,
} from './combo-regras';

const AGORA = new Date('2027-01-10T12:00:00Z');

function evento(id: string, dataInicio: string, extra = {}) {
  return {
    id,
    nome: id,
    organizadorId: 'org-1',
    status: 'PUBLICADO',
    dataInicio: new Date(dataInicio),
    eventoGratuito: false,
    comissaoPagaPeloAtleta: true,
    aceitaPix: true,
    aceitaCartao: true,
    ...extra,
  };
}

function combo(extra: object = {}): ComboCompleto {
  return {
    id: 'combo-1',
    organizadorId: 'org-1',
    organizador: { id: 'org-1', status: 'APROVADO', combosLiberados: true },
    aplicaDescontoIdoso: true,
    percentualDescontoIdoso: 50,
    aplicaDescontoPcd: true,
    percentualDescontoPcd: 50,
    etapas: [
      {
        id: 'et-1',
        eventoId: 'oros',
        evento: evento('oros', '2027-03-14T12:00:00Z'),
      },
      {
        id: 'et-2',
        eventoId: 'iguatu',
        evento: evento('iguatu', '2027-06-06T12:00:00Z'),
      },
    ],
    opcoes: [
      {
        id: 'curta',
        nome: 'Curta',
        ativo: true,
        quantidade: null,
        etapas: [
          {
            etapaId: 'et-1',
            modalidade: { id: 'm1', eventoId: 'oros', ativo: true },
          },
          {
            etapaId: 'et-2',
            modalidade: { id: 'm2', eventoId: 'iguatu', ativo: true },
          },
        ],
      },
    ],
    lotes: [],
    ...extra,
  } as unknown as ComboCompleto;
}

const comEventos = (...eventos: ReturnType<typeof evento>[]) =>
  combo({
    etapas: eventos.map((e, i) => ({
      id: `et-${i + 1}`,
      eventoId: e.id,
      evento: e,
    })),
  });
const oros = (extra = {}) => evento('oros', '2027-03-14T12:00:00Z', extra);
const iguatu = (extra = {}) => evento('iguatu', '2027-06-06T12:00:00Z', extra);

describe('problemasDoCombo', () => {
  it('combo certo nao tem problema', () => {
    expect(problemasDoCombo(combo(), AGORA)).toEqual([]);
  });

  it('a mesma comissao nas provas, propria ou do organizador, nao e problema', () => {
    const c = comEventos(oros({ comissaoPercentual: '10' }), iguatu());
    expect(problemasDoCombo(c, AGORA).join(' ')).not.toContain('comissão');
  });

  it('a prova so passa quando o dia dela termina em Brasilia', () => {
    // Gravada como so a data: meia-noite UTC = 21h da vespera em Brasilia.
    const c = comEventos(oros({ dataInicio: new Date('2027-03-14T00:00:00Z') }), iguatu());
    const problemas = (iso: string) => problemasDoCombo(c, new Date(iso)).join(' ');
    // Vespera, 21h30 em Brasilia: ainda vende.
    expect(problemas('2027-03-14T00:30:00Z')).not.toContain('já aconteceu');
    // Dia da prova, 23h59 em Brasilia: ainda vende.
    expect(problemas('2027-03-15T02:59:00Z')).not.toContain('já aconteceu');
    // Dia seguinte, 00h em Brasilia: passou.
    expect(problemas('2027-03-15T03:00:00Z')).toContain('já aconteceu');
  });

  it.each([
    ['uma prova so', comEventos(oros()), 'pelo menos duas'],
    [
      'outro organizador',
      comEventos(oros(), iguatu({ organizadorId: 'org-2' })),
      'outro organizador',
    ],
    [
      'prova que ja passou',
      comEventos(oros({ dataInicio: new Date('2027-01-01') }), iguatu()),
      'já aconteceu',
    ],
    [
      'prova com inscricoes encerradas',
      comEventos(oros({ status: 'INSCRICOES_ENCERRADAS' }), iguatu()),
      'inscrições abertas',
    ],
    [
      'prova gratuita',
      comEventos(oros({ eventoGratuito: true }), iguatu()),
      'gratuito',
    ],
    [
      'taxa diferente',
      comEventos(oros({ comissaoPagaPeloAtleta: false }), iguatu()),
      'taxa do site',
    ],
    [
      'comissao do site diferente numa prova',
      comEventos(oros({ comissaoPercentual: '5' }), iguatu()),
      'mesma comissão',
    ],
    [
      'sem pagamento em comum',
      comEventos(oros({ aceitaPix: false }), iguatu({ aceitaCartao: false })),
      'forma de pagamento',
    ],
    [
      'nao liberado',
      combo({ organizador: { status: 'APROVADO', combosLiberados: false } }),
      'não estão liberados',
    ],
    [
      'desconto sem percentual',
      combo({ percentualDescontoIdoso: null }),
      'desconto do idoso',
    ],
  ])('%s: nao vende', (_nome, c, trecho) => {
    expect(problemasDoCombo(c, AGORA).join(' ')).toContain(trecho);
  });
});

describe('modalidadesDaOpcao', () => {
  it('devolve a distancia de cada prova', () => {
    const r = modalidadesDaOpcao(combo(), 'curta');
    expect(r?.etapas.map((e) => e.modalidade.id)).toEqual(['m1', 'm2']);
  });

  it('distancia removida de uma prova tira a opcao de venda', () => {
    const c = combo();
    c.opcoes[0].etapas.pop();
    expect(modalidadesDaOpcao(c, 'curta')).toBeNull();
  });

  it('distancia de outro evento nao vale', () => {
    const c = combo();
    c.opcoes[0].etapas[1].modalidade.eventoId = 'oros';
    expect(modalidadesDaOpcao(c, 'curta')).toBeNull();
  });
});

describe('loteVigente', () => {
  const lote = (
    id: string,
    inicio: string,
    fim: string,
    quantidade: number | null,
    valor: number,
  ) => ({
    id,
    inicioVenda: new Date(inicio),
    fimVenda: new Date(fim),
    quantidade,
    precos: [
      { opcaoId: 'curta', etapaId: 'et-1', valor },
      { opcaoId: 'curta', etapaId: 'et-2', valor: 20 },
    ],
  });
  const c = combo({
    lotes: [
      lote('l1', '2027-01-01', '2027-02-01', 10, 220),
      lote('l2', '2027-01-05', '2027-03-01', null, 240),
    ],
  });

  it('usa o mais antigo com saldo e vira quando esgota', () => {
    expect(
      loteVigente(c, 'curta', new Map([['l1', 9]]), AGORA)?.precos,
    ).toEqual([220, 20]);
    expect(
      loteVigente(c, 'curta', new Map([['l1', 10]]), AGORA)?.precos,
    ).toEqual([240, 20]);
  });

  it('fora do periodo ou sem preco para a opcao: nada a venda', () => {
    expect(
      loteVigente(c, 'curta', new Map(), new Date('2027-04-01')),
    ).toBeNull();
    expect(loteVigente(c, 'media', new Map(), AGORA)).toBeNull();
  });
});

describe('calcularValorCombo', () => {
  const jovem = { dataNascimento: new Date('1990-05-01'), pcd: false };

  it('sem desconto: cada prova fica com o preco dela', () => {
    expect(calcularValorCombo(combo(), [100.1, 119.9], jovem)).toMatchObject({
      percentual: 0,
      valorTabela: 220,
      valor: 220,
      partes: [100.1, 119.9],
      cobravel: true,
    });
  });

  it('PCD e idoso: metade do combo inteiro, sem acumular', () => {
    const r = calcularValorCombo(combo(), [100, 120], {
      dataNascimento: new Date('1950-01-01'),
      pcd: true,
    });
    expect(r).toMatchObject({ percentual: 50, valor: 110, partes: [50, 60] });
  });

  it('60 anos entre uma prova e outra ja vale para o combo inteiro', () => {
    const r = calcularValorCombo(combo(), [100, 120], {
      dataNascimento: new Date('1967-04-20T12:00:00Z'),
      pcd: false,
    });
    expect(r.valor).toBe(110);
  });

  it('valor abaixo do minimo do pagamento nao e cobravel', () => {
    expect(calcularValorCombo(combo(), [4, 0], jovem).cobravel).toBe(false);
    expect(calcularValorCombo(combo(), [0, 0], jovem).cobravel).toBe(false);
  });
});

describe('problemasParaAtivar', () => {
  const preco = (etapaId: string, valor: number) => ({
    opcaoId: 'curta',
    etapaId,
    valor,
  });
  const comPrecos = (precos: object[], extra = {}) =>
    combo({
      lotes: [
        {
          id: 'l1',
          nome: 'Lote 1',
          inicioVenda: new Date('2027-01-01'),
          fimVenda: new Date('2027-03-01'),
          quantidade: null,
          precos,
        },
      ],
      ...extra,
    });
  const completo = [preco('et-1', 100), preco('et-2', 120)];

  it('combo completo pode ir a venda', () => {
    expect(problemasParaAtivar(comPrecos(completo), AGORA)).toEqual([]);
  });

  it('uma prova pode sair de graca, desde que o total seja cobravel', () => {
    expect(
      problemasParaAtivar(
        comPrecos([preco('et-1', 150), preco('et-2', 0)]),
        AGORA,
      ),
    ).toEqual([]);
  });

  it.each([
    ['falta preco de uma prova', comPrecos([completo[0]]), 'Falta preço'],
    [
      'desconto derruba abaixo do minimo',
      comPrecos([preco('et-1', 4), preco('et-2', 4)]),
      'com o desconto',
    ],
    ['sem lote', combo(), 'lotes'],
    ['sem distancia ligada', comPrecos(completo, { opcoes: [] }), 'ligada'],
  ])('%s: nao ativa', (_nome, c, trecho) => {
    expect(problemasParaAtivar(c, AGORA).join(' ')).toContain(trecho);
  });
});
