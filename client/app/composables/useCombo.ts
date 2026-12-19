import type { CategoriaEvento, ModeloCamisaEvento } from './useEvento'
import type { InscricaoCriada } from './useInscricao'

export interface EventoDoCombo {
  id: string
  nome: string
  dataInicio: string
  local: string
  cidade: string
  estado: string
  bannerUrl: string | null
  regulamentoUrl: string | null
  possuiCamisa: boolean
  camisaOpcional: boolean
  valorCamisaOpcional: string | number | null
  modelosCamisa: ModeloCamisaEvento[]
}

export type CategoriaDoCombo = Omit<CategoriaEvento, 'capacidade' | 'vagasRestantes' | 'servidorPublico'> & {
  esgotada: boolean
}

export interface EtapaDoCombo {
  eventoId: string
  valor: number | null
  modalidade: { id: string; nome: string; distanciaKm: string | null; descricao: string | null }
  categorias: CategoriaDoCombo[]
}

export interface OpcaoDoCombo {
  id: string
  nome: string
  disponivel: boolean
  /** Por que não dá para comprar agora; nulo quando dá. */
  motivo: string | null
  loteNome: string | null
  total: number
  etapas: EtapaDoCombo[]
}

export interface ComboDetalhe {
  id: string
  nome: string
  descricao: string | null
  disponivel: boolean
  vendasAbremEm: string | null
  aceitaPix: boolean
  aceitaCartao: boolean
  comissaoPagaPeloAtleta: boolean
  aplicaDescontoIdoso: boolean
  percentualDescontoIdoso: string | number | null
  aplicaDescontoPcd: boolean
  percentualDescontoPcd: string | number | null
  dataReferenciaDesconto: string
  eventos: EventoDoCombo[]
  opcoes: OpcaoDoCombo[]
}

export interface ComboResumo {
  id: string
  nome: string
  valorApartirDe: number
  eventos: { id: string; nome: string; dataInicio: string }[]
}

/** Quem vai correr: uma pessoa só, a mesma em todas as provas. */
export interface AtletaDoCombo {
  tipo: 'EU' | 'DEPENDENTE' | 'MANUAL'
  dependenteId?: string
  nome: string
  cpf: string
  dataNascimento: string
  genero: 'MASCULINO' | 'FEMININO' | 'OUTRO'
  pcd: boolean
}

/** Categoria e camiseta escolhidas em cada prova. */
export interface EscolhaDaEtapa {
  eventoId: string
  categoriaId: string | null
  incluiCamisa: boolean
  tamanhoCamisa: string
  modeloCamisaId: string | null
}

export interface CompraDeCombo {
  opcaoId: string
  dependenteId?: string
  atleta?: {
    nomeCompleto: string
    cpf: string
    dataNascimento: string
    genero: AtletaDoCombo['genero']
    pcd: boolean
  }
  documentoIdosoUrl?: string
  equipe?: string
  etapas: {
    eventoId: string
    categoriaId: string
    incluiCamisa?: boolean
    tamanhoCamisa?: string
    modeloCamisaId?: string
  }[]
}

export function useCombo() {
  const api = useApi()

  const listarDoEvento = (eventoId: string) => api<ComboResumo[]>('/combos', { query: { eventoId } })

  const buscar = (id: string) => api<ComboDetalhe>(`/combos/${id}`)

  const comprar = (id: string, compra: CompraDeCombo) =>
    api<{ pedidoId: string; valorTotal: number; inscricoes: InscricaoCriada[] }>(`/combos/${id}/comprar`, {
      method: 'POST',
      body: compra
    })

  return { listarDoEvento, buscar, comprar }
}

/** Nulo quando o atleta pode entrar na categoria; senão, o motivo. */
export function impedimentoNaCategoria(
  categoria: CategoriaDoCombo,
  atleta: Pick<AtletaDoCombo, 'dataNascimento' | 'genero' | 'pcd'>,
  dataProva: string
): string | null {
  if (categoria.esgotada) return 'Vagas esgotadas'
  const idade = calcularIdade(atleta.dataNascimento, dataProva)
  if (categoria.idadeMinima !== null && idade < categoria.idadeMinima) {
    return `A partir de ${categoria.idadeMinima} anos (atleta terá ${idade})`
  }
  if (categoria.idadeMaxima !== null && idade > categoria.idadeMaxima) {
    return `Até ${categoria.idadeMaxima} anos (atleta terá ${idade})`
  }
  if (categoria.genero !== 'LIVRE' && categoria.genero !== atleta.genero) {
    return categoria.genero === 'FEMININO' ? 'Só para mulheres' : 'Só para homens'
  }
  if (categoria.pcd && !atleta.pcd) return 'Categoria exclusiva PCD'
  return null
}

export const formatarReais = (valor: number) =>
  valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })

/** Data da prova é gravada em UTC, sem hora. */
export const formatarDataProva = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' })
