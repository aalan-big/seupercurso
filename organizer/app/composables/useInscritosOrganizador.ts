export type FormatoExportacao = 'xlsx' | 'pdf' | 'cronometragem' | 'cronometragem-csv'

export interface InscritoOrganizador {
  id: string
  numeroPeito: string | null
  tamanhoCamisa: string | null
  equipe?: string | null
  incluiCamisa?: boolean
  valorCamisa?: number | string | null
  modeloCamisa?: { id: string; nome: string } | null
  dataInscricao: string
  status: 'PENDENTE_PAGAMENTO' | 'CONFIRMADA' | 'CANCELADA' | 'EXPIRADA'
  /** Documento com foto de quem levou o desconto do idoso; nulo quando nao levou. */
  documentoIdosoUrl?: string | null
  /** Conferencia do documento pelo organizador; nulo quando nao ha documento. */
  documentoIdosoStatus?: 'PENDENTE' | 'APROVADO' | 'REJEITADO' | null
  documentoIdosoMotivo?: string | null
  documentoIdosoRevisadoEm?: string | null
  /** O documento acima comprova PCD (desconto PCD), e nao a idade. */
  descontoPcd?: boolean
  /** Veio de uma planilha de outro site (nulo = vendida aqui). */
  importacao?: { siteOrigem: string } | null
  atletaEmail?: string | null
  /** Vendida em combo: as inscrições das outras provas estão em `itens`. */
  comboItem?: {
    compra: {
      comboNome: string
      opcaoNome: string
      itens: Array<{
        inscricao: {
          id: string
          status: string
          categoria: { modalidade: { evento: { nome: string } } }
        }
      }>
    }
  } | null
  cliente: {
    usuario: { email: string }
    pf: { nomeCompleto: string; cpf: string; celular: string } | null
    pj: { razaoSocial: string; cnpj: string; celularComercial: string } | null
  }
  categoria: {
    nome: string
    modalidade: {
      nome: string
      evento: { id: string; nome: string; camisaOpcional?: boolean }
    }
  }
}

export interface FiltrosInscritos {
  eventoId?: string
  status?: string
  busca?: string
  documentoIdoso?: string
}

function paraQueryString(filtros: FiltrosInscritos, extras: Record<string, string> = {}) {
  const params = new URLSearchParams()
  if (filtros.eventoId) params.set('eventoId', filtros.eventoId)
  if (filtros.status) params.set('status', filtros.status)
  if (filtros.busca) params.set('busca', filtros.busca)
  if (filtros.documentoIdoso) params.set('documentoIdoso', filtros.documentoIdoso)
  for (const [chave, valor] of Object.entries(extras)) {
    if (valor) params.set(chave, valor)
  }
  const query = params.toString()
  return query ? `?${query}` : ''
}

export function useInscritosOrganizador() {
  const inscritos = useState<InscritoOrganizador[]>('organizador_inscritos', () => [])
  const api = useApi()

  // Só consulta, sem trocar a lista que a página está mostrando.
  async function buscarInscritos(filtros: FiltrosInscritos = {}) {
    return api<InscritoOrganizador[]>(`/organizadores/me/inscritos${paraQueryString(filtros)}`)
  }

  async function fetchInscritos(filtros: FiltrosInscritos = {}) {
    const res = await buscarInscritos(filtros)
    inscritos.value = res
    return res
  }

  async function exportarCsv(filtros: FiltrosInscritos = {}, formato: FormatoExportacao = 'xlsx') {
    const query = paraQueryString(filtros, { formato })
    const blob = await api<Blob>(`/organizadores/me/inscritos/exportar${query}`, {
      responseType: 'blob'
    })
    const url = URL.createObjectURL(blob)
    const link = document.createElement('a')
    link.href = url
    link.download = {
      xlsx: 'inscritos.xlsx',
      pdf: 'lista-de-largada.pdf',
      cronometragem: 'inscritos-cronometragem.xlsx',
      'cronometragem-csv': 'inscritos-cronometragem.csv'
    }[formato]
    document.body.appendChild(link)
    link.click()
    link.remove()
    URL.revokeObjectURL(url)
  }

  async function atualizarInscricao(
    id: string,
    payload: { numeroPeito?: string; tamanhoCamisa?: string; modeloCamisaId?: string; categoriaId?: string; status?: string; todasDoCombo?: boolean }
  ) {
    const res = await api<InscritoOrganizador>(`/organizadores/me/inscritos/${id}`, {
      method: 'PATCH',
      body: payload
    })
    return res
  }

  // Organizador confere o documento do desconto do idoso. Recusar exige
  // motivo, que vai por e-mail ao comprador.
  async function conferirDocumentoIdoso(
    id: string,
    decisao: 'APROVADO' | 'REJEITADO',
    motivo?: string
  ) {
    return api<InscritoOrganizador>(`/organizadores/me/inscritos/${id}/documento-idoso`, {
      method: 'PATCH',
      body: { decisao, motivo }
    })
  }

  return { inscritos, buscarInscritos, fetchInscritos, exportarCsv, atualizarInscricao, conferirDocumentoIdoso }
}
