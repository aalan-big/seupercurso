import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { ComboCompraService } from './combo-compra.service';
import { ComboVitrineService } from './combo-vitrine.service';
import { ComprarComboDto } from './dto/comprar-combo.dto';

/** Combos no site: ver e aberto a todos, comprar exige login. */
@Controller('combos')
export class ComboController {
  constructor(
    private readonly vitrine: ComboVitrineService,
    private readonly compra: ComboCompraService,
  ) {}

  @Get()
  listarDoEvento(@Query('eventoId', new ParseUUIDPipe()) eventoId: string) {
    return this.vitrine.listarDoEvento(eventoId);
  }

  @Get(':id')
  detalhar(@Param('id', new ParseUUIDPipe()) id: string) {
    return this.vitrine.detalhar(id);
  }

  /** Reserva as vagas; o pagamento e cobrado depois, em POST /pagamentos. */
  @UseGuards(JwtAuthGuard)
  @Post(':id/comprar')
  comprar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: ComprarComboDto,
  ) {
    return this.compra.comprar(user.userId, id, dto);
  }
}
