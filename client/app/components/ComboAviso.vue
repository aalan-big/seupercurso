<script setup lang="ts">
import { ArrowRight, Layers } from 'lucide-vue-next'
import type { ComboResumo } from '../composables/useCombo'

// Aviso na pagina da prova: ela tambem e vendida junto com outra. Se a consulta
// falhar nao aparece nada, e a pagina segue como sempre.
const props = defineProps<{ eventoId: string }>()

const { listarDoEvento } = useCombo()
const combos = ref<ComboResumo[]>([])

onMounted(async () => {
  try {
    combos.value = await listarDoEvento(props.eventoId)
  } catch {
    combos.value = []
  }
})
</script>

<template>
  <div
    v-for="c in combos"
    :key="c.id"
    class="flex flex-col justify-between gap-3 rounded-3xl border border-orange-200 bg-gradient-to-r from-orange-50 to-amber-50 p-4 shadow-sm sm:flex-row sm:items-center sm:p-5"
  >
    <div class="flex items-center gap-3">
      <div class="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl bg-orange-100 text-orange-600">
        <Layers class="h-5 w-5" />
      </div>
      <div class="min-w-0">
        <p class="break-words text-sm font-black text-slate-900">{{ c.nome }}</p>
        <p class="text-xs text-slate-600">
          {{ c.eventos.map((e) => `${e.nome} (${formatarDataProva(e.dataInicio)})`).join(' + ') }}, com um pagamento só.
          A partir de <strong class="text-slate-900">{{ formatarReais(c.valorApartirDe) }}</strong>.
        </p>
      </div>
    </div>
    <NuxtLink
      :to="`/combos/${c.id}`"
      class="inline-flex shrink-0 items-center justify-center gap-1.5 rounded-xl bg-orange-500 px-4 py-2.5 text-xs font-black uppercase tracking-wider text-white shadow-xs transition hover:bg-orange-600"
    >
      Ver combo <ArrowRight class="h-4 w-4" />
    </NuxtLink>
  </div>
</template>
