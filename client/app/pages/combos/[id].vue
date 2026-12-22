<script setup lang="ts">
/**
 * Compra de um combo: um atleta, uma distancia, duas ou mais provas e um
 * pagamento so. Caminho separado do checkout da prova avulsa, que nao muda.
 */
import { AlertTriangle, ArrowRight, Calendar, Check, CheckCircle, Copy, Footprints, Layers, LogIn, Mail, MapPin, Share2, UserPlus } from 'lucide-vue-next'
import type { AtletaDoCombo, ComboDetalhe, EscolhaDaEtapa } from '../../composables/useCombo'
import type { TabelaTarifas } from '../../composables/useTarifas'
import type { DadosCartaoTokenizado } from '../../composables/useMercadoPagoBrick'
import type { StatusPagamento } from '../../composables/usePagamento'

const route = useRoute()
const router = useRouter()
const apiBase = useRuntimeConfig().public.apiBase as string

// Links compartilhados levam o id sem tracinhos (ver EventoCard).
const comboId = (route.params.id as string)
  .toLowerCase()
  .replace(/^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/, '$1-$2-$3-$4-$5')

const { token, user } = useAuth()
const { buscar, comprar } = useCombo()
const { cliente, fetchMe: fetchClienteMe } = useCliente()
const { fetchDependentes } = useDependente()
const { minhasInscricoes, fetchMinhas, uploadDocumentoIdoso, pagarInscricao } = useInscricao()

const combo = ref<ComboDetalhe | null>(null)
const carregando = ref(true)
const perfilCarregado = ref(false)
const erroPagina = ref('')
const erro = ref('')

const PASSOS = ['Distância e atleta', 'Categorias', 'Pagamento']
const passo = ref(1)

useHead({ title: () => (combo.value ? `${combo.value.nome} | Seu Percurso` : 'Combo de inscrições | Seu Percurso') })

// ---------------------------------------------------------------- escolhas
const opcaoId = ref<string | null>(null)
const opcao = computed(() => combo.value?.opcoes.find((o) => o.id === opcaoId.value) ?? null)
const atleta = ref<AtletaDoCombo | null>(null)
const equipe = ref('')
const escolhas = ref<EscolhaDaEtapa[]>([])

const eventoPorId = (id: string) => combo.value!.eventos.find((e) => e.id === id)!

onMounted(async () => {
  try {
    combo.value = await buscar(comboId)
    const disponiveis = combo.value.opcoes.filter((o) => o.disponivel)
    const pedida = disponiveis.find((o) => o.id === route.query.opcao)
    opcaoId.value = pedida?.id ?? (disponiveis.length === 1 ? disponiveis[0]!.id : null)
  } catch (e) {
    erroPagina.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
  if (token.value) {
    // Sem perfil completo ainda da para comprar para outra pessoa.
    await Promise.allSettled([fetchClienteMe(), fetchDependentes(), fetchMinhas()])
  }
  perfilCarregado.value = true
})

// Trocar de distancia ou de atleta muda as categorias possiveis: mantem so o
// que ainda serve e ja marca quando existe uma unica.
watch([opcao, atleta], () => {
  const a = atleta.value
  if (!opcao.value || !a) return
  escolhas.value = opcao.value.etapas.map((etapa) => {
    const evento = eventoPorId(etapa.eventoId)
    const anterior = escolhas.value.find((e) => e.eventoId === etapa.eventoId)
    const possiveis = etapa.categorias.filter((c) => !impedimentoNaCategoria(c, a, evento.dataInicio))
    const mantida = possiveis.find((c) => c.id === anterior?.categoriaId)
    return {
      eventoId: etapa.eventoId,
      categoriaId: mantida?.id ?? (possiveis.length === 1 ? possiveis[0]!.id : null),
      incluiCamisa: anterior?.incluiCamisa ?? false,
      tamanhoCamisa: anterior?.tamanhoCamisa ?? '',
      modeloCamisaId: anterior?.modeloCamisaId ?? evento.modelosCamisa[0]?.id ?? null
    }
  })
})

function levaCamisa(e: EscolhaDaEtapa) {
  const evento = eventoPorId(e.eventoId)
  return evento.possuiCamisa && (!evento.camisaOpcional || e.incluiCamisa)
}

/** Prova em que este CPF ja esta confirmado: o servidor recusa o combo. */
const provaJaConfirmada = computed(() => {
  const cpf = atleta.value?.cpf.replace(/\D/g, '')
  if (!cpf || !combo.value) return null
  const ids = new Set(combo.value.eventos.map((e) => e.id))
  const proprio = cliente.value?.pf?.cpf
  const achada = minhasInscricoes.value.find(
    (i) =>
      i.status === 'CONFIRMADA' &&
      ids.has(i.categoria.modalidade.evento.id) &&
      (i.atletaCpf || i.dependente?.cpf || proprio || '').replace(/\D/g, '') === cpf
  )
  return achada?.categoria.modalidade.evento.nome ?? null
})

// ---------------------------------------------------------------- desconto
// Mesma regra do servidor: idoso ou PCD, nao acumulam, vale o maior.
const desconto = computed(() => {
  const c = combo.value
  const a = atleta.value
  if (!c || !a) return null
  const temIdade = calcularIdade(a.dataNascimento, c.dataReferenciaDesconto) >= 60
  const idoso = c.aplicaDescontoIdoso && temIdade ? Number(c.percentualDescontoIdoso || 0) : 0
  const pcd = c.aplicaDescontoPcd && a.pcd ? Number(c.percentualDescontoPcd || 0) : 0
  if (!idoso && !pcd) return null
  return idoso >= pcd ? { tipo: 'IDOSO' as const, percentual: idoso } : { tipo: 'PCD' as const, percentual: pcd }
})

const documento = reactive({ url: '', nome: '', erro: '', enviando: false })
// O documento comprova uma pessoa e um desconto: mudou um dos dois, pede outro.
watch(
  [() => atleta.value?.cpf, () => desconto.value?.tipo],
  () => Object.assign(documento, { url: '', nome: '', erro: '' })
)

async function onDocumento(e: Event) {
  const campo = e.target as HTMLInputElement
  const arquivo = campo.files?.[0]
  if (!arquivo) return
  documento.erro = ''
  documento.enviando = true
  try {
    documento.url = await uploadDocumentoIdoso(await comprimirImagemSeNecessario(arquivo))
    documento.nome = arquivo.name
  } catch (err) {
    documento.erro = `Falha ao enviar o documento: ${extrairErro(err)}`
  } finally {
    documento.enviando = false
    campo.value = ''
  }
}

// ---------------------------------------------------------------- valores
const valorCombo = computed(() => {
  const total = opcao.value?.total ?? 0
  return Number((total * (1 - (desconto.value?.percentual ?? 0) / 100)).toFixed(2))
})
const camisas = computed(() =>
  escolhas.value.flatMap((e) => {
    const evento = eventoPorId(e.eventoId)
    const valor = levaCamisa(e) && evento.camisaOpcional ? Number(evento.valorCamisaOpcional || 0) : 0
    return valor > 0 ? [{ evento: evento.nome, valor }] : []
  })
)
const valorBase = computed(() =>
  Number((valorCombo.value + camisas.value.reduce((soma, c) => soma + c.valor, 0)).toFixed(2))
)

const metodo = ref<'PIX' | 'CREDITO'>('PIX')
const metodos = computed(() => [
  ...(combo.value?.aceitaPix ? (['PIX'] as const) : []),
  ...(combo.value?.aceitaCartao ? (['CREDITO'] as const) : [])
])
watch(metodos, (aceitos) => {
  if (aceitos[0] && !aceitos.includes(metodo.value)) metodo.value = aceitos[0]
})

// As taxas vem do servidor, como no checkout da prova. Todas as provas sao do
// mesmo organizador, com a mesma regra: qualquer uma serve para consultar.
const { buscar: buscarTarifas } = useTarifas()
const tarifas = ref<TabelaTarifas | null>(null)
const erroTarifas = ref(false)

async function carregarTarifas() {
  const base = valorBase.value
  tarifas.value = null
  erroTarifas.value = false
  try {
    const res = await buscarTarifas(base, combo.value!.eventos[0]!.id)
    if (base === valorBase.value) tarifas.value = res
  } catch {
    if (base === valorBase.value) erroTarifas.value = true
  }
}

const taxaServico = computed(() => tarifas.value?.taxaServico ?? 0)
const totalCartao = computed(() => tarifas.value?.parcelamento?.[0]?.total ?? null)
const totalPagar = computed(() => (metodo.value === 'PIX' ? (tarifas.value?.pixTotal ?? null) : totalCartao.value))
const taxaProcessamento = computed(() =>
  totalPagar.value === null ? 0 : Math.max(0, Number((totalPagar.value - valorBase.value - taxaServico.value).toFixed(2)))
)
const parcelas = computed(() => tarifas.value?.parcelamento?.length ?? 1)

// ---------------------------------------------------------------- passos
function avisar(mensagem: string) {
  erro.value = mensagem
  nextTick(() => document.getElementById('erro-combo')?.scrollIntoView({ behavior: 'smooth', block: 'center' }))
}

// Mexeu no que faltava: o aviso antigo nao vale mais.
watch([opcaoId, atleta, escolhas, () => documento.url], () => (erro.value = ''))

function faltaNoPasso(): string | null {
  if (!opcao.value) return 'Escolha a distância.'
  if (!opcao.value.disponivel) return opcao.value.motivo
  if (!atleta.value) return 'Informe os dados de quem vai correr.'
  if (provaJaConfirmada.value) {
    return `${atleta.value.nome} já tem inscrição confirmada em "${provaJaConfirmada.value}". Para a outra prova, faça a inscrição separada.`
  }
  if (desconto.value && !documento.url) return 'Falta anexar o documento com foto (RG ou CNH). Use o botão no quadro amarelo e espere aparecer o ✓ verde com o nome do arquivo antes de continuar.'
  if (passo.value === 1) return null
  for (const e of escolhas.value) {
    const { nome } = eventoPorId(e.eventoId)
    if (!e.categoriaId) return `Escolha a categoria em "${nome}".`
    if (levaCamisa(e) && !e.tamanhoCamisa) return `Escolha o tamanho da camiseta de "${nome}".`
  }
  return null
}

function irPara(novo: number) {
  erro.value = ''
  passo.value = novo
  nextTick(() => document.getElementById('compra-combo')?.scrollIntoView({ block: 'start' }))
}

function avancar() {
  const falta = faltaNoPasso()
  if (falta) return avisar(falta)
  irPara(passo.value + 1)
  if (passo.value === 3) carregarTarifas()
}

function selecionarOpcao(id: string) {
  opcaoId.value = id
  // Fica no endereco para a escolha sobreviver ao login.
  router.replace({ query: { ...route.query, opcao: id } })
}

const destinoAposLogin = computed(() =>
  encodeURIComponent(`/combos/${comboId}${opcaoId.value ? `?opcao=${opcaoId.value}` : ''}`)
)

// ---------------------------------------------------------------- pagamento
const pagando = ref(false)
const resultado = ref<{
  metodo: 'PIX' | 'CREDITO'
  valor: number
  pixCopiaECola?: string
  pixQrCodeUrl?: string
} | null>(null)
const status = ref<StatusPagamento['status']>('PENDENTE')

const { montar, desmontar } = useMercadoPagoBrick()
watch([metodo, totalCartao, passo, resultado], async ([m, total, p, feito], antes) => {
  if (m !== 'CREDITO' || p !== 3 || !total || feito) {
    // O aviso do cartao nao vale mais para quem trocou para o PIX.
    if (antes[0] === 'CREDITO' && m !== 'CREDITO') erro.value = ''
    await desmontar()
    return
  }
  await nextTick()
  await montar({
    container: 'brick-combo',
    valor: total,
    eventoId: combo.value!.eventos[0]!.id,
    email: user.value?.email,
    maxParcelas: parcelas.value,
    onPagar: (dados) => pagar(dados),
    onErro: (mensagem) => {
      erro.value = mensagem
    }
  })
})

async function pagar(cartao?: DadosCartaoTokenizado) {
  if (pagando.value) return
  const falta = faltaNoPasso()
  if (falta) return avisar(falta)
  erro.value = ''
  pagando.value = true
  try {
    const a = atleta.value!
    const compra = await comprar(comboId, {
      opcaoId: opcao.value!.id,
      dependenteId: a.dependenteId,
      atleta:
        a.tipo === 'MANUAL'
          ? { nomeCompleto: a.nome, cpf: a.cpf, dataNascimento: a.dataNascimento, genero: a.genero, pcd: a.pcd }
          : undefined,
      documentoIdosoUrl: desconto.value ? documento.url : undefined,
      equipe: equipe.value.trim() || undefined,
      etapas: escolhas.value.map((e) => ({
        eventoId: e.eventoId,
        categoriaId: e.categoriaId!,
        incluiCamisa: levaCamisa(e),
        tamanhoCamisa: levaCamisa(e) ? e.tamanhoCamisa : undefined,
        modeloCamisaId: (levaCamisa(e) && e.modeloCamisaId) || undefined
      }))
    })

    // O lote virou ou o organizador mudou o preco com a tela aberta: mostra o
    // valor novo antes de cobrar, em vez de cobrar diferente do que se viu.
    if (Math.abs(compra.valorTotal - valorBase.value) > 0.005) {
      combo.value = await buscar(comboId)
      await carregarTarifas()
      avisar('O preço deste combo mudou agora há pouco. Confira o novo valor antes de pagar.')
      return
    }

    const pagamento = await pagarInscricao(undefined, metodo.value, cartao, compra.pedidoId)
    resultado.value = {
      metodo: metodo.value,
      valor: Number(pagamento.valor ?? totalPagar.value),
      pixCopiaECola: pagamento.pixCopiaECola,
      pixQrCodeUrl: pagamento.pixQrCodeUrl
    }
    status.value = pagamento.status === 'APROVADO' ? 'APROVADO' : 'PENDENTE'
    if (status.value === 'PENDENTE') acompanhar(pagamento.id)
    window.scrollTo({ top: 0 })
  } catch (e) {
    avisar(extrairErro(e))
  } finally {
    pagando.value = false
  }
}

const { consultarStatus } = usePagamento()
let timer: ReturnType<typeof setInterval> | undefined
function acompanhar(id: string) {
  clearInterval(timer)
  timer = setInterval(async () => {
    try {
      status.value = (await consultarStatus(id)).status
      if (status.value !== 'PENDENTE') clearInterval(timer)
    } catch {
      // Falha de rede pontual nao encerra o acompanhamento.
    }
  }, 5000)
}
onBeforeUnmount(() => clearInterval(timer))

// ---------------------------------------------------------------- copiar
const copiado = ref<'link' | 'pix' | null>(null)
async function copiar(texto: string, qual: 'link' | 'pix') {
  try {
    await navigator.clipboard.writeText(texto)
    copiado.value = qual
    setTimeout(() => (copiado.value = null), 2500)
  } catch {
    // Sem permissao: o codigo Pix continua selecionavel no campo.
  }
}

async function compartilhar() {
  const { nome } = combo.value!
  const url = `${window.location.origin}/combos/${comboId.replace(/-/g, '')}`
  if (navigator.share) {
    try {
      await navigator.share({ title: nome, text: `${nome}\n${url}` })
      return
    } catch (e: any) {
      if (e?.name === 'AbortError') return
    }
  }
  await copiar(url, 'link')
}

const menorTotal = computed(() => {
  const totais = combo.value?.opcoes.filter((o) => o.disponivel).map((o) => o.total) ?? []
  return totais.length ? Math.min(...totais) : null
})
</script>

<template>
  <div class="min-h-screen bg-slate-50 px-4 py-8 text-slate-800 sm:px-6">
    <div class="mx-auto max-w-5xl space-y-6">
      <div v-if="carregando" class="py-20 text-center text-slate-500">
        <div class="mx-auto mb-3 h-10 w-10 animate-spin rounded-full border-4 border-orange-500 border-t-transparent"></div>
        <p>Carregando o combo...</p>
      </div>

      <div v-else-if="!combo" class="py-16 text-center">
        <AlertTriangle class="mx-auto mb-3 h-12 w-12 text-red-500" />
        <p class="font-bold text-slate-800">{{ erroPagina || 'Combo não encontrado.' }}</p>
        <NuxtLink to="/" class="mt-4 inline-block text-sm font-bold text-orange-600 underline">Ver os eventos abertos</NuxtLink>
      </div>

      <!-- Depois de comprar -->
      <div v-else-if="resultado" class="mx-auto max-w-2xl space-y-5 rounded-3xl border border-slate-200 bg-white p-5 text-center shadow-xl sm:p-8">
        <CheckCircle class="mx-auto h-14 w-14 text-emerald-600" />
        <div>
          <h1 class="text-xl font-black text-slate-900 sm:text-3xl">
            {{ status === 'APROVADO' ? 'Inscrições confirmadas!' : 'Inscrições reservadas' }}
          </h1>
          <p class="mt-2 text-sm text-slate-600">{{ atleta?.nome }}, {{ opcao?.nome }}, em:</p>
          <ul class="mt-1 text-sm font-bold text-slate-800">
            <li v-for="e in combo.eventos" :key="e.id">{{ e.nome }} ({{ formatarDataProva(e.dataInicio) }})</li>
          </ul>
        </div>

        <p v-if="status === 'APROVADO'" role="status" class="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm font-bold text-emerald-800">
          Pagamento confirmado. O comprovante de cada prova foi enviado por e-mail e está em "Meus Eventos".
        </p>

        <div v-else-if="resultado.metodo === 'PIX'" class="space-y-4 rounded-2xl border border-slate-200 bg-slate-50 p-4 sm:p-6">
          <p class="text-xs font-bold text-slate-600">
            Um PIX só, pelas {{ combo.eventos.length }} provas
            <span class="block text-2xl font-black text-slate-900 sm:text-3xl">{{ formatarReais(resultado.valor) }}</span>
          </p>
          <template v-if="status === 'PENDENTE'">
            <img
              v-if="resultado.pixQrCodeUrl"
              :src="resultado.pixQrCodeUrl"
              alt="QR Code do PIX"
              class="mx-auto h-52 w-52 rounded-2xl border border-slate-200 bg-white object-contain p-3"
            />
            <div v-if="resultado.pixCopiaECola" class="mx-auto flex max-w-md flex-col gap-2 text-left sm:flex-row">
              <input
                type="text"
                readonly
                aria-label="Código PIX copia e cola"
                :value="resultado.pixCopiaECola"
                class="min-w-0 flex-1 truncate rounded-xl border border-slate-300 bg-white px-3.5 py-2.5 font-mono text-xs"
                @click="($event.target as HTMLInputElement).select()"
              />
              <button
                type="button"
                class="flex items-center justify-center gap-1.5 rounded-xl bg-orange-500 px-5 py-3 text-xs font-black uppercase tracking-wider text-white transition hover:bg-orange-600"
                @click="copiar(resultado.pixCopiaECola!, 'pix')"
              >
                <Copy class="h-4 w-4" /> {{ copiado === 'pix' ? 'Copiado' : 'Copiar código' }}
              </button>
            </div>
            <p class="text-xs font-semibold text-slate-500">
              Aguardando o pagamento. A confirmação aparece aqui sozinha. Se preferir, pague depois em "Meus Eventos", em até 24 horas.
            </p>
          </template>
          <p v-else class="text-sm font-bold text-amber-800">Este código não vale mais. Gere outro em "Meus Eventos".</p>
        </div>

        <p v-else class="rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm font-bold text-amber-900">
          {{ status === 'PENDENTE'
            ? 'Seu cartão está em análise. Quando for aprovado, as inscrições são confirmadas e os comprovantes chegam por e-mail. Não pague de novo.'
            : 'O cartão não foi aprovado. Tente de novo em "Meus Eventos".' }}
        </p>

        <NuxtLink to="/meus-eventos" class="inline-block w-full rounded-xl bg-orange-600 px-6 py-3.5 text-xs font-black uppercase tracking-wider text-white shadow-md transition hover:bg-orange-500 sm:w-auto">
          Ir para Meus Eventos
        </NuxtLink>
      </div>

      <template v-else>
        <!-- Apresentacao -->
        <header class="rounded-3xl border border-slate-200 bg-white p-5 shadow-sm sm:p-8">
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <span class="inline-flex items-center gap-1.5 rounded-full border border-orange-200 bg-orange-100 px-2.5 py-0.5 text-xs font-black text-orange-800">
                <Layers class="h-3.5 w-3.5" /> Combo de {{ combo.eventos.length }} provas
              </span>
              <h1 class="mt-2 break-words text-2xl font-black leading-tight text-slate-900 sm:text-3xl">{{ combo.nome }}</h1>
            </div>
            <button
              type="button"
              class="flex items-center gap-1.5 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs font-extrabold text-slate-700 transition hover:bg-slate-50"
              @click="compartilhar"
            >
              <Check v-if="copiado === 'link'" :size="14" /><Share2 v-else :size="14" />
              {{ copiado === 'link' ? 'Link copiado' : 'Compartilhar' }}
            </button>
          </div>

          <p v-if="combo.descricao" class="mt-3 whitespace-pre-line text-sm leading-relaxed text-slate-600">{{ combo.descricao }}</p>

          <ul class="mt-5 grid gap-3 sm:grid-cols-2">
            <li v-for="e in combo.eventos" :key="e.id">
              <NuxtLink :to="`/eventos/${e.id}`" class="flex h-full items-center gap-3 rounded-2xl border border-slate-200 bg-slate-50 p-3 transition hover:border-orange-300">
                <img v-if="e.bannerUrl" :src="urlFoto(e.bannerUrl, apiBase)!" alt="" class="h-20 w-16 shrink-0 rounded-xl object-cover object-top" />
                <span v-else :class="['flex h-20 w-16 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br text-white', gradientePorId(e.id)]">
                  <Footprints :size="24" class="opacity-60" />
                </span>
                <span class="min-w-0 space-y-1 text-xs font-semibold text-slate-600">
                  <span class="block break-words text-sm font-black text-slate-900">{{ e.nome }}</span>
                  <span class="flex items-center gap-1.5"><Calendar class="h-3.5 w-3.5 shrink-0 text-orange-500" /> {{ formatarDataProva(e.dataInicio) }}</span>
                  <span class="flex items-center gap-1.5"><MapPin class="h-3.5 w-3.5 shrink-0 text-orange-500" /> {{ e.cidade }}/{{ e.estado }}</span>
                </span>
              </NuxtLink>
            </li>
          </ul>

          <p v-if="menorTotal !== null" class="mt-4 text-sm text-slate-600">
            A partir de <strong class="text-lg font-black text-slate-900">{{ formatarReais(menorTotal) }}</strong>
            pelas {{ combo.eventos.length }} provas{{ combo.comissaoPagaPeloAtleta ? ', mais a taxa de serviço' : '' }}.
          </p>
          <p class="mt-1 text-sm text-slate-600">
            Um atleta, a mesma distância em todas e um pagamento só. Cada prova também é vendida separada, na página dela.
          </p>
        </header>

        <div v-if="!combo.disponivel" class="rounded-2xl border border-amber-300 bg-amber-50 p-5 text-sm font-semibold text-amber-950">
          <p v-if="combo.vendasAbremEm">As vendas deste combo abrem em {{ formatarDataHoraBrasilia(combo.vendasAbremEm) }}.</p>
          <template v-else>
            <p>Este combo não está à venda no momento.</p>
            <ul class="mt-2 space-y-1 font-normal">
              <li v-for="o in combo.opcoes" :key="o.id"><strong>{{ o.nome }}:</strong> {{ o.motivo }}</li>
            </ul>
          </template>
        </div>

        <div v-else id="compra-combo" class="scroll-mt-24 space-y-6">
          <ol class="flex items-center gap-2 text-xs font-bold sm:gap-4">
            <li v-for="(p, i) in PASSOS" :key="p" class="flex items-center gap-2" :aria-current="passo === i + 1 ? 'step' : undefined">
              <span
                class="flex h-7 w-7 items-center justify-center rounded-full"
                :class="passo === i + 1 ? 'bg-orange-500 text-white' : passo > i + 1 ? 'bg-emerald-600 text-white' : 'bg-slate-200 text-slate-600'"
              >
                <Check v-if="passo > i + 1" class="h-4 w-4" />
                <template v-else>{{ i + 1 }}</template>
              </span>
              <span :class="passo === i + 1 ? 'text-slate-900' : 'hidden text-slate-500 sm:inline'">{{ p }}</span>
            </li>
          </ol>

          <p v-if="erro" id="erro-combo" role="alert" class="flex items-start gap-3 rounded-2xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
            <AlertTriangle class="h-5 w-5 shrink-0 text-red-600" /> {{ erro }}
          </p>

          <!-- 1. Distancia e atleta -->
          <template v-if="passo === 1">
            <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <div>
                <h2 class="text-lg font-black text-slate-900">Escolha a distância</h2>
                <p class="text-xs text-slate-500">Ela vale para todas as provas do combo.</p>
              </div>
              <div class="grid gap-3 sm:grid-cols-2">
                <button
                  v-for="o in combo.opcoes"
                  :key="o.id"
                  type="button"
                  :disabled="!o.disponivel"
                  :aria-pressed="opcaoId === o.id"
                  class="rounded-xl border p-4 text-left transition disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100"
                  :class="opcaoId === o.id ? 'border-orange-500 bg-orange-50 shadow-sm' : 'border-slate-200 bg-slate-50 hover:border-slate-300'"
                  @click="selecionarOpcao(o.id)"
                >
                  <span class="flex items-start justify-between gap-3">
                    <span class="text-base font-extrabold text-slate-900">{{ o.nome }}</span>
                    <span v-if="o.disponivel" class="whitespace-nowrap text-base font-black text-orange-600">{{ formatarReais(o.total) }}</span>
                  </span>
                  <span v-if="!o.disponivel" class="mt-1 block text-xs font-semibold text-slate-600">{{ o.motivo }}</span>
                  <template v-else>
                    <span v-for="e in o.etapas" :key="e.eventoId" class="mt-1 flex justify-between gap-3 text-xs text-slate-600">
                      <span>{{ eventoPorId(e.eventoId).nome }}: {{ e.modalidade.nome }}{{ e.modalidade.distanciaKm ? ` (${Number(e.modalidade.distanciaKm).toLocaleString('pt-BR')} km)` : '' }}</span>
                      <span class="whitespace-nowrap">{{ formatarReais(e.valor ?? 0) }}</span>
                    </span>
                  </template>
                </button>
              </div>
            </section>

            <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <div>
                <h2 class="text-lg font-black text-slate-900">Quem vai correr</h2>
                <p class="text-xs text-slate-500">Uma pessoa por combo, a mesma em todas as provas. Para outro atleta, faça outra compra.</p>
              </div>

              <div v-if="!token" class="space-y-3">
                <p class="text-sm text-slate-600">Entre na sua conta para continuar. Você volta para este combo.</p>
                <div class="flex flex-col gap-3 sm:flex-row">
                  <NuxtLink
                    :to="`/login?redirect=${destinoAposLogin}`"
                    class="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-orange-500 px-5 py-3 text-xs font-black uppercase tracking-wider text-white shadow-sm transition hover:bg-orange-600"
                  >
                    <LogIn class="h-4 w-4" /> Já tenho conta
                  </NuxtLink>
                  <NuxtLink
                    :to="`/cadastro?redirect=${destinoAposLogin}`"
                    class="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-slate-100 px-5 py-3 text-xs font-black uppercase tracking-wider text-slate-800 transition hover:bg-slate-200"
                  >
                    <UserPlus class="h-4 w-4" /> Criar conta
                  </NuxtLink>
                </div>
              </div>

              <p v-else-if="!perfilCarregado" class="text-sm text-slate-500">Carregando seus dados...</p>

              <template v-else>
                <ComboAtleta v-model="atleta" />
                <p v-if="provaJaConfirmada" class="rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs font-semibold text-amber-950">
                  Este atleta já tem inscrição confirmada em "{{ provaJaConfirmada }}", então não pode comprar o combo. A outra prova pode ser comprada separada.
                </p>
                <div
                  v-if="desconto"
                  class="space-y-2 rounded-xl border p-3"
                  :class="documento.url ? 'border-emerald-200 bg-emerald-50' : 'border-amber-300 bg-amber-50'"
                >
                  <p class="text-xs font-bold text-slate-800">
                    <template v-if="desconto.tipo === 'PCD'">
                      Desconto PCD de {{ desconto.percentual }}% no combo inteiro. Envie um laudo ou documento que comprove a condição.
                    </template>
                    <template v-else>
                      Desconto do idoso de {{ desconto.percentual }}% no combo inteiro. Envie um documento com foto (RG ou CNH).
                    </template>
                    <span class="block font-normal">Um documento só serve para todas as provas. Ele será conferido na retirada do kit.</span>
                  </p>
                  <DocumentoIdosoUpload
                    :enviando="documento.enviando"
                    :enviado="!!documento.url"
                    :nome-arquivo="documento.nome"
                    :erro="documento.erro"
                    @selecionar="onDocumento"
                  />
                </div>
                <label class="block text-xs font-bold text-slate-700">
                  Equipe ou assessoria (opcional)
                  <input
                    v-model="equipe"
                    type="text"
                    maxlength="60"
                    class="mt-1 w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm font-normal text-slate-800 focus:border-orange-500 focus:bg-white focus:outline-none"
                  />
                </label>
              </template>
            </section>
          </template>

          <!-- 2. Categoria e camiseta de cada prova -->
          <template v-else-if="passo === 2 && opcao && atleta">
            <ComboEtapa
              v-for="(etapa, i) in opcao.etapas"
              :key="etapa.eventoId"
              v-model="escolhas[i]!"
              :evento="eventoPorId(etapa.eventoId)"
              :etapa="etapa"
              :atleta="atleta"
            />
          </template>

          <!-- 3. Pagamento -->
          <template v-else-if="opcao && atleta">
            <section class="space-y-2 rounded-2xl border border-slate-200 bg-white p-5 text-sm shadow-sm sm:p-6">
              <h2 class="text-lg font-black text-slate-900">Confira a sua compra</h2>
              <p><strong>{{ atleta.nome }}</strong>, {{ opcao.nome }}</p>
              <ul class="divide-y divide-slate-100">
                <li v-for="(e, i) in opcao.etapas" :key="e.eventoId" class="flex justify-between gap-4 py-2">
                  <span class="min-w-0">
                    <span class="block break-words font-bold text-slate-900">{{ eventoPorId(e.eventoId).nome }}</span>
                    <span class="text-xs text-slate-500">
                      {{ [
                        formatarDataProva(eventoPorId(e.eventoId).dataInicio),
                        e.categorias.find((c) => c.id === escolhas[i]!.categoriaId)?.nome,
                        ...(levaCamisa(escolhas[i]!) ? [`camiseta ${escolhas[i]!.tamanhoCamisa}`] : [])
                      ].join(', ') }}
                    </span>
                  </span>
                  <span class="whitespace-nowrap font-semibold">{{ formatarReais(e.valor ?? 0) }}</span>
                </li>
              </ul>
              <p v-if="user?.email" class="flex items-start gap-2 border-t border-slate-100 pt-3 text-xs text-slate-600">
                <Mail class="h-4 w-4 shrink-0 text-orange-500" />
                <span class="min-w-0">
                  Os comprovantes vão para <strong class="break-all">{{ user.email }}</strong>.
                  <NuxtLink to="/perfil#email" class="font-bold text-orange-600 hover:underline">Corrigir e-mail</NuxtLink>
                </span>
              </p>
            </section>

            <section class="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
              <div v-if="metodos.length > 1" class="grid grid-cols-2 gap-3">
                <button
                  v-for="m in metodos"
                  :key="m"
                  type="button"
                  :aria-pressed="metodo === m"
                  class="rounded-xl border p-4 text-center transition"
                  :class="metodo === m ? 'border-orange-500 bg-orange-50 shadow-sm' : 'border-slate-200 bg-slate-50 hover:border-slate-300'"
                  @click="metodo = m"
                >
                  <span class="block text-base font-black text-slate-900">{{ m === 'PIX' ? 'PIX' : 'Cartão de crédito' }}</span>
                  <span class="text-xs font-semibold text-slate-500">
                    {{ m === 'PIX' ? 'Aprovação imediata' : parcelas > 1 ? `Em até ${parcelas}x` : 'Aprovação na hora' }}
                  </span>
                </button>
              </div>

              <div v-if="metodo === 'CREDITO'">
                <div id="brick-combo" class="min-h-[16rem]"></div>
                <p class="mt-2 text-xs text-slate-500">Os dados do cartão vão direto para o Mercado Pago, sem passar pelo Seu Percurso.</p>
              </div>

              <dl class="space-y-2 border-t border-slate-100 pt-4 text-xs font-semibold text-slate-600">
                <div class="flex justify-between gap-4">
                  <dt>Combo {{ opcao.nome }}</dt>
                  <dd>{{ formatarReais(opcao.total) }}</dd>
                </div>
                <div v-if="desconto" class="flex justify-between gap-4 text-emerald-700">
                  <dt>Desconto {{ desconto.tipo === 'PCD' ? 'PCD' : 'do idoso' }} ({{ desconto.percentual }}%)</dt>
                  <dd>- {{ formatarReais(opcao.total - valorCombo) }}</dd>
                </div>
                <div v-for="c in camisas" :key="c.evento" class="flex justify-between gap-4">
                  <dt>Camiseta, {{ c.evento }}</dt>
                  <dd>{{ formatarReais(c.valor) }}</dd>
                </div>
                <div v-if="taxaServico > 0" class="flex justify-between gap-4">
                  <dt>Taxa de serviço</dt>
                  <dd>{{ formatarReais(taxaServico) }}</dd>
                </div>
                <div v-if="taxaProcessamento > 0" class="flex justify-between gap-4">
                  <dt>Taxa de processamento</dt>
                  <dd>{{ formatarReais(taxaProcessamento) }}</dd>
                </div>
                <div class="flex items-center justify-between gap-4 pt-1 text-lg font-black text-slate-900 sm:text-xl">
                  <dt>Total a pagar</dt>
                  <dd class="whitespace-nowrap text-orange-600">
                    {{ totalPagar !== null ? formatarReais(totalPagar) : erroTarifas ? '' : 'Calculando...' }}
                  </dd>
                </div>
              </dl>
              <p v-if="erroTarifas" role="alert" class="text-xs font-semibold text-red-700">
                Não foi possível calcular as taxas.
                <button type="button" class="font-bold underline" @click="carregarTarifas">Tentar de novo</button>
              </p>
            </section>
          </template>

          <div class="flex items-center justify-between gap-3 border-t border-slate-200 pt-6">
            <button
              v-if="passo > 1"
              type="button"
              :disabled="pagando"
              class="rounded-xl bg-slate-100 px-6 py-3 text-xs font-bold uppercase tracking-wider text-slate-700 transition hover:bg-slate-200 disabled:opacity-50"
              @click="irPara(passo - 1)"
            >
              Voltar
            </button>
            <span v-else></span>

            <button
              v-if="passo < 3"
              type="button"
              :disabled="!token"
              class="flex items-center gap-2 rounded-xl bg-orange-500 px-8 py-3 text-xs font-black uppercase tracking-wider text-white shadow-sm transition hover:bg-orange-600 disabled:opacity-50"
              @click="avancar"
            >
              Continuar <ArrowRight class="h-4 w-4" />
            </button>
            <button
              v-else-if="metodo === 'PIX'"
              type="button"
              :disabled="pagando || totalPagar === null"
              class="rounded-xl bg-emerald-600 px-8 py-3 text-xs font-black uppercase tracking-wider text-white shadow-sm transition hover:bg-emerald-500 disabled:opacity-50"
              @click="pagar()"
            >
              {{ pagando ? 'Gerando o PIX...' : 'Gerar PIX' }}
            </button>
            <!-- No cartao o botao de pagar e o do proprio Mercado Pago. -->
            <span v-else class="text-right text-xs font-semibold text-slate-500">
              {{ pagando ? 'Processando o pagamento...' : 'Preencha o cartão acima para pagar' }}
            </span>
          </div>
        </div>
      </template>
    </div>
  </div>
</template>
