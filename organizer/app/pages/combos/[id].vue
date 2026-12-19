<script setup lang="ts">
import { AlertTriangle, ArrowLeft, Download, Search } from 'lucide-vue-next'
import type { CompraDeCombo, GrupoDeVenda, PainelDeCombo } from '../../composables/useCombosOrganizador'

// Vendas de um combo: totais, quem comprou e o numero de peito em cada prova.
const comboId = useRoute().params.id as string
const { buscarVendas, exportarVendas } = useCombosOrganizador()

const painel = ref<PainelDeCombo | null>(null)
const carregando = ref(true)
const exportando = ref(false)
const erro = ref('')

async function carregar() {
  erro.value = ''
  carregando.value = true
  try {
    painel.value = await buscarVendas(comboId)
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
}
onMounted(carregar)

const GRUPOS: { valor: GrupoDeVenda; rotulo: string; vazio: string }[] = [
  { valor: 'vendidos', rotulo: 'Vendidos', vazio: 'Nenhum combo vendido ainda.' },
  { valor: 'aguardando', rotulo: 'Aguardando pagamento', vazio: 'Ninguém com pagamento em aberto.' },
  { valor: 'encerrados', rotulo: 'Cancelados ou não pagos', vazio: 'Nenhuma compra cancelada ou não paga.' }
]
const grupo = ref<GrupoDeVenda>('vendidos')
const opcaoId = ref('')
const busca = ref('')

const semAcento = (t: string) => t.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase()

const doGrupo = computed(() => painel.value?.compras.filter((c) => c.grupo === grupo.value) ?? [])
const compras = computed(() => {
  const termo = semAcento(busca.value.trim())
  const digitos = termo.replace(/[.\-\s]/g, '')
  return doGrupo.value.filter(
    (c) =>
      (!opcaoId.value || c.opcaoId === opcaoId.value) &&
      (!termo || semAcento(c.atleta).includes(termo) || (/^\d+$/.test(digitos) && c.cpf.includes(digitos)))
  )
})

async function onExportar() {
  erro.value = ''
  exportando.value = true
  try {
    await exportarVendas(comboId, grupo.value)
  } catch {
    // A resposta vem como arquivo, sem mensagem que de para ler.
    erro.value = 'Não foi possível gerar a planilha. Tente de novo.'
  } finally {
    exportando.value = false
  }
}

const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
const formatarCpf = (cpf: string) => cpf.replace(/^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4')

const PAGAMENTO: Record<CompraDeCombo['pagamento'], { texto: string; classe: string }> = {
  PAGO: { texto: 'Pago', classe: 'bg-emerald-100 text-emerald-800' },
  ESTORNADO: { texto: 'Estornado', classe: 'bg-red-100 text-red-800' },
  AGUARDANDO: { texto: 'Aguardando', classe: 'bg-amber-100 text-amber-900' },
  SEM_PAGAMENTO: { texto: 'Sem pagamento', classe: 'bg-slate-200 text-slate-800' },
  NAO_PAGO: { texto: 'Não pago', classe: 'bg-slate-100 text-slate-700' }
}
const METODO: Record<string, string> = { PIX: 'PIX', CARTAO_CREDITO: 'Cartão', CARTAO_DEBITO: 'Débito', BOLETO: 'Boleto' }
const INSCRICAO: Record<string, string> = { CANCELADA: 'Cancelada', EXPIRADA: 'Expirada', PENDENTE_PAGAMENTO: 'Aguardando' }
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-end justify-between gap-4 border-b border-slate-200 pb-5">
      <div class="min-w-0">
        <NuxtLink to="/combos" class="inline-flex items-center gap-1 text-xs font-bold text-slate-600 hover:text-slate-900">
          <ArrowLeft :size="14" /> Combos
        </NuxtLink>
        <h1 class="mt-1 break-words text-2xl font-black tracking-tight text-primary">
          {{ painel ? painel.combo.nome : 'Vendas do combo' }}
        </h1>
      </div>
      <button
        v-if="painel"
        type="button"
        :disabled="exportando || !doGrupo.length"
        class="inline-flex items-center gap-2 rounded-xl bg-slate-800 px-4 py-2.5 text-xs font-bold text-white transition hover:bg-slate-900 disabled:opacity-40"
        @click="onExportar"
      >
        <Download :size="16" /> {{ exportando ? 'Gerando...' : 'Baixar Excel' }}
      </button>
    </div>

    <p v-if="erro" role="alert" class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
      <AlertTriangle :size="16" class="mt-0.5 shrink-0" /> {{ erro }}
      <button v-if="!painel" type="button" class="font-bold underline" @click="carregar">Tentar de novo</button>
    </p>
    <p v-if="carregando" class="text-sm text-slate-500">Carregando...</p>

    <template v-if="painel">
      <dl class="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <div class="rounded-2xl border border-slate-200 bg-white p-4">
          <dt class="text-xs font-semibold text-slate-600">Combos vendidos</dt>
          <dd class="mt-1 text-2xl font-black text-slate-900">{{ painel.resumo.vendidos }}</dd>
        </div>
        <div class="rounded-2xl border border-slate-200 bg-white p-4">
          <dt class="text-xs font-semibold text-slate-600">Aguardando pagamento</dt>
          <dd class="mt-1 text-2xl font-black text-slate-900">{{ painel.resumo.aguardando }}</dd>
        </div>
        <div class="col-span-2 rounded-2xl border border-slate-200 bg-white p-4">
          <dt class="text-xs font-semibold text-slate-600">Recebido, já sem as taxas</dt>
          <dd class="mt-1 text-2xl font-black text-emerald-700">{{ reais(painel.resumo.recebidoLiquido) }}</dd>
          <dd class="text-xs text-slate-600">
            Os atletas pagaram {{ reais(painel.resumo.recebido) }}. O valor de cada prova está no
            <NuxtLink to="/financeiro" class="font-bold underline">Financeiro</NuxtLink>.
          </dd>
        </div>
      </dl>

      <div class="grid gap-4 lg:grid-cols-2">
        <section class="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 class="text-sm font-black text-slate-900">Por distância</h2>
          <table class="mt-2 w-full text-sm">
            <thead>
              <tr class="border-b border-slate-200 text-xs text-slate-600">
                <th class="py-2 text-left font-semibold">Distância</th>
                <th class="py-2 text-right font-semibold">Vendidos</th>
                <th class="py-2 text-right font-semibold">Aguardando</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="o in painel.opcoes" :key="o.id" class="border-b border-slate-100 last:border-0">
                <td class="py-2 font-bold">{{ o.nome }}</td>
                <td class="py-2 text-right">{{ o.vendidos }}<template v-if="o.quantidade"> de {{ o.quantidade }}</template></td>
                <td class="py-2 text-right">{{ o.aguardando }}</td>
              </tr>
            </tbody>
          </table>
        </section>
        <section class="rounded-2xl border border-slate-200 bg-white p-4">
          <h2 class="text-sm font-black text-slate-900">Atletas do combo em cada prova</h2>
          <table class="mt-2 w-full text-sm">
            <thead>
              <tr class="border-b border-slate-200 text-xs text-slate-600">
                <th class="py-2 text-left font-semibold">Prova</th>
                <th class="py-2 text-right font-semibold">Confirmados</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="e in painel.eventos" :key="e.id" class="border-b border-slate-100 last:border-0">
                <td class="py-2">
                  <span class="font-bold">{{ e.nome }}</span>
                  <span class="ml-1 text-xs text-slate-600">{{ new Date(e.dataInicio).toLocaleDateString('pt-BR', { timeZone: 'UTC' }) }}</span>
                </td>
                <td class="py-2 text-right">{{ e.confirmados }}</td>
              </tr>
            </tbody>
          </table>
        </section>
      </div>

      <section class="space-y-4 rounded-2xl border border-slate-200 bg-white p-4 sm:p-5">
        <div class="flex flex-wrap gap-2" role="group" aria-label="Situação da compra">
          <button
            v-for="g in GRUPOS"
            :key="g.valor"
            type="button"
            :aria-pressed="grupo === g.valor"
            class="rounded-xl border px-3 py-2 text-xs font-bold transition"
            :class="grupo === g.valor ? 'border-slate-800 bg-slate-800 text-white' : 'border-slate-300 text-slate-700 hover:bg-slate-100'"
            @click="grupo = g.valor"
          >
            {{ g.rotulo }} ({{ painel.resumo[g.valor] }})
          </button>
        </div>

        <div class="flex flex-col gap-3 sm:flex-row">
          <label class="relative flex-1">
            <span class="sr-only">Buscar por nome ou CPF</span>
            <Search :size="16" class="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
            <input v-model="busca" type="search" placeholder="Nome ou CPF" class="w-full rounded-xl border border-slate-300 py-2.5 pl-9 pr-3 text-sm focus:border-primary focus:outline-none" />
          </label>
          <select v-model="opcaoId" aria-label="Distância" class="rounded-xl border border-slate-300 px-3 py-2.5 text-sm focus:border-primary focus:outline-none">
            <option value="">Todas as distâncias</option>
            <option v-for="o in painel.opcoes" :key="o.id" :value="o.id">{{ o.nome }}</option>
          </select>
        </div>

        <p v-if="!compras.length" class="py-6 text-center text-sm text-slate-600">
          {{ doGrupo.length ? 'Ninguém encontrado com esse filtro.' : GRUPOS.find((g) => g.valor === grupo)!.vazio }}
        </p>

        <div v-else class="overflow-x-auto">
          <table class="w-full text-left text-sm">
            <thead>
              <tr class="border-b border-slate-200 text-xs text-slate-600">
                <th class="py-2 pr-4 font-semibold">Atleta</th>
                <th class="py-2 pr-4 font-semibold">Distância</th>
                <th v-for="e in painel.eventos" :key="e.id" class="py-2 pr-4 font-semibold">Peito {{ e.nome }}</th>
                <th class="py-2 pr-4 font-semibold">Pagamento</th>
                <th class="py-2 text-right font-semibold">Valor pago</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="c in compras" :key="c.id" class="border-b border-slate-100 align-top last:border-0">
                <td class="min-w-[11rem] py-3 pr-4">
                  <span class="block font-bold text-slate-900">{{ c.atleta }}</span>
                  <span class="whitespace-nowrap text-xs text-slate-600">{{ formatarCpf(c.cpf) }}</span>
                </td>
                <td class="py-3 pr-4">
                  {{ c.opcaoNome }}
                  <span v-if="c.percentualDesconto" class="block whitespace-nowrap text-xs text-slate-600">Desconto de {{ c.percentualDesconto }}%</span>
                </td>
                <td v-for="(e, n) in c.etapas" :key="n" class="min-w-[7rem] py-3 pr-4">
                  <template v-if="e">
                    <span class="block font-bold">{{ e.numeroPeito || 'Sem número' }}</span>
                    <span class="block text-xs text-slate-600">{{ e.categoria }}</span>
                    <span v-if="INSCRICAO[e.status]" class="text-xs font-semibold" :class="e.status === 'PENDENTE_PAGAMENTO' ? 'text-amber-800' : 'text-red-700'">{{ INSCRICAO[e.status] }}</span>
                  </template>
                  <span v-else class="text-xs text-slate-600">Removida</span>
                </td>
                <td class="py-3 pr-4">
                  <span class="whitespace-nowrap rounded-full px-2.5 py-1 text-xs font-bold" :class="PAGAMENTO[c.pagamento].classe">{{ PAGAMENTO[c.pagamento].texto }}</span>
                  <span class="mt-1 block whitespace-nowrap text-xs text-slate-600">
                    {{ c.metodo ? `${METODO[c.metodo] ?? c.metodo}, ` : '' }}{{ formatarDataHoraBrasilia(c.dataPagamento ?? c.data) }}
                  </span>
                </td>
                <td class="whitespace-nowrap py-3 text-right font-semibold">{{ reais(c.valorPago) }}</td>
              </tr>
            </tbody>
          </table>
        </div>
      </section>
    </template>
  </div>
</template>
