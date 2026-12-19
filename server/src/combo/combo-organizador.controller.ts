import {
  Body,
  Controller,
  DefaultValuePipe,
  Delete,
  Get,
  Param,
  ParseEnumPipe,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  StreamableFile,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import {
  CurrentUser,
  type AuthenticatedUser,
} from '../auth/decorators/current-user.decorator';
import { ComboOrganizadorService } from './combo-organizador.service';
import {
  ComboVendasService,
  GRUPOS_DE_VENDA,
  type GrupoDeVenda,
} from './combo-vendas.service';
import { AtivarComboDto, SalvarComboDto } from './dto/salvar-combo.dto';

@UseGuards(JwtAuthGuard)
@Controller('organizadores/me/combos')
export class ComboOrganizadorController {
  constructor(
    private readonly combos: ComboOrganizadorService,
    private readonly vendas: ComboVendasService,
  ) {}

  @Get()
  listar(@CurrentUser() user: AuthenticatedUser) {
    return this.combos.listar(user.userId);
  }

  @Get('eventos')
  listarEventos(@CurrentUser() user: AuthenticatedUser) {
    return this.combos.listarEventos(user.userId);
  }

  @Get(':id/vendas')
  painel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
  ) {
    return this.vendas.painel(user.userId, id);
  }

  @Get(':id/vendas/exportar')
  async exportar(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Query(
      'grupo',
      new DefaultValuePipe('vendidos'),
      new ParseEnumPipe(Object.fromEntries(GRUPOS_DE_VENDA.map((g) => [g, g]))),
    )
    grupo: GrupoDeVenda,
  ) {
    return new StreamableFile(
      await this.vendas.exportarXlsx(user.userId, id, grupo),
      {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        disposition: 'attachment; filename="combos.xlsx"',
      },
    );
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
