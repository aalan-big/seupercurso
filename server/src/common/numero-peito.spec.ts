import { proximosNumerosPeito } from './numero-peito';

const ativa = (n: number | string) => ({ numeroPeito: String(n), ativa: true });
const cancelada = (n: number | string) => ({
  numeroPeito: String(n),
  ativa: false,
});
const faixa = (de: number, ate: number) =>
  Array.from({ length: ate - de + 1 }, (_, i) => de + i);

describe('proximosNumerosPeito', () => {
  it('evento sem numero comeca do 1', () => {
    expect(proximosNumerosPeito([], 3)).toEqual([1, 2, 3]);
  });

  it('sem buraco, continua depois do maior', () => {
    expect(proximosNumerosPeito(faixa(1, 5).map(ativa), 2)).toEqual([6, 7]);
  });

  it('250 inscritos, 10 desistem e 10 entram: ninguem passa do 250', () => {
    const desistentes = [3, 20, 45, 77, 100, 150, 199, 200, 230, 250];
    const existentes = faixa(1, 250).map((n) =>
      desistentes.includes(n) ? cancelada(n) : ativa(n),
    );
    expect(proximosNumerosPeito(existentes, 10)).toEqual(desistentes);
  });

  it('respeita onde o organizador comecou (101) e nao desce para numeros nunca usados', () => {
    expect(
      proximosNumerosPeito(
        [ativa(101), ativa(102), cancelada(103), ativa(104)],
        2,
      ),
    ).toEqual([103, 105]);
  });

  it('o primeiro da sequencia cancelado tambem volta', () => {
    expect(
      proximosNumerosPeito([cancelada(101), ativa(102), ativa(103)], 2),
    ).toEqual([101, 104]);
  });

  it('todos cancelados: usa os deles e segue depois do maior', () => {
    expect(proximosNumerosPeito([cancelada(101), cancelada(102)], 3)).toEqual([
      101, 102, 103,
    ]);
  });

  it('buraco que ninguem usou nao e preenchido (faixa reservada, elite)', () => {
    // Organizador deu o 1 para a elite e numerou o resto de 101 a 103.
    expect(
      proximosNumerosPeito([ativa(1), ativa(101), ativa(102), ativa(103)], 2),
    ).toEqual([104, 105]);
  });

  it('numero liberado acima do maior ativo vem primeiro, sem repetir depois', () => {
    expect(proximosNumerosPeito([ativa(1), ativa(2), cancelada(3)], 2)).toEqual(
      [3, 4],
    );
  });

  it('numero que alguem ativo ainda usa nunca se repete, mesmo se um cancelado tinha o mesmo', () => {
    expect(proximosNumerosPeito([ativa(1), cancelada(1), ativa(2)], 1)).toEqual(
      [3],
    );
  });

  it('le os numeros como sempre: "007" e "A12" valem 7 e 12; vazio ou zero nao conta', () => {
    expect(
      proximosNumerosPeito(
        [
          ativa('005'),
          ativa('006'),
          ativa('007'),
          ativa('A12'),
          { numeroPeito: '0', ativa: true },
        ],
        3,
      ),
      // Sem cancelados: segue do maior (12), como sempre.
    ).toEqual([13, 14, 15]);
  });
});
