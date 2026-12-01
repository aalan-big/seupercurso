<script setup lang="ts">
import { Gift, Plus, Trash2, MonitorPlay, AlertTriangle, CheckCircle, Users } from 'lucide-vue-next'
import type { ListaSorteios, Sorteio } from '../../composables/useSorteiosOrganizador'

const { eventos, fetchMeusEventos } = useEventoOrganizador()
const { listar, criar, remover } = useSorteiosOrganizador()
const { confirmar } = useConfirmacao()

const eventoSelecionadoId = ref('')
const dados = ref<ListaSorteios | null>(null)
const carregandoEventos = ref(true)
const carregando = ref(false)
const salvando = ref(false)
const removendoId = ref<string | null>(null)
const erro = ref('')
const sucesso = ref('')

const novo = reactive({
  brinde: '',
  quantidade: 1,
  modalidadeId: '',
  categoriaId: '',
  excluirGanhadoresAnteriores: true
})

const categoriasDaModalidade = computed(() => {
  if (!dados.value || !novo.modalidadeId) return []
  return dados.value.modalidades.find((m) => m.id === novo.modalidadeId)?.categorias ?? []
})

watch(() => novo.modalidadeId, () => {
  novo.categoriaId = ''
})

onMounted(async () => {
  try {
    await fetchMeusEventos()
    if (eventos.value.length > 0) {
      eventoSelecionadoId.value = eventos.value[0].id
      await carregar()
    }
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregandoEventos.value = false
  }
})

async function carregar() {
  if (!eventoSelecionadoId.value) return
  erro.value = ''
  carregando.value = true
  try {
    dados.value = await listar(eventoSelecionadoId.value)
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
}

async function onTrocarEvento() {
  sucesso.value = ''
  novo.modalidadeId = ''
  novo.categoriaId = ''
  await carregar()
}

async function onCriar() {
  erro.value = ''
  sucesso.value = ''
  if (!novo.brinde.trim()) {
    erro.value = 'Informe o brinde.'
    return
  }
  salvando.value = true
  try {
    dados.value = await criar(eventoSelecionadoId.value, {
      brinde: novo.brinde.trim(),
      quantidade: Number(novo.quantidade) || 1,
      modalidadeId: novo.modalidadeId || undefined,
      categoriaId: novo.categoriaId || undefined,
      excluirGanhadoresAnteriores: novo.excluirGanhadoresAnteriores
    })
    sucesso.value = `Sorteio "${novo.brinde.trim()}" criado. Abra o telão para sortear.`
    novo.brinde = ''
    novo.quantidade = 1
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvando.value = false
  }
}

async function onRemover(s: Sorteio) {
  const ok = await confirmar({
    titulo: 'Remover sorteio',
    mensagem: `Remover o sorteio "${s.brinde}"? Ninguém foi sorteado ainda.`,
    textoConfirmar: 'Remover',
    perigo: true
  })
  if (!ok) return
  erro.value = ''
  sucesso.value = ''
  removendoId.value = s.id
  try {
    dados.value = await remover(eventoSelecionadoId.value, s.id)
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    removendoId.value = null
  }
}

function filtroTexto(s: Sorteio) {
  if (s.categoriaNome) return `${s.modalidadeNome} · ${s.categoriaNome}`
  if (s.modalidadeNome) return s.modalidadeNome
  return 'Todos os confirmados'
}

function linkTelao(s: Sorteio) {
  return `/sorteios/telao?evento=${eventoSelecionadoId.value}&sorteio=${s.id}`
}
</script>

<template>
  <div class="space-y-6">
    <div class="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
      <div>
        <h1 class="text-2xl font-black uppercase tracking-tight text-primary">Sorteio de brindes</h1>
        <p class="mt-1 text-xs text-slate-500">
          Cadastre os brindes e sorteie entre os inscritos confirmados, com tela grande para mostrar o ganhador no evento.
          O ganhador recebe um e-mail avisando.
        </p>
      </div>
    </div>

    <p v-if="carregandoEventos" class="text-xs text-slate-400">Carregando eventos...</p>

    <div v-else-if="eventos.length === 0" class="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center space-y-3">
      <Gift :size="36" class="mx-auto text-slate-400" />
      <p class="font-bold text-sm text-slate-700">Você ainda não possui eventos cadastrados.</p>
    </div>

    <template v-else>
      <div class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs flex flex-wrap items-end justify-between gap-4">
        <div class="w-full sm:w-72">
          <label for="evento-sorteio" class="block text-xs font-bold uppercase tracking-wider text-slate-500 mb-1">Evento</label>
          <select
            id="evento-sorteio"
            v-model="eventoSelecionadoId"
            class="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold text-slate-800 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
            @change="onTrocarEvento"
          >
            <option v-for="evento in eventos" :key="evento.id" :value="evento.id">{{ evento.nome }}</option>
          </select>
        </div>
        <p v-if="dados" class="flex items-center gap-1.5 text-xs font-bold text-slate-600">
          <Users :size="14" /> {{ dados.totalConfirmados }} inscrito(s) confirmado(s)
        </p>
      </div>

      <p v-if="erro" class="rounded-xl border border-red-200 bg-red-50 p-4 text-xs font-bold text-red-700 flex items-center gap-2">
        <AlertTriangle :size="16" class="text-red-600 shrink-0" /> {{ erro }}
      </p>
      <p v-if="sucesso" class="rounded-xl border border-emerald-200 bg-emerald-50 p-4 text-xs font-bold text-emerald-800 flex items-center gap-2">
        <CheckCircle :size="16" class="text-emerald-600 shrink-0" /> {{ sucesso }}
      </p>

      <!-- Novo sorteio -->
      <form v-if="dados" class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-4" @submit.prevent="onCriar">
        <h2 class="text-sm font-black uppercase tracking-wide text-slate-800">Novo brinde</h2>
        <div class="grid grid-cols-1 gap-4 sm:grid-cols-4">
          <div class="sm:col-span-3">
            <label for="brinde" class="block text-xs font-bold text-slate-600 mb-1">Brinde</label>
            <input
              id="brinde"
              v-model="novo.brinde"
              type="text"
              maxlength="80"
              placeholder="Ex.: Tênis de corrida, kit do patrocinador..."
              class="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
            />
          </div>
          <div>
            <label for="quantidade" class="block text-xs font-bold text-slate-600 mb-1">Quantidade</label>
            <input
              id="quantidade"
              v-model.number="novo.quantidade"
              type="number"
              min="1"
              max="500"
              class="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
            />
          </div>
          <div class="sm:col-span-2">
            <label for="modalidade-filtro" class="block text-xs font-bold text-slate-600 mb-1">Quem concorre: modalidade (opcional)</label>
            <select
              id="modalidade-filtro"
              v-model="novo.modalidadeId"
              class="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
            >
              <option value="">Todas as modalidades</option>
              <option v-for="m in dados.modalidades" :key="m.id" :value="m.id">{{ m.nome }}</option>
            </select>
          </div>
          <div class="sm:col-span-2">
            <label for="categoria-filtro" class="block text-xs font-bold text-slate-600 mb-1">Categoria (opcional)</label>
            <select
              id="categoria-filtro"
              v-model="novo.categoriaId"
              :disabled="!novo.modalidadeId"
              class="w-full rounded-xl border border-slate-300 px-4 py-2.5 text-sm focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30 disabled:bg-slate-100 disabled:text-slate-400"
            >
              <option value="">{{ novo.modalidadeId ? 'Todas as categorias' : 'Escolha a modalidade antes' }}</option>
              <option v-for="c in categoriasDaModalidade" :key="c.id" :value="c.id">{{ c.nome }}</option>
            </select>
          </div>
        </div>
        <label class="flex items-start gap-2 text-xs text-slate-600">
          <input v-model="novo.excluirGanhadoresAnteriores" type="checkbox" class="mt-0.5 h-4 w-4 rounded border-slate-300 accent-orange-500" />
          <span>Quem já ganhou outro brinde deste evento <strong>não concorre</strong> neste.</span>
        </label>
        <button
          type="submit"
          :disabled="salvando"
          class="inline-flex items-center gap-2 rounded-xl bg-warning px-5 py-2.5 text-xs font-black uppercase tracking-wider text-primary shadow hover:brightness-95 transition disabled:opacity-50"
        >
          <Plus :size="14" /> {{ salvando ? 'Salvando...' : 'Criar sorteio' }}
        </button>
      </form>

      <!-- Lista -->
      <p v-if="carregando" class="py-8 text-center text-xs text-slate-400">Carregando sorteios...</p>

      <div v-else-if="dados && dados.sorteios.length === 0" class="rounded-3xl border border-dashed border-slate-300 bg-white p-12 text-center space-y-2">
        <Gift :size="36" class="mx-auto text-slate-400" />
        <p class="font-bold text-sm text-slate-700">Nenhum sorteio criado neste evento.</p>
      </div>

      <div v-else-if="dados" class="space-y-4">
        <div
          v-for="s in dados.sorteios"
          :key="s.id"
          class="rounded-2xl border border-slate-200 bg-white p-5 shadow-xs space-y-3"
        >
          <div class="flex flex-wrap items-start justify-between gap-3">
            <div class="min-w-0">
              <h3 class="flex items-center gap-2 text-base font-black text-slate-900">
                <Gift :size="18" class="text-warning shrink-0" /> {{ s.brinde }}
              </h3>
              <p class="mt-0.5 text-xs text-slate-500">
                {{ filtroTexto(s) }} ·
                <strong class="text-slate-700">{{ s.sorteados }} de {{ s.quantidade }}</strong> sorteado(s) ·
                {{ s.participantesDisponiveis }} atleta(s) ainda concorrendo
                <span v-if="s.excluirGanhadoresAnteriores"> · sem quem já ganhou outro brinde</span>
              </p>
            </div>
            <div class="flex items-center gap-2">
              <NuxtLink
                :to="linkTelao(s)"
                target="_blank"
                class="inline-flex items-center gap-2 rounded-xl bg-primary px-4 py-2 text-xs font-bold text-white shadow hover:bg-slate-800 transition"
              >
                <MonitorPlay :size="14" /> Abrir telão
              </NuxtLink>
              <button
                v-if="s.ganhadores.length === 0"
                type="button"
                :disabled="removendoId === s.id"
                class="inline-flex items-center gap-1.5 rounded-xl border border-red-200 px-3 py-2 text-xs font-bold text-red-600 hover:bg-red-50 transition disabled:opacity-50"
                @click="onRemover(s)"
              >
                <Trash2 :size="14" /> Remover
              </button>
            </div>
          </div>

          <ul v-if="s.ganhadores.length" class="divide-y divide-slate-100 rounded-xl border border-slate-100 text-xs">
            <li v-for="g in s.ganhadores" :key="g.id" class="flex flex-wrap items-center justify-between gap-2 px-3 py-2">
              <span :class="g.status === 'AUSENTE' ? 'text-slate-400 line-through' : 'font-bold text-slate-900'">
                {{ g.nome }}
                <span class="font-normal text-slate-500 no-underline">
                  · {{ g.numeroPeito ? `peito ${g.numeroPeito} · ` : '' }}{{ g.modalidade }} · {{ g.categoria }}
                </span>
              </span>
              <span
                class="rounded-full px-2 py-0.5 text-[10px] font-black uppercase"
                :class="g.status === 'AUSENTE' ? 'bg-slate-100 text-slate-500' : 'bg-emerald-100 text-emerald-800'"
              >
                {{ g.status === 'AUSENTE' ? 'Ausente' : 'Ganhador' }}
              </span>
            </li>
          </ul>
        </div>
      </div>
    </template>
  </div>
</template>
