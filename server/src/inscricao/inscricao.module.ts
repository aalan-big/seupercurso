import { Module } from '@nestjs/common';
import { InscricaoController } from './inscricao.controller';
import { InscricaoService } from './inscricao.service';
import { PagamentoModule } from '../pagamento/pagamento.module';
import { EmailModule } from '../email/email.module';

@Module({
  imports: [EmailModule, PagamentoModule],
  controllers: [InscricaoController],
  providers: [InscricaoService],
  // As regras de elegibilidade, documento e lote valem tambem no combo.
  exports: [InscricaoService],
})
export class InscricaoModule {}
