export interface EventoAdmin {
  id: string
  nome: string
  descricao: string | null
  regulamentoUrl: string | null
  bannerUrl: string | null
  termoResponsabilidade: string | null
  dataInicio: string
  dataFim: string
  local: string
  cidade: string
  estado: string
  capacidade: number | null
  status: 'RASCUNHO' | 'AGUARDANDO_APROVACAO' | 'PUBLICADO' | 'INSCRICOES_ENCERRADAS' | 'CANCELADO' | 'FINALIZADO' | 'SUSPENSO'
  motivoRejeicao: string | null
  permiteServidorPublico?: boolean
  vagasServidorPublico?: number | null
  eventoGratuito?: boolean
  vagasEventoGratuito?: number | null
  vagasGratuitasUsadas?: number
  permiteFuncionarios?: boolean
  percentualFuncionarios?: string | null
  vagasFuncionarios?: number | null
  nomeEmpresaFuncionarios?: string | null
  // So vem no detalhe do evento e na resposta do card de funcionarios
  resumoFuncionarios?: { naLista: number; inscritos: number; percentualTravado: boolean }
  // Importar atletas vendidos em outro site: o admin libera evento a evento
  importacaoLiberada?: boolean
  // Comissao so deste evento; null = a do organizador
  comissaoPercentual?: string | null
  // So vem no detalhe do evento e na resposta do card de importacao
  atletasImportados?: number
  _count?: { cupons: number }
  cupons?: {
    id: string
    codigo: string
    percentualDesconto: string
    quantidadeMaxima: number | null
    ativo: boolean
    // Inscricoes pagas com o cupom
    _count: { inscricoes: number }
  }[]
  createdAt: string
  organizador: {
    id: string
    comissaoPercentual?: string
    cliente: {
      usuario: { email: string }
      pf: { nomeCompleto: string } | null
      pj: { razaoSocial: string } | null
    }
  }
  modalidades: { id: string; nome: string; distanciaKm: string | null }[]
}

export function useAdminEventos() {
  const eventos = useState<EventoAdmin[]>('admin_eventos', () => [])
  const api = useApi()

  async function fetchLista(status?: string) {
    const res = await api<EventoAdmin[]>('/admin/eventos', {
      query: status ? { status } : undefined
    })
    eventos.value = res
    return res
  }

  async function buscar(id: string) {
    return api<EventoAdmin>(`/admin/eventos/${id}`)
  }

  async function aprovar(id: string) {
    return api<EventoAdmin>(`/admin/eventos/${id}/aprovar`, { method: 'POST' })
  }

  async function rejeitar(id: string, motivo?: string) {
    return api<EventoAdmin>(`/admin/eventos/${id}/rejeitar`, {
      method: 'POST',
      body: { motivo }
    })
  }

  async function suspender(id: string, motivo?: string) {
    return api<EventoAdmin>(`/admin/eventos/${id}/suspender`, {
      method: 'POST',
      body: { motivo }
    })
  }

  async function configurarServidorPublico(id: string, liberado: boolean, vagas?: number | null, gratuito = false) {
    return api<EventoAdmin>(`/admin/eventos/${id}/servidor-publico`, {
      method: 'POST',
      body: { liberado, vagas, gratuito }
    })
  }

  async function bloquearCupom(id: string, cupomId: string, bloqueado: boolean) {
    return api<EventoAdmin>(`/admin/eventos/${id}/cupons/${cupomId}/bloqueio`, {
      method: 'POST',
      body: { bloqueado }
    })
  }

  async function configurarFuncionarios(
    id: string,
    config: { liberado: boolean; percentual?: number; vagas: number | null; nomeEmpresa: string | null }
  ) {
    return api<EventoAdmin>(`/admin/eventos/${id}/funcionarios`, {
      method: 'POST',
      body: config
    })
  }

  async function configurarImportacaoAtletas(id: string, liberada: boolean) {
    return api<EventoAdmin>(`/admin/eventos/${id}/importacao-atletas`, {
      method: 'POST',
      body: { liberada }
    })
  }

  /** Null volta a usar a comissao do organizador. */
  async function atualizarComissaoEvento(id: string, comissaoPercentual: number | null, aplicarNoCombo = false) {
    return api<EventoAdmin>(`/admin/eventos/${id}/comissao`, {
      method: 'POST',
      body: { comissaoPercentual, aplicarNoCombo }
    })
  }

  return { eventos, fetchLista, buscar, aprovar, rejeitar, suspender, configurarServidorPublico, bloquearCupom, configurarFuncionarios, configurarImportacaoAtletas, atualizarComissaoEvento }
}
