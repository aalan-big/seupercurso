import { Module } from '@nestjs/common';
import { InscricaoModule } from '../inscricao/inscricao.module';
import { PagamentoModule } from '../pagamento/pagamento.module';
import { ComboCompraService } from './combo-compra.service';
import { ComboOrganizadorController } from './combo-organizador.controller';
import { ComboOrganizadorService } from './combo-organizador.service';

// A compra (ComboCompraService) ainda nao tem rota: entra com a tela do atleta.
@Module({
  imports: [InscricaoModule, PagamentoModule],
  controllers: [ComboOrganizadorController],
  providers: [ComboCompraService, ComboOrganizadorService],
})
export class ComboModule {}
