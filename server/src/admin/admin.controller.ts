import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Query,
  Sse,
  MessageEvent,
  UseGuards,
} from '@nestjs/common';
import { Observable, map } from 'rxjs';
import { AdminJwtGuard } from '../admin-auth/guards/admin-jwt.guard';
import { AdminService } from './admin.service';
import { NotificacaoAdminService } from './notificacao-admin.service';
import { MotivoDto } from './dto/motivo.dto';
import { ComissaoDto } from './dto/comissao.dto';
import { ComissaoEventoDto } from './dto/comissao-evento.dto';
import { LiberarCombosDto } from './dto/liberar-combos.dto';
import { BloqueioCupomDto } from './dto/bloqueio-cupom.dto';
import { ImportacaoAtletasConfigDto } from './dto/importacao-atletas-config.dto';
import { FuncionariosConfigDto } from './dto/funcionarios-config.dto';
import { ServidorPublicoConfigDto } from './dto/servidor-publico-config.dto';
import { AlterarEmailDto } from './dto/alterar-email.dto';
import { AlterarCpfDto } from './dto/alterar-cpf.dto';
import { CriarUsuarioAdminDto } from './dto/criar-usuario.dto';
import { CriarAdminDto } from './dto/criar-admin.dto';
import { AlteracaoDocumentoService } from '../cliente/alteracao-documento.service';
import {
  CurrentAdmin,
  type AuthenticatedAdmin,
} from '../admin-auth/decorators/current-admin.decorator';
import { StatusSolicitacaoDocumento } from '../generated/prisma/enums';

@UseGuards(AdminJwtGuard)
@Controller('admin')
export class AdminController {
  constructor(
    private readonly adminService: AdminService,
    private readonly notificacaoAdminService: NotificacaoAdminService,
    private readonly alteracaoDocumentoService: AlteracaoDocumentoService,
  ) {}

  /**
   * Troca de CPF/CNPJ do titular. Como esse dado determina para qual conta o
   * organizador saca, cada pedido e revisado manualmente contra a foto do
   * documento enviada.
   */
  @Get('alteracoes-documento')
  listarAlteracoesDocumento(@Query('status') status?: StatusSolicitacaoDocumento) {
    return this.alteracaoDocumentoService.listarParaAdmin(status);
  }

  @HttpCode(HttpStatus.OK)
  @Post('alteracoes-documento/:id/aprovar')
  aprovarAlteracaoDocumento(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param('id') id: string,
  ) {
    return this.alteracaoDocumentoService.aprovar(admin.adminId, id);
  }

  @HttpCode(HttpStatus.OK)
  @Post('alteracoes-documento/:id/rejeitar')
  rejeitarAlteracaoDocumento(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param('id') id: string,
    @Body() dto: MotivoDto,
  ) {
    return this.alteracaoDocumentoService.rejeitar(admin.adminId, id, dto.motivo);
  }

  @Sse('notificacoes-stream')
  notificacoesStream(): Observable<MessageEvent> {
    return this.notificacaoAdminService.getStream().pipe(
      map((data) => ({ data })),
    );
  }

  @Get('notificacoes-historico')
  obterHistoricoNotificacoes() {
    return this.notificacaoAdminService.getHistorico();
  }

  @Get('push/public-key')
  obterPushPublicKey() {
    return { publicKey: this.notificacaoAdminService.getPublicKey() };
  }

  @HttpCode(HttpStatus.OK)
  @Post('push/inscrever')
  inscreverPush(@Body() subscription: any) {
    this.notificacaoAdminService.salvarSubscription(subscription);
    return { sucesso: true, mensagem: 'Dispositivo registrado para Web Push com sucesso!' };
  }

  @HttpCode(HttpStatus.OK)
  @Post('testar-notificacao')
  async testarNotificacao(@Body() body: { valorTaxa?: number }) {
    const valorTaxa = body.valorTaxa || 15.00;
    this.notificacaoAdminService.notificarComissao(valorTaxa, valorTaxa * 10);
    return { sucesso: true, mensagem: `Notificação enviada: R$ ${valorTaxa.toFixed(2)}` };
  }

  @Get('dashboard')
  obterDashboard() {
    return this.adminService.obterDashboard();
  }

  @Get('financeiro')
  obterFinanceiro() {
    return this.adminService.obterFinanceiro();
  }

  @Get('organizadores')
  listarOrganizadores(@Query('status') status?: string) {
    return this.adminService.listarOrganizadores(status);
  }

  @Get('organizadores/:id')
  buscarOrganizador(@Param('id') id: string) {
    return this.adminService.buscarOrganizador(id);
  }

  @HttpCode(HttpStatus.OK)
  @Post('organizadores/:id/aprovar')
  aprovarOrganizador(@Param('id') id: string) {
    return this.adminService.aprovarOrganizador(id);
  }

  @HttpCode(HttpStatus.OK)
  @Post('organizadores/:id/rejeitar')
  rejeitarOrganizador(@Param('id') id: string, @Body() dto: MotivoDto) {
    return this.adminService.rejeitarOrganizador(id, dto.motivo);
  }

  @HttpCode(HttpStatus.OK)
  @Post('organizadores/:id/suspender')
  suspenderOrganizador(@Param('id') id: string, @Body() dto: MotivoDto) {
    return this.adminService.suspenderOrganizador(id, dto.motivo);
  }

  @HttpCode(HttpStatus.OK)
  @Post('organizadores/:id/comissao')
  atualizarComissaoOrganizador(@Param('id') id: string, @Body() dto: ComissaoDto) {
    return this.adminService.atualizarComissaoOrganizador(id, dto.comissaoPercentual);
  }

  @HttpCode(HttpStatus.OK)
  @Post('organizadores/:id/combos')
  liberarCombos(@Param('id') id: string, @Body() dto: LiberarCombosDto) {
    return this.adminService.liberarCombos(id, dto.liberado);
  }

  @Get('eventos')
  listarEventos(@Query('status') status?: string) {
    return this.adminService.listarEventos(status);
  }

  @Get('eventos/:id')
  buscarEvento(@Param('id') id: string) {
    return this.adminService.buscarEvento(id);
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/aprovar')
  aprovarEvento(@Param('id') id: string) {
    return this.adminService.aprovarEvento(id);
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/rejeitar')
  rejeitarEvento(@Param('id') id: string, @Body() dto: MotivoDto) {
    return this.adminService.rejeitarEvento(id, dto.motivo);
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/suspender')
  suspenderEvento(@Param('id') id: string, @Body() dto: MotivoDto) {
    return this.adminService.suspenderEvento(id, dto.motivo);
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/comissao')
  atualizarComissaoEvento(@Param('id') id: string, @Body() dto: ComissaoEventoDto) {
    return this.adminService.atualizarComissaoEvento(
      id,
      dto.comissaoPercentual,
      dto.aplicarNoCombo === true,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/servidor-publico')
  configurarServidorPublico(
    @Param('id') id: string,
    @Body() dto: ServidorPublicoConfigDto,
  ) {
    return this.adminService.configurarServidorPublico(
      id,
      dto.liberado,
      dto.vagas,
      dto.gratuito ?? false,
    );
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/funcionarios')
  configurarFuncionarios(
    @Param('id') id: string,
    @Body() dto: FuncionariosConfigDto,
  ) {
    return this.adminService.configurarFuncionarios(id, dto);
  }

  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/cupons/:cupomId/bloqueio')
  bloquearCupom(
    @Param('id') id: string,
    @Param('cupomId') cupomId: string,
    @Body() dto: BloqueioCupomDto,
  ) {
    return this.adminService.bloquearCupom(id, cupomId, dto.bloqueado);
  }

  // Importar atletas de outro site: o admin libera evento a evento.
  @HttpCode(HttpStatus.OK)
  @Post('eventos/:id/importacao-atletas')
  configurarImportacaoAtletas(
    @Param('id') id: string,
    @Body() dto: ImportacaoAtletasConfigDto,
  ) {
    return this.adminService.configurarImportacaoAtletas(id, dto.liberada);
  }

  @Get('usuarios')
  buscarUsuarios(@Query('busca') busca?: string) {
    return this.adminService.buscarUsuarios(busca);
  }

  @HttpCode(HttpStatus.OK)
  @Post('usuarios/:id/verificar-email')
  verificarEmailUsuario(@Param('id') id: string) {
    return this.adminService.verificarEmailUsuario(id);
  }

  @HttpCode(HttpStatus.OK)
  @Patch('usuarios/:id/email')
  alterarEmailUsuario(
    @Param('id') id: string,
    @Body() dto: AlterarEmailDto,
  ) {
    return this.adminService.alterarEmailUsuario(id, dto.email);
  }

  @HttpCode(HttpStatus.OK)
  @Patch('usuarios/:id/cpf')
  alterarCpfUsuario(
    @CurrentAdmin() admin: AuthenticatedAdmin,
    @Param('id') id: string,
    @Body() dto: AlterarCpfDto,
  ) {
    return this.adminService.alterarCpfUsuario(admin.adminId, id, dto.cpf);
  }

  @HttpCode(HttpStatus.CREATED)
  @Post('usuarios')
  criarUsuario(@Body() dto: CriarUsuarioAdminDto) {
    return this.adminService.criarUsuario(dto);
  }

  @Get('administradores')
  listarAdministradores() {
    return this.adminService.listarAdministradores();
  }

  @HttpCode(HttpStatus.CREATED)
  @Post('administradores')
  criarAdministrador(@Body() dto: CriarAdminDto) {
    return this.adminService.criarAdministrador(dto);
  }
}
