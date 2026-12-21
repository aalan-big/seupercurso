<script setup lang="ts">
import { AlertTriangle, Plus, Trash2 } from 'lucide-vue-next'
import type { ComboOrganizador, DadosCombo, EventoParaCombo } from '../composables/useCombosOrganizador'

const props = defineProps<{ combo: ComboOrganizador | null; eventos: EventoParaCombo[] }>()
const emit = defineEmits<{ salvo: []; cancelar: [] }>()

const { salvar } = useCombosOrganizador()

interface OpcaoForm {
  chave: string
  id?: string
  nome: string
  ativo: boolean
  quantidade: number | ''
  travada: boolean
  /** eventoId -> modalidadeId */
  modalidades: Record<string, string>
}

interface LoteForm {
  chave: string
  id?: string
  nome: string
  quantidade: number | ''
  travado: boolean
  inicio: CampoData
  fim: CampoData
  /** chave da opção -> eventoId -> preço */
  precos: Record<string, Record<string, number | null>>
}

interface CampoData {
  data: string
  hora: string
  /** Como veio do servidor: data que não foi mexida volta idêntica. */
  original?: { iso: string; data: string; hora: string }
}

let contador = 0
const novaChave = () => `novo-${++contador}`

const erro = ref('')
const salvando = ref(false)
const form = reactive({
  nome: props.combo?.nome ?? '',
  descricao: props.combo?.descricao ?? '',
  idoso: props.combo?.descontoIdoso != null,
  descontoIdoso: props.combo?.descontoIdoso ?? 50,
  pcd: props.combo?.descontoPcd != null,
  descontoPcd: props.combo?.descontoPcd ?? 50,
  eventoIds: props.combo?.eventos.map((e) => e.id) ?? ([] as string[]),
  opcoes: [] as OpcaoForm[],
  lotes: [] as LoteForm[]
})

const provasTravadas = computed(() => !!props.combo?.temCompras)

// Prova do combo que já passou ou foi encerrada não vem na lista de escolha, mas
// precisa continuar aparecendo na edição.
const eventosDisponiveis = computed<EventoParaCombo[]>(() => {
  const fora = (props.combo?.eventos ?? []).filter((e) => !props.eventos.some((x) => x.id === e.id))
  return [
    ...props.eventos,
    ...fora.map((e) => {
      const n = props.combo!.eventos.findIndex((x) => x.id === e.id)
      const modalidades = new Map<string, string>()
      for (const o of props.combo!.opcoes) {
        const m = o.modalidades[n]
        if (m) modalidades.set(m.id, m.nome)
      }
      return {
        ...e,
        status: '',
        comissaoPagaPeloAtleta: true,
        modalidades: [...modalidades].map(([id, nome]) => ({ id, nome, precoAvulso: null }))
      }
    })
  ]
})

// Sempre pela data da prova, não pela ordem em que foram marcadas.
const provas = computed(() =>
  eventosDisponiveis.value
    .filter((e) => form.eventoIds.includes(e.id))
    .sort((a, b) => a.dataInicio.localeCompare(b.dataInicio))
)

function campoData(iso: string): CampoData {
  const campos = paraCamposBrasilia(iso)
  return { ...campos, original: { iso, ...campos } }
}

function isoDoCampo(c: CampoData, fim = false) {
  return c.original && c.original.data === c.data && c.original.hora === c.hora
    ? c.original.iso
    : deCamposBrasilia(c.data, c.hora, fim)
}

if (props.combo) {
  const { eventos, opcoes, lotes } = props.combo
  form.opcoes = opcoes.map((o) => ({
    chave: o.id,
    id: o.id,
    nome: o.nome,
    ativo: o.ativo,
    quantidade: o.quantidade ?? '',
    travada: o.temCompras,
    modalidades: Object.fromEntries(eventos.map((e, n) => [e.id, o.modalidades[n]?.id ?? '']))
  }))
  form.lotes = lotes.map((l) => ({
    chave: l.id,
    id: l.id,
    nome: l.nome,
    quantidade: l.quantidade ?? '',
    travado: l.temCompras,
    inicio: campoData(l.inicioVenda),
    fim: campoData(l.fimVenda),
    precos: Object.fromEntries(
      opcoes.map((o, i) => [
        o.id,
        Object.fromEntries(eventos.map((e, n) => [e.id, l.precos[i]?.valores?.[n] ?? null]))
      ])
    )
  }))
} else {
  adicionarLote()
}

// Preenche o que falta para a prova nova aparecer nas distâncias e nos preços.
function completar() {
  for (const opcao of form.opcoes) {
    for (const p of provas.value) {
      opcao.modalidades[p.id] ??= acharDistancia(p, opcao.nome)
    }
  }
  for (const lote of form.lotes) {
    for (const opcao of form.opcoes) {
      const precos = (lote.precos[opcao.chave] ??= {})
      for (const p of provas.value) precos[p.id] ??= null
    }
    if (!lote.fim.data && provas.value[0]) {
      lote.fim.data = diaAnterior(provas.value[0].dataInicio)
    }
  }
}

const normalizar = (s: string) =>
  s.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '')

function acharDistancia(prova: EventoParaCombo, nome: string) {
  return (nome && prova.modalidades.find((m) => normalizar(m.nome) === normalizar(nome))?.id) || ''
}

// Conta no dia gravado (meia-noite UTC): passar por Brasilia voltava dois dias.
function diaAnterior(iso: string) {
  return new Date(new Date(iso).getTime() - 86_400_000).toISOString().slice(0, 10)
}

function onMarcarProva() {
  // Combo novo: já sugere as distâncias que têm o mesmo nome em todas as provas.
  if (provas.value.length >= 2 && form.opcoes.every((o) => !o.id && !o.nome)) {
    const [primeira, ...outras] = provas.value
    const iguais = primeira!.modalidades.filter((m) => outras.every((p) => acharDistancia(p, m.nome)))
    if (iguais.length) {
      form.opcoes = iguais.map((m) => ({
        chave: novaChave(),
        nome: m.nome,
        ativo: true,
        quantidade: '',
        travada: false,
        modalidades: {}
      }))
    }
  }
  completar()
}

function adicionarOpcao() {
  form.opcoes.push({ chave: novaChave(), nome: '', ativo: true, quantidade: '', travada: false, modalidades: {} })
  completar()
}

function adicionarLote() {
  const anterior = form.lotes.at(-1)
  form.lotes.push({
    chave: novaChave(),
    nome: `${form.lotes.length + 1}º lote`,
    quantidade: '',
    travado: false,
    inicio: { data: paraCamposBrasilia(new Date().toISOString()).data, hora: '00:00' },
    fim: { data: '', hora: '23:59' },
    // Parte dos preços do lote anterior, que costuma ser só um aumento.
    precos: anterior ? JSON.parse(JSON.stringify(anterior.precos)) : {}
  })
  completar()
}

function total(lote: LoteForm, opcao: OpcaoForm): number | null {
  const precos = provas.value.map((p) => lote.precos[opcao.chave]?.[p.id] ?? null)
  if (!precos.length || precos.some((v) => v === null)) return null
  return precos.reduce<number>((a, b) => a + Math.round(b! * 100), 0) / 100
}

/** Digitar o total divide em partes iguais, com a sobra de centavos na frente. */
function definirTotal(lote: LoteForm, opcao: OpcaoForm, valor: number | null) {
  const precos = lote.precos[opcao.chave]!
  const n = provas.value.length
  const centavos = Math.round((valor ?? 0) * 100)
  provas.value.forEach((p, i) => {
    precos[p.id] = valor === null ? null : (Math.floor(centavos / n) + (i < centavos % n ? 1 : 0)) / 100
  })
}

function precoAvulso(prova: EventoParaCombo, opcao: OpcaoForm) {
  return prova.modalidades.find((m) => m.id === opcao.modalidades[prova.id])?.precoAvulso ?? null
}

/** Soma dos preços avulsos de hoje; null se alguma prova está sem preço agora. */
function somaAvulsa(opcao: OpcaoForm) {
  const precos = provas.value.map((p) => precoAvulso(p, opcao))
  return precos.every((v) => v !== null) ? precos.reduce<number>((a, b) => a + b!, 0) : null
}

function comparacao(lote: LoteForm, opcao: OpcaoForm) {
  const combo = total(lote, opcao)
  const avulso = somaAvulsa(opcao)
  if (combo === null || avulso === null) return ''
  const diferenca = avulso - combo
  if (diferenca > 0.004) return `Separado custa ${reais(avulso)}: o atleta economiza ${reais(diferenca)}.`
  if (diferenca < -0.004) return `Atenção: separado custa ${reais(avulso)}, mais barato que o combo.`
  return `Mesmo valor de comprar separado (${reais(avulso)}).`
}

const reais = (v: number) => v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
// O dia da prova e gravado como meia-noite UTC: em Brasilia sairia o dia anterior.
const dataProva = (iso: string) => new Date(iso).toLocaleDateString('pt-BR', { timeZone: 'UTC' })

const avisoTaxa = computed(() => {
  const escolhas = new Set(provas.value.map((p) => p.comissaoPagaPeloAtleta))
  if (escolhas.size > 1) {
    return 'Em uma prova a taxa do site é paga pelo atleta e em outra por você. Deixe igual nas provas, no cadastro de cada evento, para poder ligar o combo.'
  }
  return escolhas.has(false)
    ? 'Nestas provas a taxa do site sai do seu valor, como nas inscrições avulsas.'
    : 'Preços sem a taxa do site: ela é somada na hora do pagamento, como nas inscrições avulsas.'
})

function conferir(): string {
  if (!form.nome.trim()) return 'Dê um nome para o combo.'
  if (provas.value.length < 2) return 'Escolha pelo menos duas provas.'
  if (!form.opcoes.length) return 'Cadastre pelo menos uma distância.'
  for (const o of form.opcoes) {
    if (!o.nome.trim()) return 'Dê um nome para cada distância do combo.'
    const falta = provas.value.find((p) => !o.modalidades[p.id])
    if (falta) return `Em "${o.nome}", escolha a distância de "${falta.nome}".`
  }
  if (!form.lotes.length) return 'Cadastre pelo menos um lote com os preços.'
  for (const l of form.lotes) {
    if (!l.nome.trim()) return 'Dê um nome para cada lote.'
    if (!l.inicio.data || !l.fim.data) return `Informe o início e o fim da venda do "${l.nome}".`
    const semPreco = form.opcoes.find((o) => total(l, o) === null)
    if (semPreco) return `Informe o preço de "${semPreco.nome}" em todas as provas no "${l.nome}".`
  }
  return ''
}

// O aviso some assim que a pessoa comeca a corrigir.
watch(form, () => {
  erro.value = ''
})

async function onSalvar() {
  erro.value = conferir()
  if (erro.value) return

  const ids = provas.value.map((p) => p.id)
  const dados: DadosCombo = {
    nome: form.nome.trim(),
    descricao: form.descricao.trim() || null,
    descontoIdoso: form.idoso ? Number(form.descontoIdoso) : null,
    descontoPcd: form.pcd ? Number(form.descontoPcd) : null,
    eventoIds: ids,
    opcoes: form.opcoes.map((o) => ({
      id: o.id,
      nome: o.nome.trim(),
      ativo: o.ativo,
      quantidade: o.quantidade || null,
      modalidadeIds: ids.map((id) => o.modalidades[id]!)
    })),
    lotes: form.lotes.map((l) => ({
      id: l.id,
      nome: l.nome.trim(),
      quantidade: l.quantidade || null,
      inicioVenda: isoDoCampo(l.inicio),
      fimVenda: isoDoCampo(l.fim, true),
      precos: form.opcoes.map((o) => ({ valores: ids.map((id) => l.precos[o.chave]![id]!) }))
    }))
  }

  salvando.value = true
  try {
    await salvar(props.combo?.id ?? null, dados)
    emit('salvo')
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvando.value = false
  }
}

const campo =
  'w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30 disabled:bg-slate-100 disabled:text-slate-500'
const rotulo = 'mb-1 block text-xs font-semibold text-slate-600'
const bloco = 'rounded-2xl border border-slate-200 bg-white p-4 shadow-xs sm:p-5'
const titulo = 'text-sm font-black uppercase tracking-wide text-slate-800'
const botaoExtra =
  'inline-flex items-center gap-1 rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold uppercase tracking-wide text-slate-700 hover:bg-slate-100'
</script>

<template>
  <form class="space-y-5" novalidate @submit.prevent="onSalvar">
    <section :class="bloco" class="space-y-4">
      <div>
        <label for="combo-nome" :class="rotulo">Nome do combo</label>
        <input id="combo-nome" v-model="form.nome" type="text" maxlength="80" placeholder="Ex.: Combo Garapa Trail 2027" :class="campo" />
      </div>
      <div>
        <label for="combo-descricao" :class="rotulo">Descrição para o atleta (opcional)</label>
        <textarea id="combo-descricao" v-model="form.descricao" rows="2" maxlength="1000" :class="campo"></textarea>
      </div>
    </section>

    <section :class="bloco">
      <h2 :class="titulo">1. Provas do combo</h2>
      <p v-if="provasTravadas" class="mt-1 text-xs text-slate-500">
        Este combo já teve compras, então as provas não mudam mais. Para outras provas, crie outro combo.
      </p>
      <p v-else class="mt-1 text-xs text-slate-500">Marque duas ou mais. Só aparecem provas futuras e pagas da sua conta.</p>
      <p v-if="eventosDisponiveis.length < 2" class="mt-3 text-sm font-semibold text-slate-700">
        Você precisa de pelo menos duas provas futuras cadastradas para montar um combo.
      </p>
      <div class="mt-3 grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label
          v-for="e in eventosDisponiveis"
          :key="e.id"
          class="flex items-center gap-3 rounded-xl border p-3 text-sm"
          :class="form.eventoIds.includes(e.id) ? 'border-warning bg-warning/10' : 'border-slate-200'"
        >
          <input v-model="form.eventoIds" type="checkbox" :value="e.id" :disabled="provasTravadas" @change="onMarcarProva" />
          <span class="min-w-0">
            <span class="block font-bold text-slate-800">{{ e.nome }}</span>
            <span class="block text-xs text-slate-500">{{ dataProva(e.dataInicio) }}</span>
          </span>
        </label>
      </div>
    </section>

    <template v-if="provas.length >= 2">
      <section :class="bloco">
        <h2 :class="titulo">2. Distâncias</h2>
        <p class="mt-1 text-xs text-slate-500">
          O atleta escolhe uma destas linhas e corre a distância indicada em cada prova, sem misturar.
        </p>
        <div class="mt-3 space-y-3">
          <div v-for="(o, i) in form.opcoes" :key="o.chave" class="rounded-xl border border-slate-200 p-3">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label :for="`nome-${o.chave}`" :class="rotulo">Nome para o atleta</label>
                <input :id="`nome-${o.chave}`" v-model="o.nome" type="text" maxlength="60" placeholder="Ex.: Curta" :class="campo" />
              </div>
              <div v-for="p in provas" :key="p.id">
                <label :for="`mod-${o.chave}-${p.id}`" :class="rotulo">Distância em {{ p.nome }}</label>
                <select :id="`mod-${o.chave}-${p.id}`" v-model="o.modalidades[p.id]" :disabled="o.travada" :class="campo">
                  <option value="">Escolha</option>
                  <option v-for="m in p.modalidades" :key="m.id" :value="m.id">{{ m.nome }}</option>
                </select>
              </div>
              <div>
                <label :for="`qtd-${o.chave}`" :class="rotulo">Limite de combos (opcional)</label>
                <input :id="`qtd-${o.chave}`" v-model.number="o.quantidade" type="number" min="1" placeholder="Sem limite" :class="campo" />
              </div>
            </div>
            <div class="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs">
              <label class="flex items-center gap-2 font-semibold text-slate-700">
                <input v-model="o.ativo" type="checkbox" /> À venda
              </label>
              <span v-if="o.travada" class="text-slate-500">Já teve compras: a distância não muda e não pode ser removida.</span>
              <button v-else type="button" class="inline-flex items-center gap-1 font-bold text-red-600 hover:underline" @click="form.opcoes.splice(i, 1)">
                <Trash2 :size="14" /> Remover
              </button>
            </div>
          </div>
        </div>
        <button type="button" :class="botaoExtra" class="mt-3" @click="adicionarOpcao"><Plus :size="14" /> Distância</button>
      </section>

      <section v-if="form.opcoes.length" :class="bloco">
        <h2 :class="titulo">3. Lotes e preços</h2>
        <p class="mt-1 text-xs text-slate-500">
          Você pode dar um preço para cada prova, ou digitar só o total do combo, que é dividido em partes iguais.
          O financeiro de cada evento recebe o preço que estiver nele.
        </p>
        <p class="mt-1 text-xs font-semibold text-slate-700">{{ avisoTaxa }}</p>
        <p v-if="form.lotes.length > 1" class="mt-1 text-xs font-semibold text-slate-700">
          Com dois lotes abertos ao mesmo tempo, vende primeiro o que começou antes. O outro entra quando ele esgota ou encerra.
        </p>

        <div class="mt-3 space-y-4">
          <div v-for="(l, i) in form.lotes" :key="l.chave" class="rounded-xl border border-slate-200 p-3">
            <div class="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              <div>
                <label :for="`lote-${l.chave}`" :class="rotulo">Nome do lote</label>
                <input :id="`lote-${l.chave}`" v-model="l.nome" type="text" maxlength="60" :class="campo" />
              </div>
              <div>
                <label :for="`ini-${l.chave}`" :class="rotulo">Início da venda (Brasília)</label>
                <div class="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-1">
                  <input :id="`ini-${l.chave}`" v-model="l.inicio.data" type="date" :class="campo" class="!px-2" />
                  <input v-model="l.inicio.hora" type="time" aria-label="Hora do início" :class="campo" class="!px-2" />
                </div>
              </div>
              <div>
                <label :for="`fim-${l.chave}`" :class="rotulo">Fim da venda (Brasília)</label>
                <div class="grid grid-cols-[minmax(0,1fr)_6.5rem] gap-1">
                  <input :id="`fim-${l.chave}`" v-model="l.fim.data" type="date" :class="campo" class="!px-2" />
                  <input v-model="l.fim.hora" type="time" aria-label="Hora do fim" :class="campo" class="!px-2" />
                </div>
              </div>
              <div>
                <label :for="`lqtd-${l.chave}`" :class="rotulo">Limite do lote (opcional)</label>
                <input :id="`lqtd-${l.chave}`" v-model.number="l.quantidade" type="number" min="1" placeholder="Sem limite" :class="campo" />
              </div>
            </div>

            <div v-for="o in form.opcoes" :key="o.chave" class="mt-3 rounded-lg bg-slate-50 p-3">
              <p class="text-sm font-black text-slate-800">{{ o.nome || 'Distância sem nome' }}</p>
              <div class="mt-2 grid grid-cols-1 items-start gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <div v-for="p in provas" :key="p.id">
                  <label :for="`preco-${l.chave}-${o.chave}-${p.id}`" :class="rotulo">{{ p.nome }} (R$)</label>
                  <CampoPreco :id="`preco-${l.chave}-${o.chave}-${p.id}`" v-model="l.precos[o.chave]![p.id]!" />
                  <p v-if="precoAvulso(p, o) !== null" class="mt-1 text-[11px] text-slate-500">Avulsa hoje: {{ reais(precoAvulso(p, o)!) }}</p>
                </div>
                <div>
                  <label :for="`total-${l.chave}-${o.chave}`" class="mb-1 block text-xs font-black text-slate-800">Total do combo (R$)</label>
                  <CampoPreco
                    :id="`total-${l.chave}-${o.chave}`"
                    :model-value="total(l, o)"
                    class="!border-2 !border-warning"
                    @update:model-value="definirTotal(l, o, $event)"
                  />
                </div>
              </div>
              <p v-if="comparacao(l, o)" class="mt-2 text-xs font-semibold text-slate-700">{{ comparacao(l, o) }}</p>
            </div>

            <div class="mt-3 text-right text-xs">
              <span v-if="l.travado" class="text-slate-500">Já teve compras: não pode ser removido, encerre pela data de fim.</span>
              <button v-else-if="form.lotes.length > 1" type="button" class="inline-flex items-center gap-1 font-bold text-red-600 hover:underline" @click="form.lotes.splice(i, 1)">
                <Trash2 :size="14" /> Remover lote
              </button>
            </div>
          </div>
        </div>
        <button type="button" :class="botaoExtra" class="mt-3" @click="adicionarLote"><Plus :size="14" /> Lote</button>
      </section>

      <section :class="bloco">
        <h2 :class="titulo">4. Desconto de idoso e PCD</h2>
        <p class="mt-1 text-xs text-slate-500">
          Vale sobre o combo inteiro, com um documento só. Aqui não conta o desconto configurado em cada evento.
        </p>
        <div class="mt-3 space-y-3 text-sm">
          <div class="flex flex-wrap items-center gap-3">
            <label class="flex items-center gap-2 font-semibold text-slate-700"><input v-model="form.idoso" type="checkbox" /> Idoso (60 anos ou mais)</label>
            <span v-if="form.idoso" class="flex items-center gap-1">
              <input v-model.number="form.descontoIdoso" type="number" min="1" max="99" aria-label="Desconto do idoso em %" :class="campo" class="!w-20" /> %
            </span>
          </div>
          <div class="flex flex-wrap items-center gap-3">
            <label class="flex items-center gap-2 font-semibold text-slate-700"><input v-model="form.pcd" type="checkbox" /> PCD</label>
            <span v-if="form.pcd" class="flex items-center gap-1">
              <input v-model.number="form.descontoPcd" type="number" min="1" max="99" aria-label="Desconto PCD em %" :class="campo" class="!w-20" /> %
            </span>
          </div>
        </div>
      </section>
    </template>

    <p v-if="erro" role="alert" class="flex items-start gap-2 rounded-xl border border-red-200 bg-red-50 p-4 text-sm font-semibold text-red-700">
      <AlertTriangle :size="16" class="mt-0.5 shrink-0" /> {{ erro }}
    </p>

    <div class="flex flex-wrap gap-2">
      <button
        type="submit"
        :disabled="salvando"
        class="rounded-xl bg-warning px-5 py-2.5 text-sm font-bold uppercase tracking-wide text-primary transition hover:brightness-95 disabled:opacity-50"
      >
        {{ salvando ? 'Salvando...' : 'Salvar combo' }}
      </button>
      <button type="button" class="rounded-xl px-4 py-2.5 text-sm font-bold uppercase tracking-wide text-slate-500 hover:bg-slate-100" @click="emit('cancelar')">
        Cancelar
      </button>
    </div>
  </form>
</template>
