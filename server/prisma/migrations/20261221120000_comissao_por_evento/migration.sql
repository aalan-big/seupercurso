-- Comissao por evento, definida pelo admin. Coluna nova e vazia: vazio = usa a
-- comissao do organizador, entao nenhum evento atual muda.

-- AlterTable
ALTER TABLE "Evento" ADD COLUMN     "comissaoPercentual" DECIMAL(5,2);
