export interface InscricaoCriada {
  id: string
  clienteId: string
  categoriaId: string
  loteId: string
  numeroPeito: string | null
  tamanhoCamisa: string | null
  dataInscricao: string
  status: string
  valor: string
}

export interface PagamentoDaInscricao {
  id: string
  inscricaoId: string
  valor: string
  metodo: string
  status: string
  codigoTransacao: string | null
  gatewayPaymentId?: string | null
  gateway?: string | null
  pixCopiaECola?: string | null
  pixQrCodeUrl?: string | null
  dataPagamento: string | null
  createdAt: string
}

export interface CategoriaInfo {
  id: string
  nome: string
  idadeMinima?: number | null
  idadeMaxima?: number | null
  genero: string
  pcd: boolean
  servidorPublico?: boolean
}

export interface ModalidadeInfo {
  id: string
  nome: string
  distanciaKm?: number | string | null
  descricao?: string | null
  mapaPercursoUrl?: string | null
  mapaEmbedUrl?: string | null
  gpxUrl?: string | null
  rotaGeoJson?: string | null
  categorias?: CategoriaInfo[]
}

export interface EventoInfo {
  id: string
  nome: string
  descricao?: string | null
  bannerUrl?: string | null
  molduraEuVouUrl?: string | null
  regulamentoUrl?: string | null
  retiradaKitLocal?: string | null
  retiradaKitInicio?: string | null
  retiradaKitFim?: string | null
  possuiCamisa?: boolean
  limiteTrocaCamisaAté?: string | null
  camisasBloqueadas?: boolean
  permiteTransferencia?: boolean
  aceitaPix?: boolean
  aceitaCartao?: boolean
  permiteServidorPublico?: boolean
  vagasServidorPublico?: number | null
  dataInicio: string
  dataFim: string
  local: string
  cidade: string
  estado: string
  status: string
  modalidades?: ModalidadeInfo[]
}

export interface ResultadoInfo {
  id: string
  tempoBrutoSegundos?: number | null
  tempoLiquidoSegundos?: number | null
  colocacaoGeral?: number | null
  colocacaoCategoria?: number | null
  colocacaoGenero?: number | null
  status: string
}

export interface CertificadoInfo {
  id: string
  urlPdf: string
  dataEmissao: string
}

export interface InscricaoComEvento {
  id: string
  numeroPeito: string | null
  tamanhoCamisa: string | null
  incluiCamisa?: boolean
  valorCamisa?: number | string | null
  modeloCamisa?: {
    id: string
    nome: string
    descricao?: string | null
    fotoFrenteUrl?: string | null
    fotoVersoUrl?: string | null
  } | null
  atletaNome?: string | null
  atletaCpf?: string | null
  dependente?: {
    id: string
    nomeCompleto: string
    cpf: string
  } | null
  kitEntregueEm: string | null
  dataInscricao: string
  status: string
  categoria: {
    id: string
    nome: string
    genero: string
    modalidade: {
      id: string
      nome: string
      distanciaKm?: number | string | null
      mapaPercursoUrl?: string | null
      mapaEmbedUrl?: string | null
      gpxUrl?: string | null
      rotaGeoJson?: string | null
      evento: EventoInfo
    }
  }
  lote: { id: string; nome: string }
  /** Comprada em combo: o pagamento, o cancelamento e a transferência valem para todas as provas. */
  comboItem?: {
    compra: { id: string; comboNome: string; opcaoNome: string; _count: { itens: number } }
  } | null
  pagamentos: PagamentoDaInscricao[]
  resultado?: ResultadoInfo | null
  certificado?: CertificadoInfo | null
}

export interface CreateInscricaoInput {
  categoriaId: string
  loteId: string
  tamanhoCamisa?: string
  incluiCamisa?: boolean
  modeloCamisaId?: string
  cupomCodigo?: string
}

export interface InscricaoItemInput {
  categoriaId: string
  loteId: string
  tamanhoCamisa?: string
  incluiCamisa?: boolean
  modeloCamisaId?: string
  cupomCodigo?: string
  dependenteId?: string
  matriculaServidor?: string
  matriculaFuncionario?: string
  atleta?: {
    nomeCompleto: string
    cpf: string
    dataNascimento: string
    genero: 'MASCULINO' | 'FEMININO' | 'OUTRO'
    pcd?: boolean
  }
  /** Caminho devolvido por uploadDocumentoIdoso; obrigatorio pra quem leva o desconto do idoso. */
  documentoIdosoUrl?: string
}

export interface InscricaoBatchCriada {
  pedidoId: string
  valorTotal: number
  status?: string
  inscricoes: InscricaoCriada[]
}

export function useInscricao() {
  const minhasInscricoes = useState<InscricaoComEvento[]>('inscricoes_minhas', () => [])
  const api = useApi()

  async function criar(input: CreateInscricaoInput) {
    const res = await api<InscricaoCriada>('/inscricoes', { method: 'POST', body: input })
    await fetchMinhas()
    return res
  }

  // Sobe o documento com foto de um atleta 60+ antes do batch: o carrinho so
  // vira inscricao no envio, entao o arquivo vai antes e o caminho vai no item.
  async function uploadDocumentoIdoso(arquivo: File) {
    const formData = new FormData()
    formData.append('documento', arquivo)
    const res = await api<{ url: string }>('/inscricoes/documento-idoso', {
      method: 'POST',
      body: formData
    })
    return res.url
  }

  async function criarBatch(items: InscricaoItemInput[]) {
    const res = await api<InscricaoBatchCriada>('/inscricoes/batch', { method: 'POST', body: { items } })
    await fetchMinhas()
    return res
  }

  async function fetchMinhas() {
    const res = await api<InscricaoComEvento[]>('/inscricoes/me')
    minhasInscricoes.value = res
    return res
  }

  async function cancelar(id: string) {
    await api(`/inscricoes/${id}/cancelar`, { method: 'PATCH' })
    await fetchMinhas()
  }

  async function atualizarTamanhoCamisa(id: string, tamanhoCamisa: string) {
    await api(`/inscricoes/${id}/tamanho-camisa`, { method: 'PATCH', body: { tamanhoCamisa } })
    await fetchMinhas()
  }

  async function trocarCategoria(id: string, novaCategoriaId: string) {
    await api(`/inscricoes/${id}/trocar-categoria`, { method: 'PATCH', body: { novaCategoriaId } })
    await fetchMinhas()
  }

  async function transferirInscricao(id: string, emailDestino: string) {
    await api(`/inscricoes/${id}/transferir`, { method: 'POST', body: { emailDestino } })
    await fetchMinhas()
  }

  async function pagarInscricao(
    inscricaoId?: string,
    metodo: 'PIX' | 'CARTAO_CREDITO' | 'CREDITO' = 'PIX',
    cartaoDados?: {
      tokenCartao: string
      metodoBandeira?: string
      emissor?: string
      parcelas: number
    },
    pedidoId?: string
  ) {
    const metodoMapeado = metodo === 'CREDITO' ? 'CARTAO_CREDITO' : metodo
    const res = await api<{ id: string; status: string; valor?: string; pixCopiaECola?: string; pixQrCodeUrl?: string }>('/pagamentos', {
      method: 'POST',
      body: {
        ...(inscricaoId ? { inscricaoId } : {}),
        ...(pedidoId ? { pedidoId } : {}),
        metodo: metodoMapeado,
        // Token gerado no navegador pelo Mercado Pago; dados do cartão nunca
        // chegam ao nosso servidor.
        ...(cartaoDados
          ? {
              tokenCartao: cartaoDados.tokenCartao,
              metodoBandeira: cartaoDados.metodoBandeira,
              emissor: cartaoDados.emissor,
              parcelas: cartaoDados.parcelas
            }
          : {})
      }
    })
    await fetchMinhas()
    return res
  }

  async function validarServidorPublico(eventoId: string, cpf: string, matricula: string) {
    return await api<{ valido: boolean; matricula?: string; mensagem: string }>(
      '/inscricoes/validar-servidor',
      {
        method: 'POST',
        body: { eventoId, cpf, matricula }
      }
    )
  }

  async function validarFuncionario(eventoId: string, matricula: string, nome: string, cpf: string) {
    return await api<{ valido: boolean; matricula: string; percentual: number; mensagem: string }>(
      '/inscricoes/validar-funcionario',
      {
        method: 'POST',
        body: { eventoId, matricula, nome, cpf }
      }
    )
  }

  return {
    minhasInscricoes,
    criar,
    criarBatch,
    uploadDocumentoIdoso,
    validarServidorPublico,
    validarFuncionario,
    fetchMinhas,
    cancelar,
    atualizarTamanhoCamisa,
    trocarCategoria,
    transferirInscricao,
    pagarInscricao
  }
}
