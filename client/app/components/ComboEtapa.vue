<script setup lang="ts">
import { Calendar, Check, MapPin, Shirt } from 'lucide-vue-next'
import type { AtletaDoCombo, EscolhaDaEtapa, EtapaDoCombo, EventoDoCombo } from '../composables/useCombo'

// Categoria e camiseta de uma das provas do combo. A distancia ja vem da opcao.
const props = defineProps<{
  evento: EventoDoCombo
  etapa: EtapaDoCombo
  atleta: AtletaDoCombo
}>()
const escolha = defineModel<EscolhaDaEtapa>({ required: true })

const apiBase = useRuntimeConfig().public.apiBase as string
const TAMANHOS = ['PP', 'P', 'M', 'G', 'GG', 'XGG']

const categorias = computed(() =>
  props.etapa.categorias.map((c) => ({
    ...c,
    impedimento: impedimentoNaCategoria(c, props.atleta, props.evento.dataInicio)
  }))
)
const comCamisa = computed(
  () => props.evento.possuiCamisa && (!props.evento.camisaOpcional || escolha.value.incluiCamisa)
)

function mudar(novo: Partial<EscolhaDaEtapa>) {
  escolha.value = { ...escolha.value, ...novo }
}

const ativo = 'border-orange-500 bg-orange-50 text-slate-900 shadow-sm'
const inativo = 'border-slate-200 bg-slate-50 text-slate-700 hover:border-slate-300'
</script>

<template>
  <section class="space-y-5 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm sm:p-6">
    <div class="border-b border-slate-100 pb-4">
      <h3 class="break-words text-base font-extrabold text-slate-900">{{ evento.nome }}</h3>
      <p class="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs font-semibold text-slate-500">
        <span class="flex items-center gap-1.5"><Calendar class="h-4 w-4 text-orange-500" /> {{ formatarDataProva(evento.dataInicio) }}</span>
        <span class="flex items-center gap-1.5"><MapPin class="h-4 w-4 text-orange-500" /> {{ evento.cidade }}/{{ evento.estado }}</span>
        <span class="text-orange-600">{{ etapa.modalidade.nome }}</span>
      </p>
    </div>

    <div class="space-y-3">
      <p class="text-xs font-black uppercase tracking-wider text-slate-700">Categoria</p>
      <p v-if="categorias.every((c) => c.impedimento)" class="rounded-xl border border-red-200 bg-red-50 p-3 text-xs font-semibold text-red-700">
        Nenhuma categoria desta prova aceita este atleta, então o combo não pode ser comprado para ele.
      </p>
      <div class="grid gap-3 sm:grid-cols-2">
        <button
          v-for="c in categorias"
          :key="c.id"
          type="button"
          :disabled="!!c.impedimento"
          :aria-pressed="escolha.categoriaId === c.id"
          class="flex items-center justify-between gap-3 rounded-xl border p-4 text-left transition disabled:cursor-not-allowed disabled:border-slate-200 disabled:bg-slate-100"
          :class="escolha.categoriaId === c.id ? ativo : inativo"
          @click="mudar({ categoriaId: c.id })"
        >
          <span>
            <span class="block text-sm font-bold" :class="{ 'text-slate-500': c.impedimento }">{{ c.nome }}</span>
            <span v-if="c.impedimento" class="block text-xs text-slate-500">{{ c.impedimento }}</span>
          </span>
          <Check v-if="escolha.categoriaId === c.id" class="h-5 w-5 shrink-0 text-orange-500" />
        </button>
      </div>
    </div>

    <div v-if="evento.possuiCamisa" class="space-y-3 border-t border-slate-100 pt-4">
      <p class="flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-slate-700">
        <Shirt class="h-4 w-4 text-orange-500" /> Camiseta
      </p>

      <div v-if="evento.camisaOpcional" class="grid gap-3 sm:grid-cols-2">
        <button
          type="button"
          :aria-pressed="!escolha.incluiCamisa"
          class="rounded-xl border p-4 text-left text-sm font-bold transition"
          :class="!escolha.incluiCamisa ? ativo : inativo"
          @click="mudar({ incluiCamisa: false })"
        >
          Sem camiseta
        </button>
        <button
          type="button"
          :aria-pressed="escolha.incluiCamisa"
          class="rounded-xl border p-4 text-left text-sm font-bold transition"
          :class="escolha.incluiCamisa ? ativo : inativo"
          @click="mudar({ incluiCamisa: true })"
        >
          Com camiseta
          <span class="block text-xs font-semibold text-emerald-700">+ {{ formatarReais(Number(evento.valorCamisaOpcional || 0)) }}</span>
        </button>
      </div>

      <template v-if="comCamisa">
        <div v-if="evento.modelosCamisa.length" class="grid gap-3 sm:grid-cols-2">
          <div
            v-for="m in evento.modelosCamisa"
            :key="m.id"
            class="flex items-center gap-3 rounded-xl border p-3"
            :class="escolha.modeloCamisaId === m.id ? ativo : inativo"
          >
            <a
              v-if="m.fotoFrenteUrl || m.fotoVersoUrl"
              :href="urlFoto(m.fotoFrenteUrl || m.fotoVersoUrl, apiBase)!"
              target="_blank"
              rel="noopener"
              class="h-14 w-14 shrink-0 overflow-hidden rounded-lg border border-slate-200 bg-white p-0.5"
            >
              <img :src="urlFoto(m.fotoFrenteUrl || m.fotoVersoUrl, apiBase)!" :alt="`Ver foto de ${m.nome}`" class="h-full w-full object-contain" />
            </a>
            <button type="button" :aria-pressed="escolha.modeloCamisaId === m.id" class="min-w-0 flex-1 text-left" @click="mudar({ modeloCamisaId: m.id })">
              <span class="block text-xs font-extrabold text-slate-900">{{ m.nome }}</span>
              <span v-if="m.descricao" class="line-clamp-2 block text-xs text-slate-500">{{ m.descricao }}</span>
            </button>
            <Check v-if="escolha.modeloCamisaId === m.id" class="h-4 w-4 shrink-0 text-orange-500" />
          </div>
        </div>

        <div class="flex flex-wrap gap-1.5" role="group" aria-label="Tamanho da camiseta">
          <button
            v-for="t in TAMANHOS"
            :key="t"
            type="button"
            :aria-pressed="escolha.tamanhoCamisa === t"
            class="h-11 w-11 rounded-xl border text-xs font-extrabold transition"
            :class="escolha.tamanhoCamisa === t ? 'border-orange-500 bg-orange-500 text-white shadow-sm' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300'"
            @click="mudar({ tamanhoCamisa: t })"
          >
            {{ t }}
          </button>
        </div>
      </template>
    </div>
  </section>
</template>
