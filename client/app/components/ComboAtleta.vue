<script setup lang="ts">
import type { AtletaDoCombo } from '../composables/useCombo'

// Quem vai correr o combo. Emite o atleta so quando os dados estao completos;
// nulo enquanto falta algo, para a pagina saber que ainda nao da para seguir.
const atleta = defineModel<AtletaDoCombo | null>({ required: true })

const { cliente } = useCliente()
const { dependentes } = useDependente()

// Na volta do passo 2 a escolha continua marcada.
const inicial = atleta.value
const tipo = ref<AtletaDoCombo['tipo']>(inicial?.tipo ?? (cliente.value?.pf ? 'EU' : 'MANUAL'))
const dependenteId = ref(inicial?.dependenteId ?? '')
const manual = inicial?.tipo === 'MANUAL' ? inicial : null
const form = reactive({
  nome: manual?.nome ?? '',
  cpf: manual ? comMascara(manual.cpf) : '',
  dataNascimento: manual?.dataNascimento ?? '',
  // Sem sugestao: define quais categorias a pessoa pode escolher.
  genero: (manual?.genero ?? '') as AtletaDoCombo['genero'] | '',
  pcd: manual?.pcd ?? false
})

function comMascara(valor: string) {
  return valor
    .replace(/\D/g, '')
    .slice(0, 11)
    .replace(/(\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d)/, '$1.$2')
    .replace(/(\d{3})(\d{1,2})$/, '$1-$2')
}

function onCpf(e: Event) {
  const campo = e.target as HTMLInputElement
  form.cpf = comMascara(campo.value)
  campo.value = form.cpf
}

const cpfInvalido = computed(() => {
  const digitos = form.cpf.replace(/\D/g, '')
  return digitos.length === 11 && !cpfEhValido(digitos)
})

const escolhido = computed<AtletaDoCombo | null>(() => {
  if (tipo.value === 'MANUAL') {
    const cpf = form.cpf.replace(/\D/g, '')
    const { genero, dataNascimento, pcd } = form
    if (!form.nome.trim() || !dataNascimento || !genero || !cpfEhValido(cpf)) return null
    return { tipo: 'MANUAL', nome: form.nome.trim(), cpf, dataNascimento, genero, pcd }
  }
  const pessoa =
    tipo.value === 'EU' ? cliente.value?.pf : dependentes.value.find((d) => d.id === dependenteId.value)
  if (!pessoa) return null
  return {
    tipo: tipo.value,
    dependenteId: tipo.value === 'DEPENDENTE' ? pessoa.id : undefined,
    nome: pessoa.nomeCompleto,
    cpf: pessoa.cpf ?? '',
    dataNascimento: pessoa.dataNascimento?.split('T')[0] ?? '',
    genero: pessoa.genero,
    pcd: pessoa.pcd || false
  }
})

watch(escolhido, (novo) => (atleta.value = novo), { immediate: true })

const campo =
  'w-full rounded-xl border border-slate-300 bg-slate-50 px-3.5 py-2.5 text-sm text-slate-800 focus:border-orange-500 focus:bg-white focus:outline-none'
</script>

<template>
  <div class="space-y-4">
    <div class="grid gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1 text-xs font-bold sm:grid-cols-3">
      <button
        v-for="[valor, rotulo] in ([['EU', 'Eu vou correr'], ['DEPENDENTE', 'Atleta salvo'], ['MANUAL', 'Outra pessoa']] as const)"
        :key="valor"
        type="button"
        :aria-pressed="tipo === valor"
        class="rounded-lg px-3 py-2.5 transition"
        :class="tipo === valor ? 'bg-orange-500 text-white shadow-sm' : 'text-slate-600 hover:text-slate-900'"
        @click="tipo = valor"
      >
        {{ rotulo }}
      </button>
    </div>

    <template v-if="tipo === 'EU'">
      <p v-if="!cliente?.pf" class="text-sm text-slate-600">
        Falta completar o seu cadastro.
        <NuxtLink to="/perfil" class="font-bold text-orange-600 hover:underline">Completar meu perfil</NuxtLink>
      </p>
    </template>

    <template v-else-if="tipo === 'DEPENDENTE'">
      <p v-if="!dependentes.length" class="text-sm text-slate-600">
        Você ainda não tem atletas salvos. Use "Outra pessoa" para preencher os dados agora.
      </p>
      <label v-else class="block text-xs font-bold text-slate-700">
        Atleta
        <select v-model="dependenteId" :class="campo" class="mt-1 font-normal">
          <option value="" disabled>Escolha</option>
          <option v-for="d in dependentes" :key="d.id" :value="d.id">{{ d.nomeCompleto }}</option>
        </select>
      </label>
    </template>

    <div v-else class="grid gap-3 sm:grid-cols-2">
      <label class="block text-xs font-bold text-slate-700 sm:col-span-2">
        Nome completo
        <input v-model="form.nome" type="text" autocomplete="off" :class="campo" class="mt-1 font-normal" />
      </label>
      <label class="block text-xs font-bold text-slate-700">
        CPF
        <input
          :value="form.cpf"
          type="text"
          inputmode="numeric"
          maxlength="14"
          placeholder="000.000.000-00"
          :class="campo"
          class="mt-1 font-normal"
          @input="onCpf"
        />
        <span v-if="cpfInvalido" class="mt-1 block text-red-600">CPF inválido. Confira os números.</span>
      </label>
      <label class="block text-xs font-bold text-slate-700">
        Data de nascimento
        <input v-model="form.dataNascimento" type="date" :class="campo" class="mt-1 font-normal" />
      </label>
      <label class="block text-xs font-bold text-slate-700">
        Gênero
        <select v-model="form.genero" :class="campo" class="mt-1 font-normal">
          <option value="" disabled>Escolha</option>
          <option value="MASCULINO">Masculino</option>
          <option value="FEMININO">Feminino</option>
          <option value="OUTRO">Outro</option>
        </select>
      </label>
      <label class="flex cursor-pointer items-center gap-2 text-xs font-bold text-slate-700 sm:pt-5">
        <input v-model="form.pcd" type="checkbox" class="rounded border-slate-300 text-orange-600 focus:ring-orange-500" />
        Atleta PCD
      </label>
    </div>

    <div v-if="escolhido && tipo !== 'MANUAL'" class="grid grid-cols-2 gap-2 rounded-xl border border-slate-100 bg-slate-50 p-3 text-xs">
      <p class="col-span-2 font-extrabold text-slate-900">{{ escolhido.nome }}</p>
      <p class="text-slate-500">CPF <strong class="block text-slate-800">{{ comMascara(escolhido.cpf) }}</strong></p>
      <p class="text-slate-500">Nascimento <strong class="block text-slate-800">{{ formatarDataProva(escolhido.dataNascimento) }}</strong></p>
    </div>
  </div>
</template>
