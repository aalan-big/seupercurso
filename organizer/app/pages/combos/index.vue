<script setup lang="ts">
import { AlertTriangle, CheckCircle, Layers, Link2, Plus } from 'lucide-vue-next'
import type { ComboOrganizador, EventoParaCombo, LoteCombo } from '../../composables/useCombosOrganizador'

const { listar, listarEventos, ativar, remover } = useCombosOrganizador()
const { confirmar } = useConfirmacao()

const combos = ref<ComboOrganizador[]>([])
const eventos = ref<EventoParaCombo[]>([])
const liberado = ref(false)
const carregando = ref(true)
const processandoId = ref('')
const erro = ref('')
const sucesso = ref('')
/** null = lista; 'novo' ou o combo em edição = formulário. */
const editando = ref<ComboOrganizador | 'novo' | null>(null)

async function carregar() {
  const [lista, provas] = await Promise.all([listar(), listarEventos()])
  liberado.value = lista.liberado
  combos.value = lista.combos
  eventos.value = provas
}

onMounted(async () => {
  try {
    await carregar()
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
})

function abrir(combo: ComboOrganizador | 'novo') {
  erro.value = ''
  sucesso.value = ''
  editando.value = combo
}

async function executar(id: string, acao: () => Promise<unknown>, mensagem: string) {
  erro.value = ''
  sucesso.value = ''
  processandoId.value = id
  try {
    await acao()
    sucesso.value = mensagem
    await carregar()
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    processandoId.value = ''
  }
}

async function onSalvo() {
  const novo = editando.value === 'novo'
  editando.value = null
  await executar('', async () => {}, novo ? 'Combo salvo, ainda desligado. Confira e clique em Ligar para vender.' : 'Combo atualizado.')
}

async function onAtivar(c: ComboOrganizador) {
  if (c.ativo) {
    const ok = await confirmar({
      titulo: 'Desligar combo',
      mensagem: `Parar de vender "${c.nome}"? Quem já comprou continua inscrito, e as provas seguem à venda separadas.`,
      textoConfirmar: 'Desligar'
    })
    if (!ok) return
  }
  await executar(c.id, () => ativar(c.id, !c.ativo), c.ativo ? 'Combo desligado.' : 'Combo ligado.')
}

async function onRemover(c: ComboOrganizador) {
  const ok = await confirmar({
    titulo: 'Excluir combo',
    mensagem: `Excluir "${c.nome}"? Ele não teve nenhuma compra.`,
    textoConfirmar: 'Excluir',
    perigo: true
  })
  if (ok) await executar(c.id, () => remover(c.id), 'Combo excluído.')
}

const clientBase = useRuntimeConfig().public.clientBase as string

async function onCopiarLink(c: ComboOrganizador) {
  erro.value = ''
  // Sem a variavel no servidor o endereco viria como localhost, e o
  // organizador divulgaria um link que nao abre.
  const local = ['localhost', '127.0.0.1'].includes(window.location.hostname)
  const site = !local && clientBase.includes('localhost') ? 'https://seupercurso.esp.br' : clientBase
  // Sem os tracinhos: com eles o WhatsApp do celular le o id como chave Pix.
  const url = `${site}/combos/${c.id.replace(/-/g, '')}`
  try {
    await navigator.clipboard.writeText(url)
    sucesso.value = `Link copiado: ${url}`
  } catch {
    sucesso.value = `Link do combo: ${url}`
  }
}

function situacao(c: ComboOrganizador) {
  if (!c.ativo) return { texto: 'Desligado', classe: 'bg-slate-100 text-slate-700' }
  return c.problemas.length
    ? { texto: 'Parado', classe: 'bg-red-100 text-red-800' }
    : { texto: 'Ligado', classe: 'bg-emerald-100 text-emerald-800' }
}

const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
// O dia da prova e gravado como meia-noite UTC: em Brasilia sairia o dia anterior.
const dataProva = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' })

function precoTotal(l: LoteCombo, opcao: number) {
  const valores = l.precos[opcao]?.valores
  return valores ? reais(valores.reduce((a, b) => a + b, 0)) : 'Sem preço'
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
      <div>
        <h1 class="text-2xl font-black uppercase tracking-tight text-primary">
          {{ editando === 'novo' ? 'Novo combo' : editando ? 'Editar combo' : 'Combos de inscrições' }}
        </h1>
        <p class="mt-1 text-xs text-slate-500">
          O atleta compra duas ou mais provas suas com um pagamento só. A venda separada de cada prova continua igual.
        </p>
      </div>
      <button
        v-if="liberado && !editando"
        type="button"
        class="inline-flex items-center gap-1 rounded-xl bg-warning px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-primary transition hover:brightness-95"
        @click="abrir('novo')"
      >
        <Plus :size="16" /> Novo combo
      </button>
    </div>

    <p v-if="erro" role="alert" class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
      <AlertTriangle :size="16" class="mt-0.5 shrink-0" /> {{ erro }}
    </p>
    <p v-if="sucesso" role="status" class="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-sm font-semibold text-emerald-800">
      <CheckCircle :size="16" class="shrink-0" /> {{ sucesso }}
    </p>

    <p v-if="carregando" class="text-sm text-slate-500">Carregando...</p>

    <ComboForm
      v-else-if="editando"
      :key="editando === 'novo' ? 'novo' : editando.id"
      :combo="editando === 'novo' ? null : editando"
      :eventos="eventos"
      @salvo="onSalvo"
      @cancelar="editando = null"
    />

    <template v-else>
      <p v-if="!liberado && !erro" class="rounded-2xl border border-slate-200 bg-white p-5 text-sm text-slate-700">
        Os combos não estão liberados para a sua conta. Fale com a equipe do SeuPercurso para ativar.
      </p>

      <div v-else-if="!combos.length && !erro" class="space-y-2 rounded-2xl border border-dashed border-slate-300 bg-white p-10 text-center">
        <Layers :size="32" class="mx-auto text-slate-400" />
        <p class="text-sm font-bold text-slate-700">Nenhum combo cadastrado ainda.</p>
      </div>

      <article v-for="c in combos" :key="c.id" class="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5">
        <div class="flex flex-wrap items-start justify-between gap-3">
          <div class="min-w-0">
            <h2 class="break-words text-lg font-black text-slate-900">{{ c.nome }}</h2>
            <p class="text-xs text-slate-600">
              <template v-for="(e, i) in c.eventos" :key="e.id">{{ i ? ' + ' : '' }}{{ e.nome }} ({{ dataProva(e.dataInicio) }})</template>
            </p>
          </div>
          <span class="rounded-full px-3 py-1 text-xs font-bold" :class="situacao(c).classe">{{ situacao(c).texto }}</span>
        </div>

        <div v-if="c.problemas.length" class="mt-3 rounded-xl border border-amber-300 bg-amber-50 p-3 text-xs text-amber-950">
          <p class="font-bold">{{ c.ativo ? 'Este combo não está vendendo:' : 'Para ligar, falta resolver:' }}</p>
          <ul class="mt-1 list-disc space-y-0.5 pl-4">
            <li v-for="p in c.problemas" :key="p">{{ p }}</li>
          </ul>
        </div>

        <div class="mt-3 overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b border-slate-200 text-xs text-slate-500">
                <th class="py-2 pr-4 font-semibold">Distância</th>
                <th v-for="l in c.lotes" :key="l.id" class="py-2 pr-4 font-semibold">
                  {{ l.nome }}
                  <span class="block whitespace-nowrap font-normal">até {{ formatarDataHoraBrasilia(l.fimVenda) }}</span>
                </th>
                <th class="py-2 pr-4 text-right font-semibold">Pagos</th>
                <th class="py-2 text-right font-semibold">Aguardando</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="(o, i) in c.opcoes" :key="o.id" class="border-b border-slate-100" :class="{ 'text-slate-500': !o.ativo }">
                <td class="py-2 pr-4 font-bold">{{ o.nome }}<span v-if="!o.ativo" class="font-normal"> (fora de venda)</span></td>
                <td v-for="l in c.lotes" :key="l.id" class="whitespace-nowrap py-2 pr-4">{{ precoTotal(l, i) }}</td>
                <td class="py-2 pr-4 text-right">{{ o.vendidos }}<template v-if="o.quantidade"> de {{ o.quantidade }}</template></td>
                <td class="py-2 text-right">{{ o.pendentes }}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div class="mt-4 flex flex-wrap gap-2">
          <NuxtLink
            v-if="c.temCompras"
            :to="`/combos/${c.id}`"
            class="rounded-xl bg-slate-800 px-4 py-2 text-xs font-bold uppercase tracking-wide text-white transition hover:bg-slate-900"
          >
            Ver vendas
          </NuxtLink>
          <button
            type="button"
            :disabled="processandoId === c.id || (!c.ativo && c.problemas.length > 0)"
            class="rounded-xl px-4 py-2 text-xs font-bold uppercase tracking-wide transition disabled:opacity-50"
            :class="c.ativo ? 'border border-slate-300 text-slate-700 hover:bg-slate-100' : 'bg-warning text-primary hover:brightness-95'"
            @click="onAtivar(c)"
          >
            {{ c.ativo ? 'Desligar' : 'Ligar' }}
          </button>
          <button
            v-if="c.ativo"
            type="button"
            class="inline-flex items-center gap-1.5 rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-700 hover:bg-slate-100"
            @click="onCopiarLink(c)"
          >
            <Link2 :size="14" /> Copiar link
          </button>
          <button
            v-if="liberado"
            type="button"
            class="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-700 hover:bg-slate-100"
            @click="abrir(c)"
          >
            Editar
          </button>
          <button
            v-if="!c.temCompras"
            type="button"
            :disabled="processandoId === c.id"
            class="rounded-xl px-4 py-2 text-xs font-bold uppercase tracking-wide text-red-600 hover:bg-red-50 disabled:opacity-50"
            @click="onRemover(c)"
          >
            Excluir
          </button>
        </div>
      </article>
    </template>
  </div>
</template>
