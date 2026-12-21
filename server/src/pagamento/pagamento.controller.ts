import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Ip,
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
import { PagamentoService } from './pagamento.service';
import { CreatePagamentoDto } from './dto/create-pagamento.dto';
import { TarifaService } from './tarifa.service';
import { MetodoPagamento } from '../generated/prisma/enums';

@UseGuards(JwtAuthGuard)
@Controller('pagamentos')
export class PagamentoController {
  constructor(
    private readonly pagamentoService: PagamentoService,
    private readonly tarifaService: TarifaService,
  ) {}

  /**
   * Tarifas do gateway e opcoes de parcelamento ja com a tarifa embutida.
   *
   * Existe para o front nao repetir a formula: ela estava escrita em tres
   * lugares e qualquer mudanca de tarifa exigia lembrar de todos.
   */
  @Get('tarifas')
  async obterTarifas(
    @Query('valorBase') valorBase?: string,
    @Query('eventoId') eventoId?: string,
    // Base da taxa do site (ver calcularValoresInscricao); difere do valorBase so no cupom de 100%.
    // Sem o parametro vale o proprio valorBase, como antes.
    @Query('baseComissao') baseComissao?: string,
  ) {
    const base = Number(valorBase);
    const baseTaxa =
      baseComissao !== undefined && Number.isFinite(Number(baseComissao))
        ? Math.max(0, Number(baseComissao))
        : undefined;

    // A mesma tarifa que o `create` vai usar: sem isso a tela mostraria o
    // parcelamento com a nossa tarifa e a cobranca sairia com a do organizador.
    const percentualCartao =
      await this.tarifaService.obterPercentualCartaoDoEvento(eventoId);

    const tabela = this.tarifaService.obterTabela(percentualCartao);

    const baseValida = Number.isFinite(base) && base > 0 ? base : 0;
    if (baseValida <= 0 && !(baseTaxa && baseTaxa > 0)) return tabela;

    // A comissao entra no valor do atleta apenas quando o organizador escolheu
    // repassa-la; e o que o checkout mostra como "taxa de servico".
    const divisao = await this.tarifaService.calcularDivisao(
      baseValida,
      eventoId,
      baseTaxa,
    );
    const taxaServico = divisao?.taxaServico ?? 0;
    const comTaxa = Number((baseValida + taxaServico).toFixed(2));
    if (comTaxa <= 0) return tabela;

    // A mesma conta da cobranca: a tarifa sai do organizador quando o repasse
    // dele a cobre. Sem isso a tela mostraria um total e o PIX sairia com outro.
    const repasse = divisao?.repasseOrganizador;
    const pixTotal = this.tarifaService.calcularValorDoAtleta(
      comTaxa,
      repasse,
      MetodoPagamento.PIX,
    );

    return {
      ...tabela,
      taxaServico,
      pixTotal,
      // So a parte que o atleta paga: zero quando a tarifa e do organizador,
      // e a linha some do checkout.
      pixTarifa: Number((pixTotal - comTaxa).toFixed(2)),
      parcelamento: this.tarifaService.calcularOpcoesParcelamento(
        comTaxa,
        percentualCartao,
        repasse,
      ),
    };
  }

  /**
   * Chave publica do Mercado Pago com que o navegador deve tokenizar o cartao.
   *
   * Varia por evento: a cobranca roda na conta do organizador e o token do
   * cartao so vale na conta que o emitiu. `publicKey` nulo significa que o
   * cartao nao esta disponivel para esse evento.
   */
  @Get('chave-publica')
  obterChavePublica(@Query('eventoId', ParseUUIDPipe) eventoId: string) {
    return this.pagamentoService.obterChavePublica(eventoId);
  }

  @HttpCode(HttpStatus.CREATED)
  @Post()
  create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreatePagamentoDto,
    @Ip() ip: string,
  ) {
    return this.pagamentoService.create(user.userId, dto, ip);
  }

  /**
   * Acompanhamento da cobrança pelo comprador (usado no polling da tela de PIX).
   * Reconcilia com o Mercado Pago quando o webhook atrasa ou falha.
   */
  @Get(':id/status')
  obterStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.pagamentoService.obterStatus(user.userId, id);
  }
}
