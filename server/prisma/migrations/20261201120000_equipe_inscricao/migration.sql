-- Equipe/assessoria que o atleta informa na compra (opcional). So acrescenta
-- uma coluna vazia; nenhuma inscricao existente muda.
ALTER TABLE "Inscricao" ADD COLUMN IF NOT EXISTS "equipe" TEXT;
