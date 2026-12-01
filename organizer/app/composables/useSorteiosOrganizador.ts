export interface GanhadorSorteio {
  id: string
  status: 'GANHADOR' | 'AUSENTE'
  sorteadoEm: string
  ausenteEm: string | null
  nome: string
  numeroPeito: string | null
  modalidade: string
  categoria: string
}

export interface Sorteio {
  id: string
  brinde: string
  quantidade: number
  modalidadeId: string | null
  modalidadeNome: string | null
  categoriaId: string | null
  categoriaNome: string | null
  excluirGanhadoresAnteriores: boolean
  createdAt: string
  /** Ganhadores validos (sem contar os ausentes). */
  sorteados: number
  ganhadores: GanhadorSorteio[]
  /** Quantos atletas ainda podem sair neste sorteio. */
  participantesDisponiveis: number
}

export interface ListaSorteios {
  evento: { id: string; nome: string }
  modalidades: { id: string; nome: string; categorias: { id: string; nome: string }[] }[]
  totalConfirmados: number
  sorteios: Sorteio[]
}

export interface NovoSorteio {
  brinde: string
  quantidade: number
  modalidadeId?: string
  categoriaId?: string
  excluirGanhadoresAnteriores: boolean
}

export interface ResultadoSorteio {
  ganhador: GanhadorSorteio
  /** Outros nomes do pool, para a animacao do telao. */
  nomesAnimacao: string[]
  sorteio: Sorteio
}

export function useSorteiosOrganizador() {
  const api = useApi()
  const base = (eventoId: string) => `/organizadores/me/eventos/${eventoId}/sorteios`

  function listar(eventoId: string) {
    return api<ListaSorteios>(base(eventoId))
  }

  function obter(eventoId: string, sorteioId: string) {
    return api<{ evento: { id: string; nome: string }; sorteio: Sorteio }>(`${base(eventoId)}/${sorteioId}`)
  }

  function criar(eventoId: string, dados: NovoSorteio) {
    return api<ListaSorteios>(base(eventoId), { method: 'POST', body: dados })
  }

  function remover(eventoId: string, sorteioId: string) {
    return api<ListaSorteios>(`${base(eventoId)}/${sorteioId}`, { method: 'DELETE' })
  }

  function sortear(eventoId: string, sorteioId: string) {
    return api<ResultadoSorteio>(`${base(eventoId)}/${sorteioId}/sortear`, { method: 'POST' })
  }

  function ressortear(eventoId: string, sorteioId: string, ganhadorId: string) {
    return api<ResultadoSorteio>(`${base(eventoId)}/${sorteioId}/ganhadores/${ganhadorId}/ressortear`, {
      method: 'POST'
    })
  }

  return { listar, obter, criar, remover, sortear, ressortear }
}
