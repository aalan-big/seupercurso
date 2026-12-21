import { percentualComissaoDoEvento } from './comissao-do-evento';

describe('percentualComissaoDoEvento', () => {
  it('sem comissao propria vale a do organizador', () => {
    expect(percentualComissaoDoEvento({ comissaoPercentual: null, organizador: { comissaoPercentual: '8' } })).toBe(8);
  });
  it('a comissao do evento vence a do organizador', () => {
    expect(percentualComissaoDoEvento({ comissaoPercentual: '5', organizador: { comissaoPercentual: '10' } })).toBe(5);
  });
  it('zero no evento e zero, nao "vazio"', () => {
    expect(percentualComissaoDoEvento({ comissaoPercentual: 0, organizador: { comissaoPercentual: '10' } })).toBe(0);
  });
  it('sem nada, os 10% de sempre', () => {
    expect(percentualComissaoDoEvento({})).toBe(10);
  });
});
