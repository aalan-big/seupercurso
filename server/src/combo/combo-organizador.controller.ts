import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { ComboOrganizadorService } from './combo-organizador.service';
import { AtivarComboDto, SalvarComboDto } from './dto/salvar-combo.dto';

@UseGuards(JwtAuthGuard)
@Controller('organizadores/me/combos')
export class ComboOrganizadorController {
  constructor(private readonly combos: ComboOrganizadorService) {}

  @Get()
  listar(@CurrentUser() user: AuthenticatedUser) {
    return this.combos.listar(user.userId);
  }

  @Get('eventos')
  listarEventos(@CurrentUser() user: AuthenticatedUser) {
    return this.combos.listarEventos(user.userId);
  }

  @Post()
  criar(@CurrentUser() user: AuthenticatedUser, @Body() dto: SalvarComboDto) {
    return this.combos.salvar(user.userId, null, dto);
  }

  @Put(':id')
  atualizar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: SalvarComboDto,
  ) {
    return this.combos.salvar(user.userId, id, dto);
  }

  @Patch(':id/ativo')
  ativar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() dto: AtivarComboDto,
  ) {
    return this.combos.ativar(user.userId, id, dto.ativo);
  }

  @Delete(':id')
  remover(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.combos.remover(user.userId, id);
  }
}
