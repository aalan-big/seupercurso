<script setup lang="ts">
import { ArrowLeft, Ban, FileText, CheckCircle, Landmark, Ticket, BriefcaseBusiness, Lock, FileUp, Percent } from 'lucide-vue-next'
import type { EventoAdmin } from '../../composables/useAdminEventos'

const route = useRoute()
const config = useRuntimeConfig()
const { buscar, aprovar, rejeitar, suspender, configurarServidorPublico, bloquearCupom, configurarFuncionarios, configurarImportacaoAtletas, atualizarComissaoEvento } = useAdminEventos()

const evento = ref<EventoAdmin | null>(null)
const carregando = ref(true)
const processando = ref(false)
const liberandoServidor = ref(false)
const erro = ref('')
const sucesso = ref('')

// Um modo por vez: servidor publico (com lista e matricula) ou evento 100%
// gratuito para qualquer pessoa. O limite de vagas vale para o modo escolhido.
type ModoIsencao = 'DESLIGADO' | 'SERVIDOR' | 'GRATUITO'

const formServidor = reactive({
  modo: 'DESLIGADO' as ModoIsencao,
  vagas: ''
})

const opcoesModo: { valor: ModoIsencao; titulo: string; descricao: string }[] = [
  { valor: 'DESLIGADO', titulo: 'Desligado', descricao: 'Evento pago normalmente.' },
  { valor: 'SERVIDOR', titulo: 'Servidor Público', descricao: 'Grátis só para quem está na lista (CPF + matrícula).' },
  { valor: 'GRATUITO', titulo: 'Evento 100% Gratuito', descricao: 'Grátis para qualquer pessoa, sem lista. Inscrição e camisa a R$ 0.' }
]

function vagasDoModo(ev: EventoAdmin, modo: ModoIsencao) {
  const vagas = modo === 'GRATUITO' ? ev.vagasEventoGratuito : ev.vagasServidorPublico
  return vagas ? String(vagas) : ''
}

watch(
  evento,
  (ev) => {
    if (ev) {
      formServidor.modo = ev.eventoGratuito ? 'GRATUITO' : ev.permiteServidorPublico ? 'SERVIDOR' : 'DESLIGADO'
      formServidor.vagas = vagasDoModo(ev, formServidor.modo)
    }
  },
  { immediate: true }
)

function escolherModo(modo: ModoIsencao) {
  formServidor.modo = modo
  if (evento.value) formServidor.vagas = vagasDoModo(evento.value, modo)
}

async function onSalvarServidorPublico() {
  erro.value = ''
  sucesso.value = ''
  liberandoServidor.value = true
  try {
    const vagasNum = formServidor.vagas ? Number(formServidor.vagas) : null
    const modo = formServidor.modo
    evento.value = await configurarServidorPublico(
      route.params.id as string,
      modo === 'SERVIDOR',
      vagasNum,
      modo === 'GRATUITO'
    )
    sucesso.value =
      modo === 'GRATUITO'
        ? 'Evento liberado como 100% gratuito para todos.'
        : modo === 'SERVIDOR'
          ? 'Configuração de Servidor Público liberada para este evento com sucesso!'
          : 'Isenção desativada: o evento volta a ser pago normalmente.'
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    liberandoServidor.value = false
  }
}

// Desconto para funcionarios da empresa organizadora (separado do servidor
// publico). O resumo so vem no detalhe e no salvar deste card; as outras acoes
// devolvem o evento sem ele, entao fica guardado a parte.
const formFuncionarios = reactive({ liberado: false, percentual: '', vagas: '', nomeEmpresa: '' })
const resumoFuncionarios = ref<{ naLista: number; inscritos: number; percentualTravado: boolean } | null>(null)
const salvandoFuncionarios = ref(false)

watch(
  evento,
  (ev) => {
    if (!ev) return
    formFuncionarios.liberado = !!ev.permiteFuncionarios
    formFuncionarios.percentual = ev.percentualFuncionarios ? String(Number(ev.percentualFuncionarios)) : ''
    formFuncionarios.vagas = ev.vagasFuncionarios ? String(ev.vagasFuncionarios) : ''
    formFuncionarios.nomeEmpresa = ev.nomeEmpresaFuncionarios || ''
    if (ev.resumoFuncionarios) resumoFuncionarios.value = ev.resumoFuncionarios
  },
  { immediate: true }
)

async function onSalvarFuncionarios() {
  erro.value = ''
  sucesso.value = ''
  const percentual = formFuncionarios.percentual ? Number(formFuncionarios.percentual) : undefined
  if (percentual !== undefined && (!Number.isFinite(percentual) || percentual < 1 || percentual > 90)) {
    erro.value = 'O percentual de desconto deve ser entre 1% e 90%.'
    return
  }
  if (formFuncionarios.liberado && percentual === undefined) {
    erro.value = 'Informe o percentual de desconto para liberar o recurso.'
    return
  }
  salvandoFuncionarios.value = true
  try {
    evento.value = await configurarFuncionarios(route.params.id as string, {
      liberado: formFuncionarios.liberado,
      // Travado: nao reenvia, para o servidor nao recusar o salvar inteiro
      ...(resumoFuncionarios.value?.percentualTravado ? {} : { percentual }),
      vagas: formFuncionarios.vagas ? Number(formFuncionarios.vagas) : null,
      nomeEmpresa: formFuncionarios.nomeEmpresa.trim() || null
    })
    sucesso.value = formFuncionarios.liberado
      ? 'Desconto para funcionários liberado para este evento.'
      : 'Desconto para funcionários desligado para novas inscrições.'
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvandoFuncionarios.value = false
  }
}

// Importar atletas vendidos em outro site. O total so vem no detalhe e neste
// card; as outras acoes devolvem o evento sem ele, entao fica guardado a parte.
const atletasImportados = ref(0)
const salvandoImportacao = ref(false)

watch(
  evento,
  (ev) => {
    if (ev?.atletasImportados !== undefined) atletasImportados.value = ev.atletasImportados
  },
  { immediate: true }
)

async function alternarImportacao(liberar: boolean) {
  if (!evento.value) return
  const pergunta = liberar
    ? 'Liberar a importação de atletas neste evento? O organizador passa a ver o botão "Importar atletas de outro site".'
    : 'Desligar a importação neste evento? O organizador deixa de ver o botão. Os atletas já importados continuam inscritos.'
  if (!confirm(pergunta)) return
  erro.value = ''
  sucesso.value = ''
  salvandoImportacao.value = true
  try {
    evento.value = await configurarImportacaoAtletas(route.params.id as string, liberar)
    sucesso.value = liberar
      ? 'Importação de atletas liberada para este evento.'
      : 'Importação de atletas desligada para este evento.'
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvandoImportacao.value = false
  }
}

// Comissao so deste evento. Vazio = a do organizador, que vale para todos os
// eventos dele. Vale para as cobrancas novas; o que ja foi pago nao muda.
const comissaoOrganizador = computed(() => Number(evento.value?.organizador?.comissaoPercentual ?? 10))
const comissaoPropria = computed(() =>
  evento.value?.comissaoPercentual === null || evento.value?.comissaoPercentual === undefined
    ? null
    : Number(evento.value.comissaoPercentual)
)
const comissaoValendo = computed(() => comissaoPropria.value ?? comissaoOrganizador.value)
const editandoComissao = ref(false)
const novaComissao = ref(10)
const salvandoComissao = ref(false)

function abrirEdicaoComissao() {
  novaComissao.value = comissaoValendo.value
  editandoComissao.value = true
}

async function salvarComissaoEvento(valor: number | null) {
  if (!evento.value) return
  if (valor !== null && (!Number.isFinite(valor) || valor < 0 || valor > 100)) {
    erro.value = 'A comissão deve ser entre 0% e 100%.'
    return
  }
  const pergunta = valor === null
    ? `Voltar este evento para a comissão do organizador (${comissaoOrganizador.value}%)?`
    : `Mudar a comissão só deste evento para ${valor}%? Vale para os próximos pagamentos; o que já foi pago não muda.`
  if (!confirm(pergunta)) return
  erro.value = ''
  sucesso.value = ''
  salvandoComissao.value = true
  try {
    try {
      evento.value = await atualizarComissaoEvento(route.params.id as string, valor)
    } catch (e) {
      // Evento num combo ligado: o servidor pergunta se leva a mesma comissao
      // para as outras provas, senao o combo para de vender.
      const dados = (e as { data?: { combo?: boolean; message?: string } })?.data
      if (!dados?.combo) throw e
      if (!confirm(dados.message || 'Aplicar a mesma comissão nas outras provas do combo?')) {
        erro.value = 'Nada foi alterado: o evento está num combo ligado e as provas precisam ter a mesma comissão.'
        return
      }
      evento.value = await atualizarComissaoEvento(route.params.id as string, valor, true)
    }
    sucesso.value = valor === null
      ? `Evento voltou para a comissão do organizador (${comissaoOrganizador.value}%).`
      : `Comissão deste evento alterada para ${valor}%.`
    editandoComissao.value = false
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    salvandoComissao.value = false
  }
}

// Bloqueio de cupom: o organizador cria a vontade; aqui a equipe trava um
// cupom especifico (deixa de valer em inscricao nova).
const cupomProcessando = ref<string | null>(null)

async function alternarBloqueioCupom(cupomId: string, bloquear: boolean, codigo: string) {
  if (bloquear && !confirm(`Bloquear o cupom ${codigo}? Ele deixa de valer em inscrições novas; as já pagas não mudam.`)) return
  erro.value = ''
  sucesso.value = ''
  cupomProcessando.value = cupomId
  try {
    evento.value = await bloquearCupom(route.params.id as string, cupomId, bloquear)
    sucesso.value = bloquear ? `Cupom ${codigo} bloqueado.` : `Cupom ${codigo} liberado.`
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    cupomProcessando.value = null
  }
}

const mostrarMotivoRejeicao = ref(false)
const mostrarMotivoSuspensao = ref(false)
const motivo = ref('')

async function carregar() {
  erro.value = ''
  carregando.value = true
  try {
    evento.value = await buscar(route.params.id as string)
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    carregando.value = false
  }
}

onMounted(carregar)

function urlMidia(caminho: string | null) {
  return urlFoto(caminho, config.public.apiBase as string)
}

function formatarData(iso: string) {
  return new Date(iso).toLocaleDateString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', timeZone: 'UTC' })
}

function nomeOrganizador() {
  if (!evento.value) return ''
  const cliente = evento.value.organizador.cliente
  return cliente.pf?.nomeCompleto || cliente.pj?.razaoSocial || cliente.usuario.email
}

async function onAprovar() {
  erro.value = ''
  sucesso.value = ''
  processando.value = true
  try {
    evento.value = await aprovar(route.params.id as string)
    sucesso.value = 'Evento aprovado e publicado no portal com sucesso.'
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    processando.value = false
  }
}

async function confirmarRejeicao() {
  erro.value = ''
  sucesso.value = ''
  processando.value = true
  try {
    evento.value = await rejeitar(route.params.id as string, motivo.value || undefined)
    sucesso.value = 'Evento rejeitado — voltou para rascunho.'
    mostrarMotivoRejeicao.value = false
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    processando.value = false
  }
}

async function confirmarSuspensao() {
  erro.value = ''
  sucesso.value = ''
  processando.value = true
  try {
    evento.value = await suspender(route.params.id as string, motivo.value || undefined)
    sucesso.value = 'Evento BARRADO/SUSPENSO com sucesso. Novas inscrições foram bloqueadas.'
    mostrarMotivoSuspensao.value = false
  } catch (e) {
    erro.value = extrairErro(e)
  } finally {
    processando.value = false
  }
}
</script>

<template>
  <div>
    <NuxtLink to="/eventos" class="inline-flex items-center gap-1 text-sm font-semibold text-secondary hover:underline">
      <ArrowLeft :size="16" /> Voltar
    </NuxtLink>

    <p v-if="erro" class="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm font-bold text-red-700">{{ erro }}</p>
    <p v-if="sucesso" class="mt-4 rounded-lg border border-emerald-300 bg-emerald-50 px-4 py-3 text-sm font-bold text-emerald-800">{{ sucesso }}</p>

    <p v-if="carregando" class="mt-6 text-sm text-slate-500">Carregando...</p>

    <template v-else-if="evento">
      <div class="mt-4 flex flex-wrap items-center justify-between gap-3">
        <h1 class="min-w-0 break-words text-2xl font-extrabold tracking-tight text-primary">{{ evento.nome }}</h1>
        <span
          class="inline-flex shrink-0 items-center gap-1 rounded-full px-3 py-1 text-xs font-black uppercase tracking-wide"
          :class="evento.status === 'SUSPENSO' ? 'bg-red-500 text-white' : 'bg-slate-100 text-slate-600'"
        >
          <Ban v-if="evento.status === 'SUSPENSO'" :size="14" />
          {{ evento.status === 'SUSPENSO' ? 'BARRADO / SUSPENSO' : evento.status }}
        </span>
      </div>
      <p class="text-sm text-slate-500">Organizador: {{ nomeOrganizador() }}</p>

      <p v-if="evento.motivoRejeicao" class="mt-4 rounded-xl border border-red-200 bg-red-50/60 px-4 py-3 text-sm text-red-800">
        <span class="font-bold">Motivo da rejeição/suspensão:</span> {{ evento.motivoRejeicao }}
      </p>

      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 class="text-sm font-bold uppercase tracking-wide text-slate-500">Dados do evento</h2>
        <dl class="mt-3 space-y-2 text-sm">
          <div><dt class="inline font-semibold text-slate-500">Local:</dt> <dd class="inline text-slate-700">{{ evento.local }} — {{ evento.cidade }}/{{ evento.estado }}</dd></div>
          <div><dt class="inline font-semibold text-slate-500">Data:</dt> <dd class="inline text-slate-700">{{ formatarData(evento.dataInicio) }} até {{ formatarData(evento.dataFim) }}</dd></div>
          <div v-if="evento.capacidade"><dt class="inline font-semibold text-slate-500">Capacidade:</dt> <dd class="inline text-slate-700">{{ evento.capacidade }} vagas</dd></div>
          <div v-if="evento.modalidades.length"><dt class="inline font-semibold text-slate-500">Modalidades:</dt> <dd class="inline text-slate-700">{{ evento.modalidades.map((m) => m.distanciaKm ? `${m.nome} (${m.distanciaKm}km)` : m.nome).join(', ') }}</dd></div>
        </dl>
        <p v-if="evento.descricao" class="mt-3 whitespace-pre-line text-sm text-slate-600">{{ evento.descricao }}</p>

        <div v-if="urlMidia(evento.bannerUrl)" class="mt-4">
          <p class="mb-1 text-xs font-semibold uppercase tracking-wide text-slate-500">Banner</p>
          <img :src="urlMidia(evento.bannerUrl)!" alt="Banner do evento" class="max-h-64 rounded-lg border border-slate-200 object-contain" />
        </div>

        <a
          v-if="urlMidia(evento.regulamentoUrl)"
          :href="urlMidia(evento.regulamentoUrl)!"
          target="_blank"
          rel="noopener"
          class="mt-4 inline-flex items-center gap-1 text-sm font-semibold text-secondary hover:underline"
        >
          <FileText :size="16" /> Ver regulamento
        </a>
      </div>

      <!-- Gestão de Servidores Públicos (Isenção Pré-paga pela Prefeitura/Órgão) -->
      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <Landmark :size="24" class="shrink-0 text-slate-600" />
            <div>
              <h2 class="text-sm font-bold uppercase tracking-wide text-slate-800">
                Isenção Pré-paga (Servidor Público ou Evento Gratuito)
              </h2>
              <p class="text-xs text-slate-500 mt-0.5">
                Libere esta opção apenas se o organizador/prefeitura pagou a taxa da plataforma (10% por vaga) antecipadamente por fora.
              </p>
            </div>
          </div>
          <span
            class="self-start sm:self-auto rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider"
            :class="evento.eventoGratuito || evento.permiteServidorPublico ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-slate-100 text-slate-600'"
          >
            {{ evento.eventoGratuito ? 'Gratuito para todos' : evento.permiteServidorPublico ? 'Liberado para o Organizador' : 'Bloqueado' }}
          </span>
        </div>

        <div class="mt-4 border-t border-slate-100 pt-4">
          <label class="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">Tipo de isenção</label>
          <div class="grid grid-cols-1 sm:grid-cols-3 gap-2">
            <button
              v-for="opcao in opcoesModo"
              :key="opcao.valor"
              type="button"
              class="text-left rounded-xl border p-3 transition"
              :class="formServidor.modo === opcao.valor ? 'border-emerald-500 bg-emerald-50 ring-1 ring-emerald-500' : 'border-slate-200 bg-slate-50 hover:border-slate-300'"
              @click="escolherModo(opcao.valor)"
            >
              <span class="flex items-center gap-2">
                <span
                  class="h-4 w-4 shrink-0 rounded-full border-2"
                  :class="formServidor.modo === opcao.valor ? 'border-emerald-600 bg-emerald-600 ring-2 ring-inset ring-white' : 'border-slate-400 bg-white'"
                />
                <span class="text-xs font-bold text-slate-800">{{ opcao.titulo }}</span>
              </span>
              <span class="mt-1 block text-[11px] text-slate-500">{{ opcao.descricao }}</span>
            </button>
          </div>
          <p v-if="evento.eventoGratuito" class="mt-2 text-xs font-semibold text-emerald-700">
            {{ evento.vagasGratuitasUsadas ?? 0 }}
            {{ evento.vagasEventoGratuito ? `de ${evento.vagasEventoGratuito} vagas gratuitas usadas` : 'inscrições gratuitas (sem limite)' }}
          </p>
        </div>

        <div class="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4 items-end">
          <div v-if="formServidor.modo !== 'DESLIGADO'">
            <label class="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">Limite de Vagas Gratuitas (opcional)</label>
            <input
              v-model="formServidor.vagas"
              type="number"
              min="1"
              :placeholder="formServidor.modo === 'GRATUITO' ? 'Ex: 2000 (Vazio = sem limite)' : 'Ex: 500 (Vazio = sem limite)'"
              class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <button
              type="button"
              :disabled="liberandoServidor"
              class="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-black uppercase tracking-wide text-white transition hover:bg-slate-800 disabled:opacity-50"
              @click="onSalvarServidorPublico"
            >
              {{ liberandoServidor ? 'Salvando...' : 'Salvar Configuração' }}
            </button>
          </div>
        </div>
      </div>

      <!-- Desconto para funcionarios da empresa organizadora -->
      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <BriefcaseBusiness :size="24" class="shrink-0 text-slate-600" />
            <div>
              <h2 class="text-sm font-bold uppercase tracking-wide text-slate-800">Desconto para funcionários</h2>
              <p class="text-xs text-slate-500 mt-0.5">
                O organizador sobe a lista de funcionários (matrícula e nome; CPF opcional) e cada um tem o desconto definido aqui.
                A taxa da plataforma é calculada sobre o valor já com desconto. Não soma com cupom nem com desconto de idoso.
              </p>
            </div>
          </div>
          <span
            class="self-start sm:self-auto rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider"
            :class="evento.permiteFuncionarios ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-slate-100 text-slate-600'"
          >
            {{ evento.permiteFuncionarios ? 'Liberado para o Organizador' : 'Bloqueado' }}
          </span>
        </div>

        <div class="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-4 border-t border-slate-100 pt-4">
          <div class="sm:col-span-2">
            <label class="flex items-center gap-2 text-xs font-semibold cursor-pointer bg-slate-50 p-2.5 rounded-xl border border-slate-200 w-fit">
              <input v-model="formFuncionarios.liberado" type="checkbox" class="h-4 w-4 rounded accent-emerald-600" />
              <span class="text-slate-800 font-bold">Liberar desconto para funcionários neste evento</span>
            </label>
          </div>

          <div>
            <label class="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">Nome da empresa (aparece para o atleta)</label>
            <input
              v-model="formFuncionarios.nomeEmpresa"
              type="text"
              maxlength="80"
              placeholder="Ex: Dakota"
              class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div>
            <label class="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">Percentual de desconto (1% a 90%)</label>
            <div class="flex items-center gap-2">
              <input
                v-model="formFuncionarios.percentual"
                type="number"
                min="1"
                max="90"
                step="0.01"
                placeholder="Ex: 50"
                :disabled="resumoFuncionarios?.percentualTravado"
                class="w-28 rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none disabled:bg-slate-100 disabled:text-slate-500"
              />
              <span class="text-xs text-slate-500">%</span>
            </div>
            <p v-if="resumoFuncionarios?.percentualTravado" class="mt-1.5 flex items-center gap-1 text-[11px] font-bold text-amber-700">
              <Lock :size="12" /> Travado: já existem {{ resumoFuncionarios.inscritos }} inscrição(ões) com esse desconto.
            </p>
          </div>

          <div>
            <label class="block text-xs font-bold uppercase tracking-wide text-slate-600 mb-1.5">Limite de vagas com desconto (opcional)</label>
            <input
              v-model="formFuncionarios.vagas"
              type="number"
              min="1"
              placeholder="Vazio = sem limite"
              class="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-xs font-semibold focus:border-emerald-600 focus:outline-none"
            />
          </div>

          <div class="flex items-end">
            <button
              type="button"
              :disabled="salvandoFuncionarios"
              class="w-full rounded-xl bg-slate-900 px-4 py-2.5 text-xs font-black uppercase tracking-wide text-white transition hover:bg-slate-800 disabled:opacity-50"
              @click="onSalvarFuncionarios"
            >
              {{ salvandoFuncionarios ? 'Salvando...' : 'Salvar Configuração' }}
            </button>
          </div>
        </div>

        <p v-if="resumoFuncionarios" class="mt-4 border-t border-slate-100 pt-3 text-xs font-semibold text-slate-500">
          Na lista do organizador: <span class="text-slate-900">{{ resumoFuncionarios.naLista }}</span> ·
          Inscritos com desconto: <span class="text-slate-900">{{ resumoFuncionarios.inscritos }}</span>
        </p>
      </div>

      <!-- Comissao so deste evento: so o admin muda -->
      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex items-start gap-3">
          <Percent :size="24" class="shrink-0 text-slate-600" />
          <div class="min-w-0 flex-1">
            <h2 class="text-sm font-bold uppercase tracking-wide text-slate-800">Comissão da plataforma neste evento</h2>
            <p class="text-xs text-slate-500 mt-0.5">
              Muda só este evento; os outros eventos do organizador continuam com a comissão dele
              ({{ comissaoOrganizador }}%). Vale para os próximos pagamentos: o que já foi pago não muda.
            </p>

            <div v-if="!editandoComissao" class="mt-3 flex flex-wrap items-center gap-3">
              <span class="text-xl font-black text-slate-900">{{ comissaoValendo }}%</span>
              <span
                class="rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider"
                :class="comissaoPropria === null ? 'bg-slate-100 text-slate-600' : 'bg-amber-100 text-amber-800 border border-amber-300'"
              >
                {{ comissaoPropria === null ? 'A do organizador' : 'Só deste evento' }}
              </span>
              <button
                type="button"
                class="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-slate-600 transition hover:bg-slate-100"
                @click="abrirEdicaoComissao"
              >
                Alterar
              </button>
              <button
                v-if="comissaoPropria !== null"
                type="button"
                :disabled="salvandoComissao"
                class="rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                @click="salvarComissaoEvento(null)"
              >
                Voltar para a do organizador
              </button>
            </div>

            <div v-else class="mt-3 flex flex-wrap items-center gap-2">
              <div class="relative">
                <input
                  v-model.number="novaComissao"
                  type="number"
                  min="0"
                  max="100"
                  step="0.5"
                  class="w-28 rounded-lg border border-slate-300 py-1.5 pl-3 pr-7 text-sm font-bold focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
                />
                <span class="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">%</span>
              </div>
              <button
                type="button"
                :disabled="salvandoComissao"
                class="rounded-lg bg-accent px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-white transition hover:brightness-95 disabled:opacity-50"
                @click="salvarComissaoEvento(novaComissao)"
              >
                {{ salvandoComissao ? 'Salvando...' : 'Salvar' }}
              </button>
              <button
                type="button"
                class="rounded-lg px-3 py-1.5 text-xs font-bold uppercase tracking-wide text-slate-500 hover:bg-slate-100"
                @click="editandoComissao = false"
              >
                Cancelar
              </button>
            </div>
          </div>
        </div>
      </div>

      <!-- Importar atletas vendidos em outro site: so o admin libera -->
      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div class="flex items-start gap-3">
            <FileUp :size="24" class="shrink-0 text-slate-600" />
            <div>
              <h2 class="text-sm font-bold uppercase tracking-wide text-slate-800">Importar atletas de outro site</h2>
              <p class="text-xs text-slate-500 mt-0.5">
                O organizador envia a planilha dos atletas que comprou em outro site e eles entram na lista de inscritos
                (kit, nº de peito, chip, resultado). Não passa por pagamento nem cobra taxa. Ocupam vaga do evento.
              </p>
            </div>
          </div>
          <span
            class="self-start sm:self-auto rounded-full px-3 py-1 text-[11px] font-black uppercase tracking-wider"
            :class="evento.importacaoLiberada ? 'bg-emerald-100 text-emerald-800 border border-emerald-300' : 'bg-slate-100 text-slate-600'"
          >
            {{ evento.importacaoLiberada ? 'Liberado para o Organizador' : 'Bloqueado' }}
          </span>
        </div>

        <div class="mt-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-t border-slate-100 pt-4">
          <p class="text-xs font-semibold text-slate-500">
            Atletas importados neste evento: <span class="text-slate-900">{{ atletasImportados }}</span>
          </p>
          <button
            type="button"
            :disabled="salvandoImportacao"
            class="rounded-xl px-4 py-2.5 text-xs font-black uppercase tracking-wide transition disabled:opacity-50"
            :class="evento.importacaoLiberada
              ? 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
              : 'bg-slate-900 text-white hover:bg-slate-800'"
            @click="alternarImportacao(!evento.importacaoLiberada)"
          >
            {{ salvandoImportacao ? 'Salvando...' : evento.importacaoLiberada ? 'Desligar importação' : 'Liberar importação' }}
          </button>
        </div>
      </div>

      <!-- Cupons do evento: o organizador cria a vontade, a equipe pode bloquear -->
      <div class="mt-6 rounded-2xl border border-slate-200 bg-white p-5 shadow-sm">
        <div class="flex items-start gap-3">
          <Ticket :size="24" class="shrink-0 text-slate-600" />
          <div class="min-w-0 flex-1">
            <h2 class="text-sm font-bold uppercase tracking-wide text-slate-800">Cupons de desconto</h2>
            <p class="mt-0.5 text-xs text-slate-500">
              O organizador cria cupons à vontade. Bloqueie um cupom se precisar: ele deixa de valer em inscrições
              novas, as já pagas não mudam, e o organizador não consegue remover nem liberar.
            </p>
            <p class="mt-1 text-xs text-slate-500">
              A taxa do site é cobrada sobre o valor com desconto do cupom. Num cupom de 100%, a inscrição sai de graça e sem taxa.
            </p>

            <div class="mt-4 border-t border-slate-100 pt-3">
              <p class="text-xs font-semibold text-slate-500">
                Cupons criados: <span class="text-slate-900">{{ evento._count?.cupons ?? 0 }}</span>
              </p>
              <ul v-if="evento.cupons?.length" class="mt-2 divide-y divide-slate-100 text-xs">
                <li v-for="cupom in evento.cupons" :key="cupom.id" class="flex flex-wrap items-center justify-between gap-2 py-2">
                  <span class="font-mono font-bold text-slate-900">{{ cupom.codigo }}</span>
                  <span class="flex flex-wrap items-center gap-3 text-slate-600">
                    <span>
                      {{ Number(cupom.percentualDesconto) }}% ·
                      {{ cupom._count.inscricoes }} {{ cupom.quantidadeMaxima ? `de ${cupom.quantidadeMaxima}` : '(sem limite)' }} usos pagos
                    </span>
                    <span v-if="!cupom.ativo" class="font-bold text-red-600">bloqueado</span>
                    <button
                      type="button"
                      :disabled="cupomProcessando === cupom.id"
                      class="rounded-lg px-3 py-1 font-bold uppercase tracking-wide transition disabled:opacity-50"
                      :class="cupom.ativo ? 'bg-red-50 text-red-700 hover:bg-red-100' : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'"
                      @click="alternarBloqueioCupom(cupom.id, cupom.ativo, cupom.codigo)"
                    >
                      {{ cupomProcessando === cupom.id ? '...' : cupom.ativo ? 'Bloquear' : 'Desbloquear' }}
                    </button>
                  </span>
                </li>
              </ul>
            </div>
          </div>
        </div>
      </div>

      <!-- Ações do Administrador Master -->
      <div class="mt-6 flex flex-wrap gap-3">
        <button
          v-if="evento.status !== 'PUBLICADO'"
          type="button"
          :disabled="processando"
          class="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2.5 text-xs font-black uppercase tracking-wide text-white transition hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
          @click="onAprovar"
        >
          <CheckCircle :size="16" /> {{ evento.status === 'SUSPENSO' ? 'Desbloquear & Publicar' : 'Aprovar & Publicar' }}
        </button>

        <button
          v-if="evento.status !== 'SUSPENSO'"
          type="button"
          :disabled="processando"
          class="inline-flex items-center gap-1.5 rounded-xl bg-red-600 px-4 py-2.5 text-xs font-black uppercase tracking-wide text-white transition hover:bg-red-700 disabled:opacity-50 shadow-xs"
          @click="mostrarMotivoSuspensao = true; mostrarMotivoRejeicao = false; motivo = ''"
        >
          <Ban :size="16" /> Barrar / Suspender Evento
        </button>

        <button
          v-if="evento.status === 'AGUARDANDO_APROVACAO'"
          type="button"
          :disabled="processando"
          class="rounded-xl border border-slate-300 px-4 py-2.5 text-xs font-bold uppercase tracking-wide text-slate-700 transition hover:bg-slate-100 disabled:opacity-50"
          @click="mostrarMotivoRejeicao = true; mostrarMotivoSuspensao = false; motivo = ''"
        >
          Devolver para Rascunho
        </button>
      </div>

      <!-- Modal de Barrar / Suspender -->
      <div v-if="mostrarMotivoSuspensao" class="mt-4 rounded-2xl border border-red-200 bg-red-50/50 p-5 shadow-sm space-y-3">
        <label class="block text-xs font-black uppercase text-red-900">Motivo para Barrar/Suspender este Evento</label>
        <textarea
          v-model="motivo"
          rows="3"
          placeholder="Ex: Divergência na documentação do local / Denúncia de irregularidade..."
          class="w-full rounded-xl border border-red-300 p-3 text-xs focus:border-red-500 focus:outline-none focus:ring-2 focus:ring-red-500/30"
        ></textarea>
        <div class="flex gap-2">
          <button
            type="button"
            :disabled="processando"
            class="rounded-xl bg-red-600 px-4 py-2 text-xs font-black uppercase text-white transition hover:bg-red-700 disabled:opacity-50"
            @click="confirmarSuspensao"
          >
            Confirmar Suspensão
          </button>
          <button
            type="button"
            class="rounded-xl px-4 py-2 text-xs font-bold uppercase text-slate-600 hover:bg-slate-100"
            @click="mostrarMotivoSuspensao = false"
          >
            Cancelar
          </button>
        </div>
      </div>

      <!-- Modal de Devolver para Rascunho -->
      <div v-if="mostrarMotivoRejeicao" class="mt-4 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm space-y-3">
        <label class="block text-xs font-bold uppercase text-slate-700">Motivo da devolução (o organizador visualiza essa mensagem)</label>
        <textarea
          v-model="motivo"
          rows="3"
          class="w-full rounded-xl border border-slate-300 p-3 text-xs focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
        ></textarea>
        <div class="flex gap-2">
          <button
            type="button"
            :disabled="processando"
            class="rounded-xl bg-warning px-4 py-2 text-xs font-black uppercase text-primary transition hover:brightness-95 disabled:opacity-50"
            @click="confirmarRejeicao"
          >
            Confirmar Rejeição
          </button>
          <button
            type="button"
            class="rounded-xl px-4 py-2 text-xs font-bold uppercase text-slate-500 hover:bg-slate-100"
            @click="mostrarMotivoRejeicao = false"
          >
            Cancelar
          </button>
        </div>
      </div>
    </template>
  </div>
</template>
