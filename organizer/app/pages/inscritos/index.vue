<script setup lang="ts">
import { BarChart2, AlertTriangle, Footprints, X, CheckCircle, Hash, Shirt, CreditCard, Save, ListTree, FileText, UserRound, Timer } from 'lucide-vue-next'
import { urlFoto } from '../../utils/foto'
import type { FormatoExportacao } from '../../composables/useInscritosOrganizador'

const { inscritos, fetchInscritos, exportarCsv, atualizarInscricao, conferirDocumentoIdoso } = useInscritosOrganizador()
const { eventos, fetchMeusEventos, fetchEvento } = useEventoOrganizador()
const config = useRuntimeConfig()

const carregando = ref(true)
const exportando = ref(false)
// A equipe de cronometragem aceita Excel ou CSV: o organizador escolhe.
const menuCronometragem = ref(false)
const salvandoModal = ref(false)
const carregandoCategorias = ref(false)
const erro = ref('')
const sucessoModal = ref('')

const filtroEvento = ref('')
const filtroStatus = ref('')
const filtroDocumentoIdoso = ref('')
const filtroBusca = ref('')

// Modal 360° State
const modalAberto = ref(false)
const atletaSelecionado = ref<(typeof inscritos.value)[number] | null>(null)
const categoriasDisponiveis = ref<{ id: string; nomeFormatado: string }[]>([])
const formInscrito = ref({
  numeroPeito: '',
  tamanhoCamisa: '',
  modeloCamisaId: '',
  categoriaId: '',
  status: 'CONFIRMADA'
})
const modelosDisponiveis = ref<{ id: string; nome: string; descricao?: string | null; fotoFrenteUrl?: string | null; fotoVersoUrl?: string | null }[]>([])
const fotoModalAmpliada = ref<string | null>(null)

const modeloSelecionadoNoModal = computed(() => {
  if (!formInscrito.value.modeloCamisaId) {
    if (atletaSelecionado.value?.modeloCamisa) return atletaSelecionado.value.modeloCamisa as any
    return null
  }
  return modelosDisponiveis.value.find((m) => m.id === formInscrito.value.modeloCamisaId) || atletaSelecionado.value?.modeloCamisa || null
})

const statusOpcoes = [
  { valor: '', label: 'Confirmados (pagos)' },
  { valor: 'PENDENTE_PAGAMENTO', label: 'Pagamento pendente' },
  { valor: 'CANCELADA', label: 'Cancelada' },
  { valor: 'EXPIRADA', label: 'Expirada' }
]

const modalCategoriasAberto = ref(false)

// Eventos sem camisa nao tem tamanho pra mostrar nem editar. A lista pode
// misturar varios eventos, entao a coluna so some quando nenhum deles usa camisa.
function eventoPossuiCamisa(inscrito: any) {
  const evInscrito = inscrito.categoria?.modalidade?.evento
  const evento = eventos.value.find((e) => e.id === evInscrito?.id) || evInscrito
  return evento?.possuiCamisa !== false
}

function formatarCamisa(inscrito: any) {
  const evInscrito = inscrito.categoria?.modalidade?.evento
  const evento = eventos.value.find((e) => e.id === evInscrito?.id) || evInscrito
  if (evento?.possuiCamisa === false) return 'Sem camisa'
  if (evento?.camisaOpcional && inscrito.incluiCamisa === false) return 'Sem camisa'
  if (!inscrito.tamanhoCamisa) return '—'
  if (inscrito.modeloCamisa?.nome) {
    return `${inscrito.modeloCamisa.nome} (${inscrito.tamanhoCamisa})`
  }
  return inscrito.tamanhoCamisa
}

const mostrarColunaCamisa = computed(() => inscritos.value.some((i) => eventoPossuiCamisa(i)))

const atletaSelecionadoPossuiCamisa = computed(() => {
  if (!atletaSelecionado.value) return true
  const evInscrito = atletaSelecionado.value.categoria?.modalidade?.evento as any
  const evento = eventos.value.find((e) => e.id === evInscrito?.id) || evInscrito
  if (evento?.possuiCamisa === false) return false
  if (evento?.camisaOpcional && atletaSelecionado.value.incluiCamisa === false) return false
  return true
})

// Se a lista de eventos falhar, ainda da pra usar os eventos dos inscritos na tela.
const eventosDoModal = computed(() => {
  const opcoes = new Map<string, { id: string; nome: string }>()
  for (const ev of eventos.value) opcoes.set(ev.id, { id: ev.id, nome: ev.nome })
  for (const i of inscritos.value) {
    const ev = i.categoria.modalidade.evento
    if (!opcoes.has(ev.id)) opcoes.set(ev.id, { id: ev.id, nome: ev.nome })
  }
  return [...opcoes.values()]
})

// Evento filtrado na pagina; sem filtro, o da inscricao mais recente.
const eventoInicialModal = computed(
  () =>
    filtroEvento.value ||
    inscritos.value[0]?.categoria.modalidade.evento.id ||
    (eventosDoModal.value.length === 1 ? eventosDoModal.value[0]!.id : '')
)

function abrirAtletaDoModal(inscrito: (typeof inscritos.value)[number]) {
  modalCategoriasAberto.value = false
  abrirModal360(inscrito)
}

const statusInfo: Record<string, { texto: string; classe: string }> = {
  PENDENTE_PAGAMENTO: { texto: 'Pagamento pendente', classe: 'bg-amber-100 text-amber-800 font-bold' },
  CONFIRMADA: { texto: 'Confirmada', classe: 'bg-emerald-100 text-emerald-800 font-bold' },
  CANCELADA: { texto: 'Cancelada', classe: 'bg-red-100 text-red-800 font-bold' },
  EXPIRADA: { texto: 'Expirada', classe: 'bg-slate-100 text-slate-500' }
}

async function carregar() {
  erro.value = ''
  carregando.value = true
  try {
    await fetchInscritos({
      eventoId: filtroEvento.value || undefined,
      status: filtroStatus.value || undefined,
      busca: filtroBusca.value || undefined,
      documentoIdoso: filtroDocumentoIdoso.value || undefined
    })
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
}

onMounted(async () => {
  try {
    await fetchMeusEventos()
  } catch {
    // segue mesmo se a lista de eventos falhar
  }
  await carregar()
})

async function onExportar(formato: FormatoExportacao = 'xlsx') {
  menuCronometragem.value = false
  erro.value = ''
  exportando.value = true
  try {
    await exportarCsv(
      {
        eventoId: filtroEvento.value || undefined,
        status: filtroStatus.value || undefined,
        busca: filtroBusca.value || undefined,
        documentoIdoso: filtroDocumentoIdoso.value || undefined
      },
      formato
    )
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    exportando.value = false
  }
}

async function abrirModal360(inscrito: (typeof inscritos.value)[number]) {
  atletaSelecionado.value = inscrito
  formInscrito.value = {
    numeroPeito: inscrito.numeroPeito || '',
    tamanhoCamisa: inscrito.tamanhoCamisa || 'M',
    modeloCamisaId: inscrito.modeloCamisa?.id || (inscrito as any).modeloCamisaId || '',
    categoriaId: (inscrito.categoria as any).id || '',
    status: inscrito.status
  }
  sucessoModal.value = ''
  mostrarRecusaIdoso.value = false
  motivoRecusaIdoso.value = ''
  fotoModalAmpliada.value = null
  erro.value = ''
  modalAberto.value = true
  carregandoCategorias.value = true

  try {
    const eventoCompleto = await fetchEvento(inscrito.categoria.modalidade.evento.id)
    const lista: { id: string; nomeFormatado: string }[] = []
    eventoCompleto.modalidades?.forEach((mod) => {
      mod.categorias?.forEach((cat) => {
        lista.push({
          id: cat.id,
          nomeFormatado: `${mod.nome} — ${cat.nome}`
        })
      })
    })
    categoriasDisponiveis.value = lista
    modelosDisponiveis.value = (eventoCompleto.modelosCamisa as any) || []
  } catch {
    categoriasDisponiveis.value = []
    modelosDisponiveis.value = []
  } finally {
    carregandoCategorias.value = false
  }
}

// Combo: mudar o status pede a escolha entre só esta prova ou todas.
const outrasDoCombo = computed(() =>
  (atletaSelecionado.value?.comboItem?.compra.itens ?? [])
    .map((i) => i.inscricao)
    .filter((i) => i.id !== atletaSelecionado.value?.id)
)
const precisaEscolherCombo = computed(
  () =>
    formInscrito.value.status !== atletaSelecionado.value?.status &&
    outrasDoCombo.value.some((i) => i.status !== formInscrito.value.status)
)
const escolhaCombo = ref<'' | 'todas' | 'esta'>('')
watch(() => [atletaSelecionado.value?.id, formInscrito.value.status], () => {
  escolhaCombo.value = ''
})

async function salvarEdicao360() {
  if (!atletaSelecionado.value) return
  if (precisaEscolherCombo.value && !escolhaCombo.value) {
    erro.value = 'Esta inscrição faz parte de um combo. Escolha se a mudança vale só para esta prova ou para todas.'
    return
  }
  salvandoModal.value = true
  erro.value = ''
  sucessoModal.value = ''
  try {
    await atualizarInscricao(atletaSelecionado.value.id, {
      numeroPeito: formInscrito.value.numeroPeito.trim() || undefined,
      tamanhoCamisa: atletaSelecionadoPossuiCamisa.value
        ? formInscrito.value.tamanhoCamisa
        : undefined,
      modeloCamisaId: atletaSelecionadoPossuiCamisa.value
        ? formInscrito.value.modeloCamisaId || undefined
        : undefined,
      categoriaId: formInscrito.value.categoriaId || undefined,
      status: formInscrito.value.status,
      ...(precisaEscolherCombo.value ? { todasDoCombo: escolhaCombo.value === 'todas' } : {})
    })
    sucessoModal.value = 'Dados da inscrição atualizados com sucesso!'
    await carregar()
    setTimeout(() => {
      modalAberto.value = false
    }, 1200)
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvandoModal.value = false
  }
}

function nomeCliente(inscrito: any) {
  if (inscrito.dependente?.nomeCompleto) return inscrito.dependente.nomeCompleto
  if (inscrito.atletaNome) return inscrito.atletaNome
  return inscrito.cliente?.pf?.nomeCompleto || inscrito.cliente?.pj?.razaoSocial || inscrito.cliente?.usuario?.email || 'Atleta'
}

function documentoCliente(inscrito: any) {
  if (inscrito.dependente?.cpf) return inscrito.dependente.cpf
  if (inscrito.atletaCpf) return inscrito.atletaCpf
  return inscrito.cliente?.pf?.cpf || inscrito.cliente?.pj?.cnpj || ''
}

// Quem levou o desconto do idoso mandou documento com foto na inscricao; o
// organizador confere e registra aqui. Recusar nao cancela nada — so avisa o
// comprador por e-mail; a decisao final e do organizador.
function documentoIdosoUrl(inscrito: any): string | null {
  return urlFoto(inscrito.documentoIdosoUrl, config.public.apiBase as string)
}

const documentoIdosoInfo: Record<string, { texto: string; classe: string }> = {
  PENDENTE: { texto: 'Idoso · conferir documento', classe: 'bg-amber-100 text-amber-800' },
  APROVADO: { texto: 'Idade confirmada', classe: 'bg-emerald-100 text-emerald-800' },
  REJEITADO: { texto: 'Idade não confirmada', classe: 'bg-red-100 text-red-800' }
}

// Mesmo documento e mesma conferencia; so muda o que ele comprova.
const documentoPcdInfo: Record<string, { texto: string; classe: string }> = {
  PENDENTE: { texto: 'PCD · conferir documento', classe: 'bg-amber-100 text-amber-800' },
  APROVADO: { texto: 'PCD confirmado', classe: 'bg-emerald-100 text-emerald-800' },
  REJEITADO: { texto: 'PCD não confirmado', classe: 'bg-red-100 text-red-800' }
}

function infoDocumento(inscrito: any) {
  const mapa = inscrito.descontoPcd ? documentoPcdInfo : documentoIdosoInfo
  return mapa[inscrito.documentoIdosoStatus || 'PENDENTE']
}

const conferindoDocumento = ref(false)
const motivoRecusaIdoso = ref('')
const mostrarRecusaIdoso = ref(false)

async function onConferirDocumentoIdoso(decisao: 'APROVADO' | 'REJEITADO') {
  if (!atletaSelecionado.value) return
  if (decisao === 'REJEITADO' && !motivoRecusaIdoso.value.trim()) {
    erro.value = 'Informe o motivo da recusa: ele vai no e-mail para o atleta.'
    return
  }
  erro.value = ''
  conferindoDocumento.value = true
  try {
    const atualizado = await conferirDocumentoIdoso(
      atletaSelecionado.value.id,
      decisao,
      decisao === 'REJEITADO' ? motivoRecusaIdoso.value.trim() : undefined
    )
    atletaSelecionado.value = { ...atletaSelecionado.value, ...atualizado }
    mostrarRecusaIdoso.value = false
    motivoRecusaIdoso.value = ''
    sucessoModal.value =
      decisao === 'APROVADO'
        ? 'Idade confirmada.'
        : 'Documento recusado. O comprador recebeu um e-mail com o motivo e seu contato.'
    await carregar()
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    conferindoDocumento.value = false
  }
}

function compradorTitular(inscrito: any) {
  // Veio da planilha de outro site e o atleta ainda nao assumiu pelo CPF.
  if (inscrito.importacao && !inscrito.cliente?.pf) {
    return `Importado – ${inscrito.importacao.siteOrigem}`
  }
  const nomeTitular = inscrito.cliente?.pf?.nomeCompleto || inscrito.cliente?.usuario?.email
  const nomeAtletaAtual = nomeCliente(inscrito)
  if (nomeTitular && nomeTitular !== nomeAtletaAtual) {
    return `Comprado por ${nomeTitular}`
  }
  return null
}

// WhatsApp de quem comprou (celular do cadastro, sem o 55): o organizador fala com o
// comprador para tirar dúvidas ou ajudar quem não conseguiu pagar.
function celularComprador(inscrito: any): string | null {
  const celular = inscrito.cliente?.pf?.celular || inscrito.cliente?.pj?.celularComercial
  return celular?.trim() || null
}

function linkWhatsappComprador(inscrito: any): string | null {
  const digitos = (celularComprador(inscrito) || '').replace(/\D/g, '')
  if (digitos.length < 10) return null
  const numero = digitos.length <= 11 ? `55${digitos}` : digitos

  const comprador = inscrito.cliente?.pf?.nomeCompleto || inscrito.cliente?.pj?.nomeResponsavel || inscrito.cliente?.pj?.razaoSocial || ''
  const primeiroNome = comprador.trim().split(/\s+/)[0] || ''
  const evento = inscrito.categoria?.modalidade?.evento?.nome || 'prova'
  const atleta = nomeCliente(inscrito)
  const saudacao = `Olá${primeiroNome ? `, ${primeiroNome}` : ''}! Aqui é da organização da ${evento}.`
  const mensagem = ['PENDENTE_PAGAMENTO', 'EXPIRADA'].includes(inscrito.status)
    ? `${saudacao} Vi que a inscrição de ${atleta} ainda não teve o pagamento confirmado. Aconteceu algum problema? Posso te ajudar?`
    : `${saudacao} Estou entrando em contato sobre a inscrição de ${atleta}.`

  return `https://wa.me/${numero}?text=${encodeURIComponent(mensagem)}`
}

function formatarData(iso: string) {
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric' })
}
</script>

<template>
  <div class="space-y-6">
    <!-- Cabeçalho Principal -->
    <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
      <div>
        <h1 class="text-2xl font-black uppercase tracking-tight text-primary">Inscritos</h1>
        <p class="mt-1 text-xs text-slate-500">
          Veja os participantes dos seus eventos. Clique em qualquer linha para visualizar e editar dados do atleta.
        </p>
      </div>

      <div class="flex flex-wrap items-center gap-2">
        <button
          type="button"
          :disabled="carregando || eventosDoModal.length === 0"
          class="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-100 transition disabled:opacity-40"
          @click="modalCategoriasAberto = true"
        >
          <ListTree :size="16" /> Ver por Categoria
        </button>
        <button
          type="button"
          :disabled="exportando"
          class="inline-flex items-center gap-2 rounded-xl bg-slate-800 px-4 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-slate-900 transition disabled:opacity-40"
          @click="onExportar('xlsx')"
        >
          <BarChart2 :size="16" /> Exportar em Excel
        </button>
        <button
          type="button"
          :disabled="exportando"
          class="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-100 transition disabled:opacity-40"
          @click="onExportar('pdf')"
        >
          <FileText :size="16" /> Exportar em PDF (A4)
        </button>
        <div class="relative">
          <button
            type="button"
            :disabled="exportando"
            class="inline-flex items-center gap-2 rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-700 shadow-xs hover:bg-slate-100 transition disabled:opacity-40"
            @click="menuCronometragem = !menuCronometragem"
          >
            <Timer :size="16" /> Planilha da Cronometragem
          </button>
          <div
            v-if="menuCronometragem"
            class="absolute right-0 z-20 mt-1 w-44 overflow-hidden rounded-xl border border-slate-200 bg-white shadow-lg"
          >
            <button
              type="button"
              class="block w-full px-4 py-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-100"
              @click="onExportar('cronometragem')"
            >
              Excel (.xlsx)
            </button>
            <button
              type="button"
              class="block w-full px-4 py-2.5 text-left text-xs font-bold text-slate-700 hover:bg-slate-100"
              @click="onExportar('cronometragem-csv')"
            >
              CSV (.csv)
            </button>
          </div>
        </div>
      </div>
    </div>

    <!-- Filtros Rápido -->
    <div class="grid grid-cols-1 gap-3 sm:grid-cols-4">
      <select
        v-model="filtroEvento"
        class="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-800 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
        @change="carregar"
      >
        <option value="">Todos os eventos</option>
        <option v-for="ev in eventos" :key="ev.id" :value="ev.id">
          {{ ev.nome }}
        </option>
      </select>

      <select
        v-model="filtroStatus"
        class="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-800 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
        @change="carregar"
      >
        <option v-for="st in statusOpcoes" :key="st.valor" :value="st.valor">
          {{ st.label }}
        </option>
      </select>

      <select
        v-model="filtroDocumentoIdoso"
        class="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-800 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
        @change="carregar"
      >
        <option value="">Desconto idoso/PCD: todos</option>
        <option value="PENDENTE">Documentos a conferir</option>
        <option value="APROVADO">Documento confirmado</option>
        <option value="REJEITADO">Documento não confirmado</option>
      </select>

      <input
        v-model="filtroBusca"
        type="text"
        placeholder="Buscar por nome, CPF ou nº do peito..."
        class="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-medium text-slate-800 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
        @keyup.enter="carregar"
      />
    </div>

    <p v-if="erro" class="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-bold text-red-700 flex items-center gap-2">
      <AlertTriangle :size="16" class="text-red-600" /> {{ erro }}
    </p>

    <div v-if="carregando" class="py-12 text-center text-xs text-slate-400">
      Carregando inscritos...
    </div>

    <div v-else-if="inscritos.length === 0" class="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center text-xs text-slate-500">
      Nenhum inscrito encontrado com esses filtros.
    </div>

    <div v-else class="overflow-x-auto rounded-2xl border border-slate-200 bg-white shadow-xs">
      <table class="w-full text-left text-xs">
        <thead class="border-b border-slate-200 bg-slate-50 text-[11px] font-bold uppercase tracking-wider text-slate-500">
          <tr>
            <th class="px-4 py-3.5 text-center">Nº Peito</th>
            <th class="px-4 py-3.5">Nome do Atleta</th>
            <th class="px-4 py-3.5">CPF</th>
            <th class="px-4 py-3.5">Evento</th>
            <th class="px-4 py-3.5">Modalidade / Categoria</th>
            <th v-if="mostrarColunaCamisa" class="px-4 py-3.5 text-center">Camisa</th>
            <th class="px-4 py-3.5 text-center">Status</th>
          </tr>
        </thead>
        <tbody class="divide-y divide-slate-100">
          <tr
            v-for="inscrito in inscritos"
            :key="inscrito.id"
            class="cursor-pointer hover:bg-blue-50/60 transition group"
            title="Clique para visualizar e editar os dados do atleta"
            @click="abrirModal360(inscrito)"
          >
            <!-- Coluna Número do Peito -->
            <td class="px-4 py-3.5 text-center font-mono font-black text-slate-900">
              <span v-if="inscrito.numeroPeito" class="rounded-lg bg-slate-900 text-white px-2.5 py-1 text-xs shadow-2xs">
                #{{ inscrito.numeroPeito }}
              </span>
              <span v-else class="text-slate-400 font-normal">—</span>
            </td>

            <td class="px-4 py-3.5 group-hover:text-blue-600 transition">
              <div class="font-bold text-slate-900">{{ nomeCliente(inscrito) }}</div>
              <span v-if="inscrito.equipe" class="text-[10px] font-semibold text-slate-500 block">
                Equipe: {{ inscrito.equipe }}
              </span>
              <span v-if="inscrito.comboItem" class="text-[10px] font-semibold text-slate-500 block">
                Combo: {{ inscrito.comboItem.compra.comboNome }} · {{ inscrito.comboItem.compra.opcaoNome }}
              </span>
              <span v-if="compradorTitular(inscrito)" class="text-[10px] font-semibold text-slate-400 block">
                {{ compradorTitular(inscrito) }}
              </span>
              <span
                v-if="inscrito.documentoIdosoUrl"
                class="mt-1 inline-block rounded-md px-1.5 py-0.5 text-[10px] font-black uppercase"
                :class="infoDocumento(inscrito)?.classe"
                :title="inscrito.descontoPcd ? 'Levou desconto PCD — abra a inscrição para conferir o documento' : 'Levou desconto do idoso — abra a inscrição para conferir o documento'"
              >
                {{ infoDocumento(inscrito)?.texto }}
              </span>
            </td>
            <td class="px-4 py-3.5 text-slate-600 font-mono">{{ documentoCliente(inscrito) }}</td>
            <td class="px-4 py-3.5 font-semibold text-slate-700">{{ inscrito.categoria.modalidade.evento.nome }}</td>
            <td class="px-4 py-3.5 text-slate-600">{{ inscrito.categoria.modalidade.nome }} · {{ inscrito.categoria.nome }}</td>
            <td v-if="mostrarColunaCamisa" class="px-4 py-3.5 text-center font-bold text-slate-700">
              {{ formatarCamisa(inscrito) }}
            </td>
            <td class="px-4 py-3.5 text-center">
              <span
                class="whitespace-nowrap rounded-full px-2.5 py-1 text-[10px] uppercase"
                :class="statusInfo[inscrito.status]?.classe || 'bg-slate-100 text-slate-500'"
              >
                {{ statusInfo[inscrito.status]?.texto || inscrito.status }}
              </span>
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <!-- MODAL DO ATLETA / INSCRIÇÃO -->
    <Teleport to="body">
      <div
        v-if="modalAberto && atletaSelecionado"
        class="fixed inset-0 z-[300] flex items-center justify-center p-3 sm:p-4"
        @keydown.window.escape="modalAberto = false"
      >
        <div class="fixed inset-0 bg-slate-950/75 backdrop-blur-xs" @click="modalAberto = false"></div>

        <div class="relative flex w-full max-w-xl max-h-[90vh] flex-col overflow-hidden rounded-3xl bg-white shadow-2xl z-[301]">
          <!-- Cabeçalho do Modal (Fixo no topo) -->
          <div class="flex items-center justify-between border-b border-slate-100 p-5 sm:p-6 shrink-0 bg-white">
            <div class="flex items-center gap-3 min-w-0">
              <div class="h-10 w-10 shrink-0 rounded-2xl bg-primary/10 text-primary font-black flex items-center justify-center text-lg">
                <Footprints :size="20" />
              </div>
              <div class="min-w-0">
                <h3 class="font-black text-base text-slate-900 truncate">{{ nomeCliente(atletaSelecionado) }}</h3>
                <p class="text-xs text-slate-500 truncate">
                  CPF: {{ documentoCliente(atletaSelecionado) }} · {{ atletaSelecionado.cliente.usuario.email }}
                </p>
                <p v-if="atletaSelecionado.equipe" class="text-xs font-semibold text-slate-600 truncate">
                  Equipe: {{ atletaSelecionado.equipe }}
                </p>
                <span v-if="compradorTitular(atletaSelecionado)" class="block text-orange-600 font-bold text-xs mt-0.5 truncate">
                  <UserRound :size="12" class="inline -mt-0.5" /> {{ compradorTitular(atletaSelecionado) }}
                </span>
                <a
                  v-if="linkWhatsappComprador(atletaSelecionado)"
                  :href="linkWhatsappComprador(atletaSelecionado)!"
                  target="_blank"
                  rel="noopener"
                  class="mt-1.5 inline-flex items-center gap-1.5 rounded-lg bg-[#25D366] px-2.5 py-1 text-xs font-bold text-white hover:brightness-95 transition"
                  title="Abrir conversa no WhatsApp com quem comprou a inscrição"
                >
                  <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
                    <path d="M17.47 14.38c-.3-.15-1.76-.87-2.03-.97-.27-.1-.47-.15-.67.15-.2.3-.77.97-.94 1.17-.17.2-.35.22-.65.07-.3-.15-1.26-.46-2.4-1.48-.89-.79-1.49-1.77-1.66-2.07-.17-.3-.02-.46.13-.61.13-.13.3-.35.45-.52.15-.17.2-.3.3-.5.1-.2.05-.37-.02-.52-.08-.15-.67-1.62-.92-2.22-.24-.58-.49-.5-.67-.51h-.57c-.2 0-.52.07-.79.37-.27.3-1.04 1.02-1.04 2.48 0 1.46 1.07 2.88 1.21 3.07.15.2 2.1 3.2 5.08 4.49.71.31 1.26.49 1.69.63.71.23 1.36.2 1.87.12.57-.08 1.76-.72 2.01-1.41.25-.7.25-1.29.17-1.41-.07-.13-.27-.2-.57-.35zM12.04 21.5h-.01a9.45 9.45 0 0 1-4.82-1.32l-.35-.21-3.58.94.96-3.49-.23-.36a9.43 9.43 0 0 1-1.45-5.03c0-5.22 4.25-9.47 9.48-9.47a9.4 9.4 0 0 1 6.7 2.78 9.4 9.4 0 0 1 2.77 6.7c0 5.22-4.25 9.46-9.47 9.46zm8.06-17.53A11.33 11.33 0 0 0 12.04.63C5.76.63.65 5.74.65 12.02c0 2.01.52 3.97 1.52 5.7L.55 23.63l6.05-1.59a11.37 11.37 0 0 0 5.44 1.39h.01c6.28 0 11.39-5.11 11.39-11.39 0-3.04-1.18-5.9-3.34-8.06z"/>
                  </svg>
                  WhatsApp do comprador · {{ celularComprador(atletaSelecionado) }}
                </a>
              </div>
            </div>
            <button
              type="button"
              class="rounded-xl bg-slate-100 p-2 text-xs font-bold text-slate-500 hover:bg-slate-200 transition inline-flex items-center gap-1 shrink-0 ml-2"
              @click="modalAberto = false"
            >
              <X :size="13" /> Fechar
            </button>
          </div>

          <!-- Conteúdo Rolável -->
          <div class="flex-1 overflow-y-auto p-5 sm:p-6 space-y-5">
            <!-- Alerta de Sucesso -->
            <p v-if="erro" role="alert" class="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-bold text-red-700 flex items-center gap-2">
              <AlertTriangle :size="14" class="text-red-600 shrink-0" /> {{ erro }}
            </p>
            <p v-if="sucessoModal" class="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs font-bold text-emerald-800 flex items-center gap-2">
              <CheckCircle :size="14" class="text-emerald-600 shrink-0" /> {{ sucessoModal }}
            </p>

          <!-- Dados do Evento e Edição -->
          <div class="space-y-4 text-xs">
            <div class="rounded-2xl bg-slate-50 p-4 border border-slate-100 space-y-2">
              <div class="flex justify-between">
                <span class="font-bold text-slate-500">Evento:</span>
                <span class="font-black text-slate-900">{{ atletaSelecionado.categoria.modalidade.evento.nome }}</span>
              </div>
              <div class="flex justify-between">
                <span class="font-bold text-slate-500">Data da Inscrição:</span>
                <span class="text-slate-700">{{ formatarData(atletaSelecionado.dataInscricao) }}</span>
              </div>
            </div>

            <!-- Desconto do idoso: conferencia do documento -->
            <div
              v-if="atletaSelecionado.documentoIdosoUrl"
              class="rounded-2xl border p-4 space-y-3"
              :class="{
                'border-amber-200 bg-amber-50': (atletaSelecionado.documentoIdosoStatus || 'PENDENTE') === 'PENDENTE',
                'border-emerald-200 bg-emerald-50': atletaSelecionado.documentoIdosoStatus === 'APROVADO',
                'border-red-200 bg-red-50': atletaSelecionado.documentoIdosoStatus === 'REJEITADO'
              }"
            >
              <div class="flex items-center justify-between gap-2">
                <p class="font-black text-slate-900 flex items-center gap-1.5">
                  <AlertTriangle :size="14" /> {{ atletaSelecionado.descontoPcd ? 'Desconto PCD' : 'Desconto do idoso' }}
                </p>
                <span
                  class="rounded-md px-2 py-0.5 text-[10px] font-black uppercase"
                  :class="infoDocumento(atletaSelecionado)?.classe"
                >
                  {{ infoDocumento(atletaSelecionado)?.texto }}
                </span>
              </div>

              <p v-if="(atletaSelecionado.documentoIdosoStatus || 'PENDENTE') === 'PENDENTE'" class="text-slate-700">
                <template v-if="atletaSelecionado.descontoPcd">
                  O atleta enviou um laudo ou documento pra comprovar a condição de PCD. Abra o documento e confira.
                </template>
                <template v-else>
                  O atleta enviou um documento com foto pra comprovar 60+ anos. Abra o documento e confira se a data de nascimento bate.
                </template>
              </p>
              <p v-else-if="atletaSelecionado.documentoIdosoStatus === 'REJEITADO'" class="text-red-800">
                <strong>Motivo da recusa:</strong> {{ atletaSelecionado.documentoIdosoMotivo }}<br />
                O comprador recebeu um e-mail com esse motivo e seu contato. Cobrar a diferença ou cancelar a inscrição fica a seu critério.
              </p>
              <p v-else class="text-emerald-800">{{ atletaSelecionado.descontoPcd ? 'Condição de PCD conferida e confirmada.' : 'Idade conferida e confirmada.' }}</p>

              <div class="flex flex-wrap items-center gap-2">
                <a
                  :href="documentoIdosoUrl(atletaSelecionado) || '#'"
                  target="_blank"
                  rel="noopener"
                  class="inline-flex items-center gap-1.5 rounded-lg bg-white border border-slate-300 px-3 py-1.5 font-bold text-slate-800 hover:bg-slate-100"
                >
                  <FileText :size="14" /> Ver documento
                </a>
                <template v-if="atletaSelecionado.documentoIdosoStatus !== 'APROVADO'">
                  <button
                    type="button"
                    :disabled="conferindoDocumento"
                    class="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                    @click="onConferirDocumentoIdoso('APROVADO')"
                  >
                    <CheckCircle :size="14" /> {{ atletaSelecionado.descontoPcd ? 'Confirmar PCD' : 'Confirmar idade' }}
                  </button>
                  <button
                    v-if="atletaSelecionado.documentoIdosoStatus !== 'REJEITADO'"
                    type="button"
                    :disabled="conferindoDocumento"
                    class="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 font-bold text-red-700 hover:bg-red-50 disabled:opacity-50"
                    @click="mostrarRecusaIdoso = !mostrarRecusaIdoso"
                  >
                    <X :size="14" /> Recusar
                  </button>
                </template>
              </div>

              <div v-if="mostrarRecusaIdoso && atletaSelecionado.documentoIdosoStatus !== 'APROVADO'" class="space-y-2">
                <label class="font-black text-slate-700">Motivo da recusa (vai no e-mail pro atleta)</label>
                <textarea
                  v-model="motivoRecusaIdoso"
                  rows="3"
                  :placeholder="atletaSelecionado.descontoPcd ? 'Ex.: O documento enviado não comprova a condição de PCD.' : 'Ex.: A data de nascimento do documento não confere com a informada na inscrição.'"
                  class="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs focus:border-red-400 focus:outline-none focus:ring-2 focus:ring-red-200"
                ></textarea>
                <button
                  type="button"
                  :disabled="conferindoDocumento || !motivoRecusaIdoso.trim()"
                  class="inline-flex items-center gap-1.5 rounded-lg bg-red-600 px-3 py-1.5 font-bold text-white hover:bg-red-700 disabled:opacity-50"
                  @click="onConferirDocumentoIdoso('REJEITADO')"
                >
                  {{ conferindoDocumento ? 'Enviando...' : 'Recusar e avisar o atleta por e-mail' }}
                </button>
              </div>
            </div>

            <!-- Formulário de Edição Completo -->
            <div class="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <!-- Alterar Modalidade & Categoria -->
              <div class="sm:col-span-2">
                <label class="font-black text-slate-700 mb-1 flex items-center gap-1"><Footprints :size="14" /> Alterar Modalidade & Categoria</label>
                <div v-if="carregandoCategorias" class="text-slate-400 text-xs">Carregando modalidades do evento...</div>
                <select
                  v-else
                  v-model="formInscrito.categoriaId"
                  class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                >
                  <option v-for="cat in categoriasDisponiveis" :key="cat.id" :value="cat.id">
                    {{ cat.nomeFormatado }}
                  </option>
                </select>
              </div>

              <!-- Editar Número do Peito -->
              <div>
                <label class="font-black text-slate-700 mb-1 flex items-center gap-1"><Hash :size="14" /> Número do Peito</label>
                <input
                  v-model="formInscrito.numeroPeito"
                  type="text"
                  placeholder="ex: 105"
                  class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs font-mono font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                />
              </div>

              <!-- Editar Tamanho da Camisa -->
              <div v-if="atletaSelecionadoPossuiCamisa">
                <label class="font-black text-slate-700 mb-1 flex items-center gap-1"><Shirt :size="14" /> Tamanho da Camisa</label>
                <select
                  v-model="formInscrito.tamanhoCamisa"
                  class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                >
                  <option value="PP">PP</option>
                  <option value="P">P</option>
                  <option value="M">M</option>
                  <option value="G">G</option>
                  <option value="GG">GG</option>
                  <option value="XGG">XGG</option>
                  <option value="Não informado">Não informado</option>
                </select>
              </div>

              <!-- Modelo da Camisa Escolhido -->
              <div v-if="atletaSelecionadoPossuiCamisa" class="sm:col-span-2 space-y-2">
                <label class="font-black text-slate-700 flex items-center justify-between">
                  <span class="flex items-center gap-1.5">
                    <Shirt :size="14" class="text-orange-500" /> Modelo da Camiseta Escolhido
                  </span>
                  <span v-if="modeloSelecionadoNoModal" class="text-[11px] font-black text-orange-600">
                    {{ modeloSelecionadoNoModal.nome }}
                  </span>
                </label>

                <!-- Se o evento tiver modelos cadastrados, permite visualizar e alterar -->
                <div v-if="modelosDisponiveis.length > 0" class="space-y-2.5">
                  <select
                    v-model="formInscrito.modeloCamisaId"
                    class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                  >
                    <option value="">Selecione o modelo...</option>
                    <option v-for="mod in modelosDisponiveis" :key="mod.id" :value="mod.id">
                      {{ mod.nome }}
                    </option>
                  </select>

                  <!-- Preview do Modelo Selecionado (com Foto, Nome e Descrição) -->
                  <div
                    v-if="modeloSelecionadoNoModal"
                    class="p-3 rounded-xl border border-orange-200 bg-orange-50/50 flex items-center gap-3"
                  >
                    <div
                      v-if="modeloSelecionadoNoModal.fotoFrenteUrl || modeloSelecionadoNoModal.fotoVersoUrl"
                      class="w-14 h-14 rounded-lg bg-white border border-slate-200 overflow-hidden shrink-0 flex items-center justify-center p-0.5 cursor-pointer shadow-2xs hover:scale-105 transition"
                      title="Clique para ampliar"
                      @click="fotoModalAmpliada = urlFoto(modeloSelecionadoNoModal.fotoFrenteUrl || modeloSelecionadoNoModal.fotoVersoUrl, config.public.apiBase as string)"
                    >
                      <img
                        :src="urlFoto(modeloSelecionadoNoModal.fotoFrenteUrl || modeloSelecionadoNoModal.fotoVersoUrl, config.public.apiBase as string)!"
                        :alt="modeloSelecionadoNoModal.nome"
                        class="w-full h-full object-contain"
                      />
                    </div>
                    <div
                      v-else
                      class="w-14 h-14 rounded-lg bg-orange-100/60 border border-orange-200 text-orange-600 shrink-0 flex items-center justify-center"
                    >
                      <Shirt :size="24" />
                    </div>

                    <div class="min-w-0 flex-1">
                      <div class="flex items-center gap-1.5 flex-wrap">
                        <span class="text-xs font-black text-slate-900">{{ modeloSelecionadoNoModal.nome }}</span>
                        <span class="rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-bold text-orange-700">Modelo Selecionado</span>
                      </div>
                      <p v-if="modeloSelecionadoNoModal.descricao" class="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                        {{ modeloSelecionadoNoModal.descricao }}
                      </p>
                    </div>
                  </div>
                </div>

                <!-- Caso o evento tenha modelo único gravado ou padrão -->
                <div v-else class="rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs flex items-center justify-between">
                  <div class="flex items-center gap-2">
                    <Shirt :size="16" class="text-slate-500" />
                    <span class="font-bold text-slate-800">{{ atletaSelecionado.modeloCamisa?.nome || 'Modelo Único / Padrão' }}</span>
                  </div>
                  <span class="text-[11px] text-slate-400">Modelo padrão do evento</span>
                </div>
              </div>

              <!-- Se a prova tem camisa opcional e o atleta escolheu NÃO incluir camisa -->
              <div v-else class="sm:col-span-2 rounded-xl border border-slate-200 bg-slate-50 p-3 text-xs text-slate-500 flex items-center gap-2">
                <Shirt :size="16" class="text-slate-400 shrink-0" />
                <span>Inscrição realizada <strong>sem camiseta oficial</strong> (opção sem camisa ou evento sem camisa).</span>
              </div>

              <!-- Editar Status da Inscrição -->
              <div class="sm:col-span-2">
                <label class="font-black text-slate-700 mb-1 flex items-center gap-1"><CreditCard :size="14" /> Status da Inscrição</label>
                <select
                  v-model="formInscrito.status"
                  class="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-xs font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                >
                  <option value="CONFIRMADA">🟢 Confirmada (Kit Liberado)</option>
                  <option value="PENDENTE_PAGAMENTO">🟡 Pagamento Pendente</option>
                  <option value="CANCELADA">🔴 Cancelada</option>
                  <option value="EXPIRADA">⚪ Expirada</option>
                </select>
                <fieldset v-if="precisaEscolherCombo" class="mt-3 space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-slate-800">
                  <legend class="sr-only">Provas do combo</legend>
                  <p class="font-bold">
                    Esta inscrição faz parte do combo {{ atletaSelecionado?.comboItem?.compra.comboNome }}, junto com
                    {{ outrasDoCombo.map((i) => i.categoria.modalidade.evento.nome).join(', ') }}.
                  </p>
                  <label class="flex items-center gap-2"><input v-model="escolhaCombo" type="radio" value="todas" /> Mudar em todas as provas do combo</label>
                  <label class="flex items-center gap-2"><input v-model="escolhaCombo" type="radio" value="esta" /> Mudar só nesta prova</label>
                  <p v-if="formInscrito.status === 'CANCELADA'" class="text-slate-600">
                    Cancelar aqui libera a vaga, mas não devolve o dinheiro. O reembolso é feito por você no Mercado Pago.
                  </p>
                </fieldset>
              </div>
            </div>
          </div>
        </div>

          <!-- Rodapé de Ações do Modal (Fixo na base) -->
          <div class="flex items-center justify-end gap-3 border-t border-slate-100 p-4 sm:px-6 shrink-0 bg-slate-50">
            <button
              type="button"
              class="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-xs font-bold text-slate-600 hover:bg-slate-100 transition"
              @click="modalAberto = false"
            >
              Cancelar
            </button>
            <button
              type="button"
              :disabled="salvandoModal"
              class="inline-flex items-center justify-center gap-1.5 rounded-xl bg-accent px-5 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-xs hover:brightness-95 transition disabled:opacity-40"
              @click="salvarEdicao360"
            >
              <Save :size="14" /> {{ salvandoModal ? 'Salvando...' : 'Salvar Alterações' }}
            </button>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- MODAL: INSCRITOS AGRUPADOS POR CATEGORIA -->
    <InscritosPorCategoriaModal
      v-if="modalCategoriasAberto"
      :eventos="eventosDoModal"
      :evento-inicial="eventoInicialModal"
      :status-info="statusInfo"
      :nome-cliente="nomeCliente"
      :documento-cliente="documentoCliente"
      :comprador-titular="compradorTitular"
      :formatar-camisa="formatarCamisa"
      :evento-possui-camisa="eventoPossuiCamisa"
      @fechar="modalCategoriasAberto = false"
      @selecionar="abrirAtletaDoModal"
    />

    <!-- MODAL FOTO AMPLIADA -->
    <Teleport to="body">
      <div
        v-if="fotoModalAmpliada"
        class="fixed inset-0 z-[400] flex items-center justify-center p-4 bg-slate-950/80 backdrop-blur-xs"
        @click="fotoModalAmpliada = null"
      >
        <div class="relative max-w-lg w-full bg-white rounded-3xl p-4 shadow-2xl space-y-3" @click.stop>
          <div class="flex items-center justify-between border-b border-slate-100 pb-2">
            <span class="text-xs font-bold text-slate-700">Foto do Modelo</span>
            <button
              type="button"
              class="rounded-xl bg-slate-100 p-1.5 text-xs text-slate-500 hover:bg-slate-200 transition"
              @click="fotoModalAmpliada = null"
            >
              <X :size="14" />
            </button>
          </div>
          <div class="h-80 w-full rounded-2xl overflow-hidden bg-slate-50 flex items-center justify-center">
            <img :src="fotoModalAmpliada" alt="Foto Ampliada" class="max-h-full max-w-full object-contain" />
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>
