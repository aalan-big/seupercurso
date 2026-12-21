import { diaDaProvaAindaNaoPassou, provaJaPassou } from './dia-da-prova';

describe('dia da prova', () => {
  const dia = new Date('2027-03-14T00:00:00Z');

  it.each([
    ['vespera, 21h30 em Brasilia', '2027-03-14T00:30:00Z', false],
    ['dia da prova, 23h59 em Brasilia', '2027-03-15T02:59:59Z', false],
    ['dia seguinte, 00h em Brasilia', '2027-03-15T03:00:00Z', true],
  ])('%s', (_, agora, passou) => {
    expect(provaJaPassou(dia, new Date(agora))).toBe(passou);
    // O filtro do banco diz o mesmo que a funcao.
    expect(dia > diaDaProvaAindaNaoPassou(new Date(agora)).gt).toBe(!passou);
  });
});
