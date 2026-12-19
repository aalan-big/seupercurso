import { Module } from '@nestjs/common';
import { InscricaoModule } from '../inscricao/inscricao.module';
import { PagamentoModule } from '../pagamento/pagamento.module';
import { ComboCompraService } from './combo-compra.service';
import { ComboController } from './combo.controller';
import { ComboOrganizadorController } from './combo-organizador.controller';
import { ComboOrganizadorService } from './combo-organizador.service';
import { ComboVitrineService } from './combo-vitrine.service';

@Module({
  imports: [InscricaoModule, PagamentoModule],
  controllers: [ComboController, ComboOrganizadorController],
  providers: [ComboCompraService, ComboOrganizadorService, ComboVitrineService],
})
export class ComboModule {}
