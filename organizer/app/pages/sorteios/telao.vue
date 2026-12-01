<script setup lang="ts">
import { Gift, Maximize, Minimize, ArrowLeft, Shuffle, UserX, AlertTriangle } from 'lucide-vue-next'
import type { GanhadorSorteio, ResultadoSorteio, Sorteio } from '../../composables/useSorteiosOrganizador'

// Tela cheia, sem o menu do painel: e o que vai no telao/projetor do evento.
definePageMeta({ layout: false })

const route = useRoute()
const { token } = useAuth()
const { obter, sortear, ressortear } = useSorteiosOrganizador()
const { confirmar, estado: estadoDialogo } = useConfirmacao()

const eventoId = String(route.query.evento || '')
const sorteioId = String(route.query.sorteio || '')

const nomeEvento = ref('')
const sorteio = ref<Sorteio | null>(null)
const carregando = ref(true)
const erro = ref('')

type Fase = 'pronto' | 'girando' | 'revelado'
const fase = ref<Fase>('pronto')
const nomeGirando = ref('')
const ganhadorAtual = ref<GanhadorSorteio | null>(null)
const confete = ref(false)
const telaCheia = ref(false)

const restantes = computed(() => (sorteio.value ? sorteio.value.quantidade - sorteio.value.sorteados : 0))
const podeSortear = computed(() => fase.value !== 'girando' && restantes.value > 0 && (sorteio.value?.participantesDisponiveis ?? 0) > 0)

const filtro = computed(() => {
  const s = sorteio.value
  if (!s) return ''
  if (s.categoriaNome) return `${s.modalidadeNome} · ${s.categoriaNome}`
  if (s.modalidadeNome) return s.modalidadeNome
  return ''
})

useHead(() => ({ title: sorteio.value ? `Sorteio - ${sorteio.value.brinde}` : 'Sorteio' }))

onMounted(async () => {
  if (!token.value) {
    await navigateTo('/login')
    return
  }
  try {
    const res = await obter(eventoId, sorteioId)
    nomeEvento.value = res.evento.nome
    sorteio.value = res.sorteio
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
  document.addEventListener('keydown', onTecla)
  document.addEventListener('fullscreenchange', onFullscreen)
})

onBeforeUnmount(() => {
  document.removeEventListener('keydown', onTecla)
  document.removeEventListener('fullscreenchange', onFullscreen)
})

function onTecla(e: KeyboardEvent) {
  if (estadoDialogo.value.aberto) return
  if ((e.key === ' ' || e.key === 'Enter') && podeSortear.value) {
    e.preventDefault()
    void onSortear()
  }
}

function onFullscreen() {
  telaCheia.value = !!document.fullscreenElement
}

async function alternarTelaCheia() {
  try {
    if (document.fullscreenElement) await document.exitFullscreen()
    else await document.documentElement.requestFullscreen()
  } catch {
    // Navegador sem suporte: segue na janela normal.
  }
}

const esperar = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** Embaralha os nomes desacelerando e para no ganhador (que ja veio do servidor). */
async function animar(res: ResultadoSorteio) {
  const reduzir = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
  const nomes = res.nomesAnimacao.length ? res.nomesAnimacao : [res.ganhador.nome]
  if (!reduzir) {
    const passos = 32
    for (let i = 0; i < passos; i++) {
      nomeGirando.value = nomes[i % nomes.length]
      // 50ms no comeco, chegando a ~420ms no fim: uns 5 segundos de suspense.
      await esperar(50 + Math.pow(i / passos, 3) * 370)
    }
  }
  ganhadorAtual.value = res.ganhador
  sorteio.value = res.sorteio
  fase.value = 'revelado'
  if (!reduzir) {
    confete.value = false
    await nextTick()
    confete.value = true
    setTimeout(() => (confete.value = false), 6000)
  }
}

async function executar(chamada: () => Promise<ResultadoSorteio>) {
  erro.value = ''
  const faseAnterior = fase.value
  fase.value = 'girando'
  nomeGirando.value = 'Sorteando...'
  try {
    const res = await chamada()
    await animar(res)
  } catch (e) {
    erro.value = extrairErro(e)
    fase.value = faseAnterior
  }
}

async function onSortear() {
  if (!podeSortear.value) return
  await executar(() => sortear(eventoId, sorteioId))
}

async function onAusente(g: GanhadorSorteio) {
  const ok = await confirmar({
    titulo: 'Ganhador ausente',
    mensagem: `Marcar ${g.nome} como ausente e sortear outra pessoa? ${g.nome.split(' ')[0]} vai receber um e-mail avisando que, por não estar presente, foi feito um novo sorteio entre os presentes.`,
    textoConfirmar: 'Sortear outro',
    perigo: true
  })
  if (!ok) return
  await executar(() => ressortear(eventoId, sorteioId, g.id))
}

const CORES = ['#ff7202', '#facc15', '#22c55e', '#38bdf8', '#f472b6', '#ffffff']
const pedacosConfete = Array.from({ length: 70 }, (_, i) => ({
  left: Math.random() * 100,
  delay: Math.random() * 1.2,
  duracao: 2.8 + Math.random() * 2,
  cor: CORES[i % CORES.length],
  giro: Math.random() * 360
}))
</script>

<template>
  <div class="relative flex min-h-screen flex-col overflow-hidden bg-slate-950 text-white select-none">
    <!-- Barra de controle (discreta) -->
    <div class="flex items-center justify-between gap-3 px-5 py-3 text-xs text-slate-400">
      <NuxtLink to="/sorteios" class="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-white/10 hover:text-white transition">
        <ArrowLeft :size="14" /> Voltar
      </NuxtLink>
      <button
        type="button"
        class="inline-flex items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-white/10 hover:text-white transition"
        @click="alternarTelaCheia"
      >
        <component :is="telaCheia ? Minimize : Maximize" :size="14" />
        {{ telaCheia ? 'Sair da tela cheia' : 'Tela cheia' }}
      </button>
    </div>

    <div v-if="carregando" class="flex flex-1 items-center justify-center">
      <span class="h-10 w-10 animate-spin rounded-full border-2 border-slate-700 border-t-warning"></span>
    </div>

    <div v-else-if="!sorteio" class="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
      <AlertTriangle :size="40" class="text-warning" />
      <p class="text-lg font-bold">{{ erro || 'Sorteio não encontrado.' }}</p>
    </div>

    <template v-else>
      <!-- Cabecalho -->
      <header class="px-6 pt-4 text-center">
        <p class="text-sm font-bold uppercase tracking-[0.25em] text-slate-400">{{ nomeEvento }}</p>
        <h1 class="mt-3 flex items-center justify-center gap-3 text-3xl font-black uppercase tracking-tight sm:text-5xl">
          <Gift class="h-9 w-9 shrink-0 text-warning sm:h-12 sm:w-12" /> {{ sorteio.brinde }}
        </h1>
        <p class="mt-2 text-sm font-semibold text-slate-400">
          <span v-if="filtro">{{ filtro }} · </span>
          {{ sorteio.sorteados }} de {{ sorteio.quantidade }} sorteado(s)
        </p>
      </header>

      <!-- Palco -->
      <main class="flex flex-1 flex-col items-center justify-center px-6 py-8 text-center">
        <div v-if="fase === 'pronto'" class="space-y-3">
          <p class="text-2xl font-bold text-slate-300 sm:text-4xl">
            {{ restantes > 0 ? 'Quem será o ganhador?' : 'Todos os brindes foram sorteados!' }}
          </p>
          <p v-if="restantes > 0" class="text-sm text-slate-500">
            {{ sorteio.participantesDisponiveis }} atleta(s) concorrendo
          </p>
        </div>

        <p
          v-else-if="fase === 'girando'"
          class="max-w-5xl break-words text-5xl font-black text-slate-200 sm:text-7xl lg:text-8xl"
          aria-live="off"
        >
          {{ nomeGirando }}
        </p>

        <div v-else-if="ganhadorAtual" class="revelar space-y-4" aria-live="polite">
          <p class="text-lg font-black uppercase tracking-[0.3em] text-warning sm:text-2xl">Ganhador</p>
          <p class="max-w-5xl break-words text-5xl font-black leading-tight sm:text-7xl lg:text-8xl">{{ ganhadorAtual.nome }}</p>
          <p class="text-lg font-semibold text-slate-300 sm:text-2xl">
            <span v-if="ganhadorAtual.numeroPeito">Peito {{ ganhadorAtual.numeroPeito }} · </span>
            {{ ganhadorAtual.modalidade }} · {{ ganhadorAtual.categoria }}
          </p>
        </div>

        <p v-if="erro" class="mt-6 rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-sm font-bold text-red-300">
          {{ erro }}
        </p>

        <!-- Acoes -->
        <div class="mt-10 flex flex-wrap items-center justify-center gap-3">
          <button
            v-if="restantes > 0"
            type="button"
            :disabled="!podeSortear"
            class="inline-flex items-center gap-2 rounded-2xl bg-warning px-8 py-4 text-lg font-black uppercase tracking-wider text-slate-950 shadow-lg shadow-orange-500/20 transition hover:brightness-110 disabled:opacity-40"
            @click="onSortear"
          >
            <Shuffle :size="22" />
            {{ fase === 'girando' ? 'Sorteando...' : sorteio.sorteados === 0 ? 'Sortear' : 'Sortear próximo' }}
          </button>
          <button
            v-if="fase === 'revelado' && ganhadorAtual?.status === 'GANHADOR'"
            type="button"
            class="inline-flex items-center gap-2 rounded-2xl border border-white/20 px-6 py-4 text-sm font-bold text-slate-200 transition hover:bg-white/10"
            @click="onAusente(ganhadorAtual!)"
          >
            <UserX :size="18" /> Ganhador ausente? Sortear outro
          </button>
        </div>
        <p v-if="restantes > 0 && fase !== 'girando'" class="mt-3 text-xs text-slate-600">Atalho: barra de espaço</p>
      </main>

      <!-- Ganhadores deste brinde -->
      <footer v-if="sorteio.ganhadores.length" class="border-t border-white/10 px-6 py-4">
        <ul class="mx-auto flex max-w-5xl flex-wrap justify-center gap-2 text-sm">
          <li
            v-for="g in sorteio.ganhadores"
            :key="g.id"
            class="group flex items-center gap-2 rounded-full px-3 py-1"
            :class="g.status === 'AUSENTE' ? 'bg-white/5 text-slate-500 line-through' : 'bg-white/10 font-bold text-white'"
          >
            {{ g.nome }}
            <button
              v-if="g.status === 'GANHADOR' && fase !== 'girando'"
              type="button"
              class="rounded-full px-1.5 text-[11px] font-semibold text-slate-400 no-underline hover:bg-white/10 hover:text-white"
              title="Marcar como ausente e sortear outro"
              @click="onAusente(g)"
            >
              ausente?
            </button>
          </li>
        </ul>
      </footer>
    </template>

    <!-- Confete -->
    <div v-if="confete" class="pointer-events-none fixed inset-0 overflow-hidden" aria-hidden="true">
      <span
        v-for="(p, i) in pedacosConfete"
        :key="i"
        class="confete"
        :style="{
          left: `${p.left}%`,
          background: p.cor,
          animationDelay: `${p.delay}s`,
          animationDuration: `${p.duracao}s`,
          transform: `rotate(${p.giro}deg)`
        }"
      ></span>
    </div>
  </div>
</template>

<style scoped>
.revelar {
  animation: revelar 0.6s cubic-bezier(0.2, 0.9, 0.3, 1.3) both;
}

@keyframes revelar {
  from {
    opacity: 0;
    transform: scale(0.7);
  }
  to {
    opacity: 1;
    transform: scale(1);
  }
}

.confete {
  position: absolute;
  top: -20px;
  width: 10px;
  height: 16px;
  border-radius: 2px;
  animation-name: cair;
  animation-timing-function: linear;
  animation-fill-mode: forwards;
}

@keyframes cair {
  to {
    top: 105vh;
    transform: rotate(720deg) translateX(40px);
  }
}

@media (prefers-reduced-motion: reduce) {
  .revelar,
  .confete {
    animation: none;
  }
}
</style>
