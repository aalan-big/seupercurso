interface VendasCombo {
  vendidos: number
  pendentes: number
  /** Já teve compra, mesmo cancelada: não dá mais para apagar. */
  temCompras: boolean
}

export interface OpcaoCombo extends VendasCombo {
  id: string
  nome: string
  ativo: boolean
  quantidade: number | null
  /** Uma por prova, na ordem de `eventos`; null se a distância foi apagada. */
  modalidades: ({ id: string; nome: string } | null)[]
}

export interface LoteCombo extends VendasCombo {
  id: string
  nome: string
  quantidade: number | null
  inicioVenda: string
  fimVenda: string
  /** Um por opção; `valores` tem o preço de cada prova. */
  precos: { valores: number[] | null }[]
}

export interface ComboOrganizador extends VendasCombo {
  id: string
  nome: string
  descricao: string | null
  ativo: boolean
  descontoIdoso: number | null
  descontoPcd: number | null
  /** O que impede a venda agora. */
  problemas: string[]
  eventos: { id: string; nome: string; dataInicio: string }[]
  opcoes: OpcaoCombo[]
  lotes: LoteCombo[]
}

export interface EventoParaCombo {
  id: string
  nome: string
  dataInicio: string
  status: string
  comissaoPagaPeloAtleta: boolean
  modalidades: { id: string; nome: string; precoAvulso: number | null }[]
}

export interface DadosCombo {
  nome: string
  descricao: string | null
  descontoIdoso: number | null
  descontoPcd: number | null
  eventoIds: string[]
  opcoes: { id?: string; nome: string; ativo: boolean; quantidade: number | null; modalidadeIds: string[] }[]
  lotes: {
    id?: string
    nome: string
    quantidade: number | null
    inicioVenda: string
    fimVenda: string
    precos: { valores: number[] }[]
  }[]
}

export type GrupoDeVenda = 'vendidos' | 'aguardando' | 'encerrados'

export interface CompraDeCombo {
  id: string
  data: string
  grupo: GrupoDeVenda
  atleta: string
  cpf: string
  opcaoId: string
  opcaoNome: string
  percentualDesconto: number
  pagamento: 'PAGO' | 'ESTORNADO' | 'AGUARDANDO' | 'SEM_PAGAMENTO' | 'NAO_PAGO'
  metodo: string | null
  dataPagamento: string | null
  valorPago: number
  /** Uma por prova, na ordem de `eventos`; null se a inscrição foi apagada. */
  etapas: ({ inscricaoId: string; status: string; numeroPeito: string | null; categoria: string } | null)[]
}

export interface PainelDeCombo {
  combo: { id: string; nome: string; ativo: boolean }
  eventos: { id: string; nome: string; dataInicio: string; confirmados: number }[]
  opcoes: { id: string; nome: string; quantidade: number | null; vendidos: number; aguardando: number }[]
  resumo: Record<GrupoDeVenda, number> & { recebido: number; recebidoLiquido: number }
  compras: CompraDeCombo[]
}

export function useCombosOrganizador() {
  const api = useApi()
  const base = '/organizadores/me/combos'

  function listar() {
    return api<{ liberado: boolean; combos: ComboOrganizador[] }>(base)
  }

  function listarEventos() {
    return api<EventoParaCombo[]>(`${base}/eventos`)
  }

  function salvar(id: string | null, dados: DadosCombo) {
    return id
      ? api<{ id: string }>(`${base}/${id}`, { method: 'PUT', body: dados })
      : api<{ id: string }>(base, { method: 'POST', body: dados })
  }

  function ativar(id: string, ativo: boolean) {
    return api(`${base}/${id}/ativo`, { method: 'PATCH', body: { ativo } })
  }

  function remover(id: string) {
    return api(`${base}/${id}`, { method: 'DELETE' })
  }

  function buscarVendas(id: string) {
    return api<PainelDeCombo>(`${base}/${id}/vendas`)
  }

  async function exportarVendas(id: string, grupo: GrupoDeVenda) {
    const arquivo = await api<Blob>(`${base}/${id}/vendas/exportar`, { query: { grupo }, responseType: 'blob' })
    const url = URL.createObjectURL(arquivo)
    const link = document.createElement('a')
    link.href = url
    link.download = `combos-${grupo}.xlsx`
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  return { listar, listarEventos, salvar, ativar, remover, buscarVendas, exportarVendas }
}
