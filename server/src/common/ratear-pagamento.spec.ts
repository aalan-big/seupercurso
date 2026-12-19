import { pesoDoItemDeCombo, ratearValor } from './ratear-pagamento';

describe('ratearValor', () => {
  it.each([
    [244.43, [110, 110], [122.22, 122.21]],
    [100, [1, 1, 1], [33.34, 33.33, 33.33]],
    [90, [60, 0, 30], [60, 0, 30]],
    [10, [0, 0], [5, 5]],
    [0, [1, 1], [0, 0]],
    [220, [100.1, 119.9], [100.1, 119.9]],
  ])('%s em %j', (total, pesos, esperado) => {
    const partes = ratearValor(total, pesos);
    expect(partes).toEqual(esperado);
    expect(Math.round(partes.reduce((a, b) => a + b, 0) * 100)).toBe(
      Math.round(total * 100),
    );
  });

  it('a camisa opcional pesa so na etapa que tem camisa', () => {
    const item = (incluiCamisa: boolean) => ({
      valor: '110',
      inscricao: { incluiCamisa, valorCamisa: '40' },
    });
    expect([true, false].map((c) => pesoDoItemDeCombo(item(c)))).toEqual([150, 110]);
  });
});
