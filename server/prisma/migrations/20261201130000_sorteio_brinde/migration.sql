-- Sorteio de brinde do organizador. So cria duas tabelas novas e um tipo;
-- nenhuma tabela existente muda.

-- CreateEnum
CREATE TYPE "StatusGanhadorSorteio" AS ENUM ('GANHADOR', 'AUSENTE');

-- CreateTable
CREATE TABLE "Sorteio" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "eventoId" UUID NOT NULL,
    "brinde" TEXT NOT NULL,
    "quantidade" INTEGER NOT NULL DEFAULT 1,
    "modalidadeId" UUID,
    "modalidadeNome" TEXT,
    "categoriaId" UUID,
    "categoriaNome" TEXT,
    "excluirGanhadoresAnteriores" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Sorteio_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "SorteioGanhador" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "sorteioId" UUID NOT NULL,
    "inscricaoId" UUID NOT NULL,
    "status" "StatusGanhadorSorteio" NOT NULL DEFAULT 'GANHADOR',
    "sorteadoEm" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ausenteEm" TIMESTAMP(3),

    CONSTRAINT "SorteioGanhador_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Sorteio_eventoId_idx" ON "Sorteio"("eventoId");

-- CreateIndex
CREATE INDEX "SorteioGanhador_inscricaoId_idx" ON "SorteioGanhador"("inscricaoId");

-- CreateIndex
CREATE UNIQUE INDEX "SorteioGanhador_sorteioId_inscricaoId_key" ON "SorteioGanhador"("sorteioId", "inscricaoId");

-- AddForeignKey
ALTER TABLE "Sorteio" ADD CONSTRAINT "Sorteio_eventoId_fkey" FOREIGN KEY ("eventoId") REFERENCES "Evento"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SorteioGanhador" ADD CONSTRAINT "SorteioGanhador_sorteioId_fkey" FOREIGN KEY ("sorteioId") REFERENCES "Sorteio"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "SorteioGanhador" ADD CONSTRAINT "SorteioGanhador_inscricaoId_fkey" FOREIGN KEY ("inscricaoId") REFERENCES "Inscricao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

