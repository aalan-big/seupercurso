<script setup lang="ts">
// Preço em reais com a mesma máscara dos lotes: só números, os dois últimos são
// os centavos. Vazio é null, diferente de 0,00.
const valor = defineModel<number | null>({ required: true })

const texto = computed(() =>
  valor.value === null
    ? ''
    : valor.value.toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
)

async function onInput(e: Event) {
  const input = e.target as HTMLInputElement
  const digitos = input.value.replace(/\D/g, '').slice(0, 7)
  valor.value = digitos ? Number(digitos) / 100 : null
  await nextTick()
  // Tecla que não muda o valor (uma letra) não redesenha o campo sozinha.
  input.value = texto.value
}
</script>

<template>
  <input
    :value="texto"
    type="text"
    inputmode="numeric"
    placeholder="0,00"
    class="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-bold text-slate-900 focus:border-warning focus:outline-none focus:ring-2 focus:ring-warning/30"
    @input="onInput"
  />
</template>
