<script setup lang="ts">
const props = defineProps<{ aberto?: boolean }>()
const emit = defineEmits<{ fechar: [] }>()

const { user, logout } = useAuth()
const { organizador } = useOrganizador()

const iniciais = computed(() => (user.value?.email || '?').slice(0, 2).toUpperCase())

async function onLogout() {
  logout()
  await navigateTo('/login')
}

const linkClasse = 'flex items-center gap-2 rounded-lg px-3 py-2 text-slate-600 transition hover:bg-slate-100'
</script>

<template>
  <div
    v-if="props.aberto"
    class="fixed inset-0 z-40 bg-black/40 md:hidden"
    @click="emit('fechar')"
  ></div>

  <aside
    class="fixed inset-y-0 left-0 z-50 flex h-screen w-64 shrink-0 flex-col border-r border-slate-200 bg-white transition-transform duration-200 md:static md:translate-x-0"
    :class="props.aberto ? 'translate-x-0' : '-translate-x-full'"
  >
    <div class="flex items-center justify-between gap-2 border-b border-slate-200 px-6 py-5">
      <div class="leading-tight">
        <img src="/logo-header.png" alt="SeuPercurso" class="h-8 w-auto" />
        <p class="mt-1 text-[11px] font-semibold uppercase tracking-wide text-slate-400">Organizador</p>
      </div>
      <button type="button" class="rounded-lg p-1 text-slate-400 hover:bg-slate-100 md:hidden" @click="emit('fechar')">
        <AppIcon name="close" size="18" />
      </button>
    </div>

    <nav class="flex-1 space-y-1 px-3 py-4 text-sm font-semibold">
      <NuxtLink to="/dashboard" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="dashboard" size="18" class="text-slate-500" /> Dashboard
      </NuxtLink>
      <NuxtLink to="/eventos" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="eventos" size="18" class="text-slate-500" /> Meus eventos
      </NuxtLink>
      <NuxtLink
        v-if="organizador?.combosLiberados"
        to="/combos"
        :class="linkClasse"
        active-class="bg-warning/10 text-primary font-bold"
        @click="emit('fechar')"
      >
        <AppIcon name="combo" size="18" class="text-slate-500" /> Combos
      </NuxtLink>
      <NuxtLink to="/inscritos" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="inscritos" size="18" class="text-slate-500" /> Inscritos
      </NuxtLink>
      <NuxtLink to="/kits" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="kits" size="18" class="text-slate-500" /> Kits
      </NuxtLink>
      <NuxtLink to="/cronometragem" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="cronometragem" size="18" class="text-slate-500" /> Cronometragem
      </NuxtLink>
      <NuxtLink to="/resultados" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="resultados" size="18" class="text-slate-500" /> Resultados
      </NuxtLink>
      <NuxtLink to="/sorteios" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="sorteio" size="18" class="text-slate-500" /> Sorteios
      </NuxtLink>
      <NuxtLink to="/checkin" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="checkin" size="18" class="text-slate-500" /> Check-in
      </NuxtLink>
      <NuxtLink to="/financeiro" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="financeiro" size="18" class="text-slate-500" /> Financeiro
      </NuxtLink>
      <NuxtLink to="/verificacao" :class="linkClasse" active-class="bg-warning/10 text-primary font-bold" @click="emit('fechar')">
        <AppIcon name="verificacao" size="18" class="text-slate-500" /> Verificação (KYC)
      </NuxtLink>
    </nav>


    <div class="border-t border-slate-200 p-4">
      <div class="flex items-center gap-2">
        <span class="flex h-9 w-9 items-center justify-center rounded-full bg-secondary text-xs font-bold text-white">
          {{ iniciais }}
        </span>
        <span class="min-w-0 flex-1 truncate text-sm font-medium text-slate-700">{{ user?.email }}</span>
      </div>
      <button
        class="mt-3 w-full rounded-lg px-3 py-2 text-left text-sm font-semibold text-red-600 hover:bg-red-50"
        @click="onLogout"
      >
        Sair
      </button>
    </div>
  </aside>
</template>
