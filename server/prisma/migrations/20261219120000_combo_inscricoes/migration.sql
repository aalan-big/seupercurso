-- Combo de inscricoes. Cria tabelas novas; nas existentes so acrescenta
-- Organizador.combosLiberados (falso para todos). Nenhum dado atual muda.

-- AlterTable
ALTER TABLE "Organizador" ADD COLUMN     "combosLiberados" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "Combo" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "organizadorId" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "descricao" TEXT,
    "ativo" BOOLEAN NOT NULL DEFAULT false,
    "aplicaDescontoIdoso" BOOLEAN NOT NULL DEFAULT false,
    "percentualDescontoIdoso" DECIMAL(5,2),
    "aplicaDescontoPcd" BOOLEAN NOT NULL DEFAULT false,
    "percentualDescontoPcd" DECIMAL(5,2),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Combo_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboEtapa" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "comboId" UUID NOT NULL,
    "eventoId" UUID NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "ComboEtapa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboOpcao" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "comboId" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "ordem" INTEGER NOT NULL DEFAULT 0,
    "ativo" BOOLEAN NOT NULL DEFAULT true,
    "quantidade" INTEGER,

    CONSTRAINT "ComboOpcao_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboOpcaoEtapa" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "opcaoId" UUID NOT NULL,
    "etapaId" UUID NOT NULL,
    "modalidadeId" UUID NOT NULL,

    CONSTRAINT "ComboOpcaoEtapa_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboLote" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "comboId" UUID NOT NULL,
    "nome" TEXT NOT NULL,
    "quantidade" INTEGER,
    "inicioVenda" TIMESTAMP(3) NOT NULL,
    "fimVenda" TIMESTAMP(3) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComboLote_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboLotePreco" (
    "loteId" UUID NOT NULL,
    "opcaoId" UUID NOT NULL,
    "etapaId" UUID NOT NULL,
    "valor" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "ComboLotePreco_pkey" PRIMARY KEY ("loteId","opcaoId","etapaId")
);

-- CreateTable
CREATE TABLE "ComboCompra" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "pedidoId" UUID NOT NULL,
    "comboId" UUID NOT NULL,
    "opcaoId" UUID NOT NULL,
    "loteId" UUID NOT NULL,
    "comboNome" TEXT NOT NULL,
    "opcaoNome" TEXT NOT NULL,
    "loteNome" TEXT NOT NULL,
    "valorTabela" DECIMAL(10,2) NOT NULL,
    "percentualDesconto" DECIMAL(5,2) NOT NULL DEFAULT 0,
    "valor" DECIMAL(10,2) NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ComboCompra_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ComboCompraItem" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "compraId" UUID NOT NULL,
    "inscricaoId" UUID NOT NULL,
    "valor" DECIMAL(10,2) NOT NULL,

    CONSTRAINT "ComboCompraItem_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Combo_organizadorId_idx" ON "Combo"("organizadorId");

-- CreateIndex
CREATE INDEX "ComboEtapa_eventoId_idx" ON "ComboEtapa"("eventoId");

-- CreateIndex
CREATE UNIQUE INDEX "ComboEtapa_comboId_eventoId_key" ON "ComboEtapa"("comboId", "eventoId");

-- CreateIndex
CREATE INDEX "ComboOpcao_comboId_idx" ON "ComboOpcao"("comboId");

-- CreateIndex
CREATE INDEX "ComboOpcaoEtapa_modalidadeId_idx" ON "ComboOpcaoEtapa"("modalidadeId");

-- CreateIndex
CREATE UNIQUE INDEX "ComboOpcaoEtapa_opcaoId_etapaId_key" ON "ComboOpcaoEtapa"("opcaoId", "etapaId");

-- CreateIndex
CREATE INDEX "ComboLote_comboId_idx" ON "ComboLote"("comboId");

-- CreateIndex
CREATE UNIQUE INDEX "ComboCompra_pedidoId_key" ON "ComboCompra"("pedidoId");

-- CreateIndex
CREATE INDEX "ComboCompra_comboId_idx" ON "ComboCompra"("comboId");

-- CreateIndex
CREATE INDEX "ComboCompra_opcaoId_idx" ON "ComboCompra"("opcaoId");

-- CreateIndex
CREATE INDEX "ComboCompra_loteId_idx" ON "ComboCompra"("loteId");

-- CreateIndex
CREATE UNIQUE INDEX "ComboCompraItem_inscricaoId_key" ON "ComboCompraItem"("inscricaoId");

-- CreateIndex
CREATE INDEX "ComboCompraItem_compraId_idx" ON "ComboCompraItem"("compraId");

-- AddForeignKey
ALTER TABLE "Combo" ADD CONSTRAINT "Combo_organizadorId_fkey" FOREIGN KEY ("organizadorId") REFERENCES "Organizador"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboEtapa" ADD CONSTRAINT "ComboEtapa_comboId_fkey" FOREIGN KEY ("comboId") REFERENCES "Combo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboEtapa" ADD CONSTRAINT "ComboEtapa_eventoId_fkey" FOREIGN KEY ("eventoId") REFERENCES "Evento"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboOpcao" ADD CONSTRAINT "ComboOpcao_comboId_fkey" FOREIGN KEY ("comboId") REFERENCES "Combo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboOpcaoEtapa" ADD CONSTRAINT "ComboOpcaoEtapa_opcaoId_fkey" FOREIGN KEY ("opcaoId") REFERENCES "ComboOpcao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboOpcaoEtapa" ADD CONSTRAINT "ComboOpcaoEtapa_etapaId_fkey" FOREIGN KEY ("etapaId") REFERENCES "ComboEtapa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboOpcaoEtapa" ADD CONSTRAINT "ComboOpcaoEtapa_modalidadeId_fkey" FOREIGN KEY ("modalidadeId") REFERENCES "Modalidade"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboLote" ADD CONSTRAINT "ComboLote_comboId_fkey" FOREIGN KEY ("comboId") REFERENCES "Combo"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboLotePreco" ADD CONSTRAINT "ComboLotePreco_loteId_fkey" FOREIGN KEY ("loteId") REFERENCES "ComboLote"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboLotePreco" ADD CONSTRAINT "ComboLotePreco_opcaoId_fkey" FOREIGN KEY ("opcaoId") REFERENCES "ComboOpcao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboLotePreco" ADD CONSTRAINT "ComboLotePreco_etapaId_fkey" FOREIGN KEY ("etapaId") REFERENCES "ComboEtapa"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompra" ADD CONSTRAINT "ComboCompra_pedidoId_fkey" FOREIGN KEY ("pedidoId") REFERENCES "Pedido"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompra" ADD CONSTRAINT "ComboCompra_comboId_fkey" FOREIGN KEY ("comboId") REFERENCES "Combo"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompra" ADD CONSTRAINT "ComboCompra_opcaoId_fkey" FOREIGN KEY ("opcaoId") REFERENCES "ComboOpcao"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompra" ADD CONSTRAINT "ComboCompra_loteId_fkey" FOREIGN KEY ("loteId") REFERENCES "ComboLote"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompraItem" ADD CONSTRAINT "ComboCompraItem_compraId_fkey" FOREIGN KEY ("compraId") REFERENCES "ComboCompra"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ComboCompraItem" ADD CONSTRAINT "ComboCompraItem_inscricaoId_fkey" FOREIGN KEY ("inscricaoId") REFERENCES "Inscricao"("id") ON DELETE CASCADE ON UPDATE CASCADE;

