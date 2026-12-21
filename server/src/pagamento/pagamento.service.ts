import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import {
  StatusInscricao,
  StatusPagamento,
  MetodoPagamento,
  CategoriaAuditLog,
  NivelAuditLog,
} from '../generated/prisma/enums';
import { calcularValoresInscricao } from '../common/calcular-valor-inscricao';
import { pesoDoItemDeCombo } from '../common/ratear-pagamento';
import { percentualComissaoDoEvento } from '../common/comissao-do-evento';
import { CreatePagamentoDto } from './dto/create-pagamento.dto';
import { EmailService } from '../email/email.service';
import { AuditLogService } from '../audit-log/audit-log.service';
import { NotificacaoAdminService } from '../admin/notificacao-admin.service';
import { dividirComissao, TarifaService } from './tarifa.service';
import { GATEWAY_PAGAMENTO, type GatewayPagamento } from './gateway.port';
import {
  HORAS_PRAZO_PAGAMENTO,
  lerModoExpiracao,
  prazoPagamento,
  validadePix,
} from './prazo-pagamento';
import { MercadoPagoOAuthService } from './mercadopago/mercadopago-oauth.service';

/** Tolerância (em reais) na conferência do valor pago vs. valor cobrado. */
const TOLERANCIA_VALOR = 0.05;

/** Teto de sanidade para a tarifa aprendida: acima disso não é tarifa de cartão. */
const LIMITE_TARIFA_CARTAO = 0.15;

const INSCRICAO_COMPLETA_INCLUDE = {
  cliente: { include: { pf: true, pj: true, usuario: true } },
  dependente: true,
  categoria: {
    include: {
      modalidade: {
        include: { evento: { include: { organizador: true } } },
      },
    },
  },
} as const;

@Injectable()
export class PagamentoService {
  private readonly logger = new Logger(PagamentoService.name);

  constructor(
    private readonly prisma: PrismaService,
    @Inject(GATEWAY_PAGAMENTO) private readonly gateway: GatewayPagamento,
    private readonly emailService: EmailService,
    private readonly auditLogService: AuditLogService,
    private readonly notificacaoAdminService: NotificacaoAdminService,
    private readonly tarifaService: TarifaService,
    private readonly mpOAuthService: MercadoPagoOAuthService,
    private readonly configService: ConfigService,
  ) {}

  /**
   * Chave publica com que o navegador tokeniza o cartao deste evento.
   *
   * Nao e a da plataforma: o token do cartao pertence a conta que o emitiu e a
   * cobranca roda com o access token do organizador, entao tokenizar com outra
   * chave faz o Mercado Pago recusar o pagamento. Devolve null quando o
   * organizador ainda nao conectou a conta — o checkout entao esconde o cartao
   * em vez de deixar o atleta digitar os dados para nada.
   */
  async obterChavePublica(eventoId: string): Promise<{ publicKey: string | null }> {
    const evento = await this.prisma.evento.findUnique({
      where: { id: eventoId },
      select: { organizadorId: true },
    });

    if (!evento) throw new NotFoundException('Evento não encontrado.');

    const chave = await this.mpOAuthService.obterPublicKey(evento.organizadorId);
    if (chave) return { publicKey: chave };

    // Quando quem recebe e a propria plataforma, a chave da nossa aplicacao e a
    // chave certa: e a mesma conta. Vale como rede para conexoes antigas, em
    // que o OAuth nao guardou a public key.
    const ehAPropriaPlataforma =
      await this.mpOAuthService.recebedorEhAPropriaPlataforma(
        evento.organizadorId,
      );

    if (!ehAPropriaPlataforma) return { publicKey: null };

    const daPlataforma = (
      this.configService.get<string>('MP_PUBLIC_KEY') || ''
    ).trim();

    return { publicKey: daPlataforma || null };
  }

  /**
   * Guarda a tarifa que o Mercado Pago realmente cobrou deste organizador.
   *
   * Nao ha API que informe o custo da conta de um vendedor conectado, e ele
   * depende do prazo de liberacao que cada um escolheu. A venda em si e a unica
   * fonte confiavel: o gateway devolve quanto reteve, e a proxima cobranca ja
   * usa esse numero no gross-up.
   *
   * So aprende de venda a vista. Se o organizador tiver parcelamento sem juros
   * configurado, a tarifa das parceladas inclui o custo do parcelamento, e
   * aplicar isso a uma compra a vista cobraria do atleta o que ninguem gastou.
   */
  private async aprenderTarifaDoCartao(
    organizadorId: string | null | undefined,
    valorCobrado: number,
    tarifaCobrada?: number | null,
  ) {
    if (!organizadorId || !tarifaCobrada || valorCobrado <= 0) return;

    const percentual = Number((tarifaCobrada / valorCobrado).toFixed(4));

    // Fora dessa faixa nao e tarifa de cartao: e estorno, ajuste ou um campo
    // que o gateway mudou de forma. Gravar levaria o gross-up a cobrar um
    // absurdo do proximo atleta.
    if (percentual <= 0 || percentual > LIMITE_TARIFA_CARTAO) {
      this.logger.warn(
        `Tarifa de ${(percentual * 100).toFixed(2)}% no organizador ${organizadorId} fora do esperado; ignorada.`,
      );
      return;
    }

    try {
      const organizador = await this.prisma.organizador.findUnique({
        where: { id: organizadorId },
        select: { tarifaCartaoPercentual: true },
      });

      const atual = organizador?.tarifaCartaoPercentual;
      if (atual !== null && atual !== undefined) {
        // Centavos de arredondamento mudam a quarta casa a cada venda; sem esta
        // folga seria uma escrita no banco a cada pagamento.
        if (Math.abs(Number(atual) - percentual) < 0.0005) return;
      }

      await this.prisma.organizador.update({
        where: { id: organizadorId },
        data: { tarifaCartaoPercentual: percentual },
      });

      this.logger.log(
        `Tarifa de cartao do organizador ${organizadorId} atualizada para ${(percentual * 100).toFixed(2)}%.`,
      );
    } catch (err) {
      // A venda ja aconteceu; falhar aqui nao pode derrubar a inscricao.
      this.logger.error(
        `Nao foi possivel guardar a tarifa do organizador ${organizadorId}: ${err}`,
      );
    }
  }

  async create(usuarioId: string, dto: CreatePagamentoDto, remoteIp?: string) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    if (!dto.inscricaoId && !dto.pedidoId) {
      throw new BadRequestException('Informe a inscrição ou o pedido para pagamento.');
    }

    // Combo e pago inteiro: "Meus eventos" manda a inscricao de uma etapa, e
    // cobrar so ela sairia pelo preco avulso e confirmaria uma prova so.
    const combo = await this.prisma.comboCompra.findFirst({
      where: dto.pedidoId
        ? { pedidoId: dto.pedidoId }
        : { itens: { some: { inscricaoId: dto.inscricaoId } } },
      include: {
        itens: {
          include: {
            inscricao: { select: { incluiCamisa: true, valorCamisa: true } },
          },
        },
      },
    });
    if (combo) {
      dto = { ...dto, pedidoId: combo.pedidoId, inscricaoId: undefined };
    }

    const inscricoes = await this.prisma.inscricao.findMany({
      where: dto.pedidoId
        ? { pedidoId: dto.pedidoId, clienteId }
        : { id: dto.inscricaoId, clienteId },
      include: INSCRICAO_COMPLETA_INCLUDE,
    });

    if (inscricoes.length === 0) {
      throw new NotFoundException('Inscrição ou pedido não encontrado.');
    }

    if (inscricoes.every((i) => i.status === StatusInscricao.CONFIRMADA)) {
      throw new ConflictException('As inscrições deste pedido já estão confirmadas.');
    }

    // Inscricao cancelada ou expirada ja devolveu a vaga: cobrar dela furaria o
    // limite do evento. Quem quiser voltar se inscreve de novo.
    const pendente = inscricoes.find(
      (i) => i.status === StatusInscricao.PENDENTE_PAGAMENTO,
    );
    if (!pendente) {
      throw new BadRequestException(
        'Esta inscrição foi cancelada ou expirou. Faça uma nova inscrição na página do evento, se ainda houver vagas.',
      );
    }

    if (
      combo &&
      (inscricoes.length !== combo.itens.length ||
        inscricoes.some((i) => i.status !== StatusInscricao.PENDENTE_PAGAMENTO))
    ) {
      throw new BadRequestException(
        'Uma das provas deste combo foi alterada e ele não pode mais ser pago. Fale com o organizador ou faça uma nova inscrição.',
      );
    }

    const primeiraInscricao = inscricoes[0];
    const eventos = inscricoes.map((i) => i.categoria.modalidade.evento);
    const evento = combo
      ? {
          ...eventos[0],
          // As etapas sao do mesmo organizador e nascem com a mesma regra; se
          // ele mudou uma depois da compra, vale o que todas aceitam.
          aceitaPix: eventos.every((e) => e.aceitaPix),
          aceitaCartao: eventos.every((e) => e.aceitaCartao),
          comissaoPagaPeloAtleta: eventos.every((e) => e.comissaoPagaPeloAtleta),
        }
      : eventos[0];

    // PIX num evento que so aceita cartao ainda pode ser a cobranca so da taxa
    // do site (ver naContaDaPlataforma); essa checagem fica para depois da conta.
    const pixRecusadoPeloEvento =
      dto.metodo === MetodoPagamento.PIX && evento.aceitaPix === false;
    if (!pixRecusadoPeloEvento) {
      this.validarMetodoAceitoPeloEvento(evento, dto.metodo);
    }

    // Reaproveita um PIX pendente ainda válido em vez de gerar outro QR Code.
    const pagamentoExistente = await this.prisma.pagamento.findFirst({
      where: dto.pedidoId
        ? { pedidoId: dto.pedidoId, metodo: dto.metodo, status: StatusPagamento.PENDENTE }
        : { inscricaoId: dto.inscricaoId, metodo: dto.metodo, status: StatusPagamento.PENDENTE },
      orderBy: { createdAt: 'desc' },
    });

    const aindaValido =
      !pagamentoExistente?.expiraEm || pagamentoExistente.expiraEm > new Date();

    if (
      pagamentoExistente &&
      aindaValido &&
      // Cobrança de outro gateway nunca é reaproveitada: o código já não vale.
      pagamentoExistente.gateway === this.gateway.nome &&
      (pagamentoExistente.pixCopiaECola || pagamentoExistente.pixQrCodeUrl)
    ) {
      return pagamentoExistente;
    }

    // A tentativa anterior pode ter sido paga sem o aviso chegar. Cobrar de novo
    // sem perguntar gravava por cima dela e podia cobrar duas vezes.
    const emAberto = await this.prisma.pagamento.findMany({
      where: {
        // A primeira cobranca e do pedido; a refeita em "Minhas inscricoes", da
        // inscricao. Sem olhar as duas, uma nao enxergava a outra.
        OR: [
          { inscricaoId: { in: inscricoes.map((i) => i.id) } },
          ...(pendente.pedidoId ? [{ pedidoId: pendente.pedidoId }] : []),
        ],
        status: StatusPagamento.PENDENTE,
        gateway: this.gateway.nome,
        gatewayPaymentId: { not: null },
      },
    });
    for (const anterior of emAberto) {
      try {
        await this.sincronizarComGateway(anterior.gatewayPaymentId!, 'reconciliacao');
      } catch (err) {
        // A conferencia e uma protecao a mais: se ela falhar, a venda segue.
        this.logger.error(
          `Falha ao conferir a cobrança anterior ${anterior.gatewayPaymentId}: ${err}`,
        );
        continue;
      }
      const atual = await this.prisma.pagamento.findUnique({
        where: { id: anterior.id },
      });
      if (atual?.status === StatusPagamento.APROVADO) return atual;
      if (
        atual?.status === StatusPagamento.PENDENTE &&
        atual.metodo === MetodoPagamento.CARTAO_CREDITO
      ) {
        throw new ConflictException(
          'Seu pagamento no cartão está em análise. Aguarde a confirmação antes de tentar de novo, para não ser cobrado duas vezes.',
        );
      }
    }

    const expiracaoAtiva =
      lerModoExpiracao(this.configService.get('EXPIRACAO_INSCRICOES')) === 'ativo';
    if (expiracaoAtiva && prazoPagamento(pendente.dataInscricao) <= new Date()) {
      throw new BadRequestException(
        'O prazo de 24 horas para pagar esta inscrição terminou. Aguarde alguns minutos e faça uma nova inscrição, se ainda houver vagas.',
      );
    }

    let valorBaseTotal = 0;
    // Base da comissao: o valor pago, ou o preco antes do cupom no cupom de 100% (ver calcularValoresInscricao).
    // Sem cupom e igual ao valorBaseTotal.
    let baseComissaoTotal = 0;
    if (combo) {
      // Preco gravado na compra, e nao o do lote de cada prova.
      valorBaseTotal = Number(
        combo.itens.reduce((soma, i) => soma + pesoDoItemDeCombo(i), 0).toFixed(2),
      );
      baseComissaoTotal = valorBaseTotal;
    }
    for (const inscricao of combo ? [] : inscricoes) {
      // Servidor publico com isencao entrou no pedido com valor zero. Sem isso
      // o pedido misto (servidor + pagante) cobrava o servidor tambem, e o
      // Mercado Pago recebia mais do que o site mostrou.
      if (inscricao.isServidorPublico) continue;
      // Evento gratuito: a inscricao ja nasce confirmada a R$ 0; isto so
      // garante que nunca vire cobranca.
      if (inscricao.isGratuitoEvento) continue;

      const valores = await calcularValoresInscricao(this.prisma, {
        loteId: inscricao.loteId,
        modalidadeId: inscricao.categoria.modalidadeId,
        clienteId: inscricao.clienteId,
        eventoId: inscricao.categoria.modalidade.eventoId,
        cupomId: inscricao.cupomId,
        dataNascimentoAtleta:
          inscricao.atletaDataNascimento ||
          inscricao.dependente?.dataNascimento ||
          inscricao.cliente.pf?.dataNascimento,
        atletaPcd: inscricao.descontoPcd,
        incluiCamisa: inscricao.incluiCamisa,
        valorCamisa: inscricao.valorCamisa,
        percentualFuncionario: inscricao.isFuncionario
          ? inscricao.percentualFuncionario
          : null,
      });
      valorBaseTotal += valores.valor;
      baseComissaoTotal += valores.baseComissao;
    }

    const comissaoPercentual = percentualComissaoDoEvento(evento);
    const comissaoPlataforma = Number(
      (baseComissaoTotal * (comissaoPercentual / 100)).toFixed(2),
    );

    if (valorBaseTotal <= 0 && comissaoPlataforma <= 0) {
      throw new BadRequestException('Não há valor a pagar neste pedido.');
    }

    // Quem paga a comissao: ver dividirComissao. Sem cupom o resultado e o de
    // sempre (atleta paga valor + comissao, ou so o valor).
    const divisao = dividirComissao(
      valorBaseTotal,
      comissaoPlataforma,
      evento.comissaoPagaPeloAtleta,
    );

    // Organizador sem nada a receber (cupom de 100%, por exemplo): a cobranca
    // e so a taxa do site e roda na nossa conta. Na conta dele o
    // application_fee seria o valor inteiro, e o Mercado Pago recusa. So PIX:
    // o cartao e tokenizado com a chave publica do organizador.
    const naContaDaPlataforma = divisao.repasseOrganizador <= 0;

    if (naContaDaPlataforma) {
      // A cobranca so da taxa e nossa, nao do organizador: vale o PIX mesmo
      // que o evento so aceite cartao.
      if (dto.metodo !== MetodoPagamento.PIX) {
        throw new BadRequestException(
          'Este pedido cobra só a taxa do site e é pago por PIX. Escolha PIX para concluir.',
        );
      }
    } else if (pixRecusadoPeloEvento) {
      this.validarMetodoAceitoPeloEvento(evento, dto.metodo);
    }

    // Token do organizador: a cobrança roda na conta dele e nós ficamos apenas
    // com a comissão. Sem conexão a venda não pode acontecer — o dinheiro
    // cairia inteiro na nossa conta e viraria repasse manual.
    const tokenRecebedor =
      evento.organizadorId && !naContaDaPlataforma
        ? await this.mpOAuthService.obterTokenValido(evento.organizadorId)
        : null;

    if (evento.organizadorId && !naContaDaPlataforma && !tokenRecebedor) {
      throw new BadRequestException(
        'O organizador deste evento ainda não conectou a conta de recebimento. As inscrições serão liberadas assim que ele concluir.',
      );
    }

    // Quando a propria plataforma organiza o evento, a conta que recebe e a
    // nossa: o Mercado Pago recusa a comissao ("You cannot use application_fee
    // with this payment") e a venda inteira falha. Nao ha o que reter, porque o
    // dinheiro ja cai todo aqui. O valor cobrado do atleta nao muda.
    const recebedorEhAPropriaPlataforma =
      evento.organizadorId && !naContaDaPlataforma
      ? await this.mpOAuthService.recebedorEhAPropriaPlataforma(
          evento.organizadorId,
        )
      : false;

    const comissaoRetida = recebedorEhAPropriaPlataforma ? 0 : comissaoPlataforma;
    // Na nossa conta nao ha application_fee: o dinheiro todo ja e nosso.
    const applicationFee = naContaDaPlataforma ? 0 : comissaoRetida;

    // O teto vinha so do Brick, no navegador. Uma requisicao montada a mao
    // podia pedir 12x mesmo com o limite configurado em 5, e o parcelamento
    // extra sairia do repasse de quem vende.
    const parcelas = Math.min(
      Math.max(1, dto.parcelas || 1),
      this.tarifaService.obterTabela().maxParcelas,
    );

    // Quem paga a comissão é escolha do organizador, por evento. Absorvendo,
    // ela sai do repasse dele; repassando, vira taxa de serviço somada ao valor
    // do atleta e o organizador recebe o preço cheio da inscrição.
    const valorAntesDaTarifa = divisao.valorAntesDaTarifa;

    // A tarifa do gateway sai do repasse do organizador: o Mercado Pago a
    // desconta da conta dele. Se o repasse nao a cobre (ou a regra antiga
    // estiver ligada), o atleta paga a tarifa pelo gross-up, como antes.
    // A tarifa e da conta que recebe: usar a nossa faria o gross-up errar para
    // todo organizador com prazo de liberacao diferente do nosso, e a diferenca
    // sairia do repasse dele.
    const percentualCartao =
      await this.tarifaService.obterPercentualCartaoDoEvento(evento.id);

    const valorCobrado = this.tarifaService.calcularValorDoAtleta(
      valorAntesDaTarifa,
      // Na conta da plataforma o organizador nao recebe nada: a tarifa e do atleta.
      naContaDaPlataforma ? undefined : divisao.repasseOrganizador,
      dto.metodo,
      parcelas,
      percentualCartao,
    );

    const comprador = primeiraInscricao.cliente;
    const cliente = {
      nome:
        comprador.pf?.nomeCompleto || comprador.pj?.razaoSocial || 'Atleta Esportivo',
      cpfCnpj: comprador.pf?.cpf || comprador.pj?.cnpj || '',
      email: comprador.usuario.email,
      telefone: comprador.pf?.celular || comprador.pj?.celularComercial || null,
    };

    const referenciaExterna = dto.pedidoId ?? primeiraInscricao.id;
    const descricao = (
      combo
        ? `${combo.comboNome} (${combo.opcaoNome}) — ${eventos.map((e) => e.nome).join(' + ')}`
        : `Inscrição — ${evento.nome}`
    ).slice(0, 250);

    const expiraEm =
      dto.metodo === MetodoPagamento.PIX
        ? expiracaoAtiva
          ? validadePix(pendente.dataInscricao)
          : new Date(Date.now() + HORAS_PRAZO_PAGAMENTO * 60 * 60 * 1000)
        : null;

    const resultado =
      dto.metodo === MetodoPagamento.PIX
        ? await this.gateway.gerarCobrancaPix({
            referenciaExterna,
            valor: valorCobrado,
            descricao,
            cliente,
            tokenRecebedor,
            comissaoPlataforma: applicationFee,
            expiraEm: expiraEm ?? undefined,
          })
        : await this.gateway.processarPagamentoCartao({
            referenciaExterna,
            valor: valorCobrado,
            descricao,
            cliente,
            tokenCartao: dto.tokenCartao!,
            parcelas,
            metodoBandeira: dto.metodoBandeira,
            emissor: dto.emissor,
            tokenRecebedor,
            comissaoPlataforma: applicationFee,
            remoteIp,
          });

    if (dto.metodo === MetodoPagamento.CARTAO_CREDITO && parcelas === 1) {
      await this.aprenderTarifaDoCartao(
        evento.organizadorId,
        valorCobrado,
        resultado.tarifaCobrada,
      );
    }

    const isAprovado = resultado.status === 'APROVADO';

    // Cartao aprova na hora e o webhook seguinte ve "ja aprovado" e nao grava
    // nada: sem isto a venda de cartao ficava sem tarifa nem liquido e os
    // painels nao tinham como descontar a tarifa do repasse.
    const tarifaCartao =
      isAprovado && resultado.tarifaCobrada ? resultado.tarifaCobrada : null;

    const dadosPagamento = {
      valor: valorCobrado,
      // O mesmo numero que foi ao gateway como application_fee. Guardado aqui
      // para os painels lerem a comissao real em vez de recalcular a partir do
      // valor cobrado — que ja embute a propria comissao e a tarifa.
      comissaoPlataforma: comissaoRetida,
      naContaDaPlataforma,
      metodo: dto.metodo,
      status: isAprovado ? StatusPagamento.APROVADO : StatusPagamento.PENDENTE,
      gateway: this.gateway.nome,
      codigoTransacao: resultado.gatewayPaymentId,
      gatewayPaymentId: resultado.gatewayPaymentId,
      pixCopiaECola: resultado.pixCopiaECola || null,
      pixQrCodeUrl: resultado.pixQrCodeUrl || null,
      dataPagamento: isAprovado ? new Date() : null,
      expiraEm,
      // Cobranca so da taxa: o organizador nao recebe nada, e o que passa da
      // comissao e tarifa. Gravado ja aqui para o painel fechar em zero mesmo
      // que a confirmacao chegue sem o liquido do Mercado Pago.
      ...(naContaDaPlataforma
        ? {
            valorLiquido: 0,
            taxaGateway: Math.max(0, Number((valorCobrado - comissaoRetida).toFixed(2))),
          }
        : {}),
      ...(tarifaCartao
        ? {
            taxaGateway: tarifaCartao,
            valorLiquido: Number(
              (valorCobrado - tarifaCartao - comissaoRetida).toFixed(2),
            ),
          }
        : {}),
    };

    const [pagamentoCriado] = await this.prisma.$transaction([
      pagamentoExistente
        ? this.prisma.pagamento.update({
            where: { id: pagamentoExistente.id },
            data: dadosPagamento,
          })
        : this.prisma.pagamento.create({
            data: {
              inscricaoId: dto.inscricaoId || null,
              pedidoId: dto.pedidoId || null,
              ...dadosPagamento,
            },
          }),
      ...(isAprovado
        ? [
            this.prisma.inscricao.updateMany({
              where: dto.pedidoId ? { pedidoId: dto.pedidoId } : { id: dto.inscricaoId },
              data: { status: StatusInscricao.CONFIRMADA },
            }),
          ]
        : []),
    ]);

    this.auditLogService.log({
      categoria: CategoriaAuditLog.FINANCEIRO,
      nivel: NivelAuditLog.INFO,
      mensagem: `Cobrança ${dto.metodo} de R$ ${valorCobrado.toFixed(2)} gerada (${inscricoes.length} inscrição(ões))`,
      detalhes: {
        pagamentoId: pagamentoCriado.id,
        pedidoId: dto.pedidoId,
        inscricaoId: dto.inscricaoId,
        metodo: dto.metodo,
        valorBase: valorBaseTotal,
        baseComissao: baseComissaoTotal,
        naContaDaPlataforma,
        valorCobrado,
        comissaoPlataforma,
        comissaoPagaPeloAtleta: evento.comissaoPagaPeloAtleta,
        gateway: this.gateway.nome,
      },
      usuarioId,
    });

    if (isAprovado) {
      await this.notificarConfirmacao(pagamentoCriado.id);
    }

    return pagamentoCriado;
  }

  /**
   * Status da cobrança para o comprador, reconciliando com o gateway enquanto
   * estiver pendente — o webhook pode atrasar ou falhar, e sem isso quem já
   * pagou ficaria preso na tela.
   */
  async obterStatus(usuarioId: string, pagamentoId: string) {
    const clienteId = await this.getClienteIdOuFalhar(usuarioId);

    const pagamento = await this.prisma.pagamento.findUnique({
      where: { id: pagamentoId },
      include: { inscricao: true, pedido: true },
    });

    if (!pagamento) {
      throw new NotFoundException('Pagamento não encontrado.');
    }

    const dono =
      pagamento.inscricao?.clienteId === clienteId ||
      pagamento.pedido?.clienteId === clienteId;

    if (!dono) {
      throw new ForbiddenException('Este pagamento não pertence a você.');
    }

    if (pagamento.status === StatusPagamento.PENDENTE && pagamento.gatewayPaymentId) {
      await this.sincronizarComGateway(pagamento.gatewayPaymentId, 'reconciliacao');
    }

    return this.prisma.pagamento.findUnique({
      where: { id: pagamento.id },
      select: {
        id: true,
        status: true,
        metodo: true,
        valor: true,
        expiraEm: true,
        dataPagamento: true,
        pixCopiaECola: true,
        pixQrCodeUrl: true,
      },
    });
  }

  /**
   * Alinha o pagamento local ao que o gateway diz.
   *
   * O webhook do Mercado Pago traz só o id, então quem decide o status é sempre
   * a consulta à API — nunca o corpo de um POST, que poderia ser forjado.
   */
  async sincronizarComGateway(
    gatewayPaymentId: string,
    origem: 'webhook' | 'reconciliacao',
  ) {
    const remoto = await this.consultarNoGateway(gatewayPaymentId);

    if (!remoto) {
      this.logger.warn(
        `Não foi possível consultar o pagamento ${gatewayPaymentId} no gateway (${origem}).`,
      );
      return { ignorado: true };
    }

    if (remoto.status === 'APROVADO') {
      return this.confirmarPagamento({
        gatewayPaymentId,
        referenciaExterna: remoto.referenciaExterna,
        valorPago: remoto.valor,
        valorLiquido: remoto.valorLiquido,
        origem,
      });
    }

    if (remoto.status === 'ESTORNADO' || remoto.status === 'CANCELADO') {
      await this.registrarEstorno(gatewayPaymentId, remoto.status);
      return { estornado: true };
    }

    // Recusado fica registrado: senao o cartao parecia "em analise" para sempre.
    if (remoto.status === 'RECUSADO') {
      await this.prisma.pagamento.updateMany({
        where: { gatewayPaymentId, status: StatusPagamento.PENDENTE },
        data: { status: StatusPagamento.RECUSADO },
      });
      return { recusado: true };
    }

    // Segue pendente: só expira depois da validade do PIX.
    await this.prisma.pagamento.updateMany({
      where: {
        gatewayPaymentId,
        status: StatusPagamento.PENDENTE,
        expiraEm: { lt: new Date() },
      },
      data: { status: StatusPagamento.EXPIRADO },
    });

    return { pendente: true };
  }

  /** Consulta pela plataforma e, se ela nao enxergar, pela conta do organizador. */
  private async consultarNoGateway(gatewayPaymentId: string) {
    const remoto = await this.gateway.consultarCobranca(gatewayPaymentId);
    if (remoto) return remoto;

    const comEvento = {
      include: {
        categoria: { include: { modalidade: { include: { evento: true } } } },
      },
    } as const;
    const local = await this.prisma.pagamento.findUnique({
      where: { gatewayPaymentId },
      include: {
        inscricao: comEvento,
        pedido: { include: { inscricoes: { ...comEvento, take: 1 } } },
      },
    });
    const organizadorId = (local?.inscricao ?? local?.pedido?.inscricoes?.[0])
      ?.categoria?.modalidade?.evento?.organizadorId;
    const token = organizadorId
      ? await this.mpOAuthService.obterTokenValido(organizadorId)
      : null;
    return token ? this.gateway.consultarCobranca(gatewayPaymentId, token) : null;
  }

  /**
   * Confirma a cobrança: marca o pagamento, confirma as inscrições e dispara os
   * vouchers. Idempotente — reenvios do gateway não reprocessam nem reenviam
   * e-mails.
   */
  async confirmarPagamento(params: {
    gatewayPaymentId: string;
    referenciaExterna?: string | null;
    valorPago?: number;
    valorLiquido?: number | null;
    /** Usado so quando a cobranca nao tem registro local. */
    metodo?: MetodoPagamento;
    origem: 'webhook' | 'reconciliacao';
  }) {
    const { gatewayPaymentId, referenciaExterna, valorPago, valorLiquido, origem } =
      params;

    // O id do gateway vem primeiro: um pedido com dois PIX (o primeiro venceu)
    // tem duas linhas, e buscar pelo pedido podia pegar a antiga e tentar gravar
    // nela o id que ja e da nova — erro de unicidade e o pagamento nunca
    // confirmava. A referencia so serve quando nenhuma linha tem esse id.
    const pagamentoExistente =
      (await this.prisma.pagamento.findFirst({ where: { gatewayPaymentId } })) ??
      (referenciaExterna
        ? await this.prisma.pagamento.findFirst({
            where: {
              OR: [{ pedidoId: referenciaExterna }, { inscricaoId: referenciaExterna }],
            },
            orderBy: { createdAt: 'desc' },
          })
        : null);

    if (pagamentoExistente?.status === StatusPagamento.APROVADO) {
      this.logger.log(
        `Pagamento ${pagamentoExistente.id} já aprovado; ignorando ${origem} duplicado.`,
      );
      return { jaProcessado: true, pagamentoId: pagamentoExistente.id };
    }

    if (
      pagamentoExistente &&
      typeof valorPago === 'number' &&
      valorPago > 0 &&
      Number(pagamentoExistente.valor) - valorPago > TOLERANCIA_VALOR
    ) {
      this.logger.error(
        `Valor divergente no pagamento ${pagamentoExistente.id}: cobrado R$ ${Number(
          pagamentoExistente.valor,
        ).toFixed(2)}, pago R$ ${valorPago.toFixed(2)}. Confirmação bloqueada.`,
      );
      this.auditLogService.log({
        categoria: CategoriaAuditLog.FINANCEIRO,
        nivel: NivelAuditLog.ERROR,
        mensagem: `Pagamento ${gatewayPaymentId} recebido com valor menor que o cobrado; confirmação bloqueada.`,
        detalhes: {
          pagamentoId: pagamentoExistente.id,
          valorCobrado: Number(pagamentoExistente.valor),
          valorPago,
        },
      });
      return { valorDivergente: true, pagamentoId: pagamentoExistente.id };
    }

    const liquidoGateway =
      typeof valorLiquido === 'number' && valorLiquido > 0 ? valorLiquido : null;
    // Cobranca so da taxa, na nossa conta: o liquido do Mercado Pago e todo
    // nosso. O do organizador e zero (ele nao recebe nada desta cobranca); assim
    // os painels fecham com repasse zero, como nas cobrancas da conta dele.
    const liquido =
      liquidoGateway !== null && pagamentoExistente?.naContaDaPlataforma
        ? 0
        : liquidoGateway;

    const pedidoId =
      pagamentoExistente?.pedidoId ||
      (referenciaExterna ? await this.descobrirSeEhPedido(referenciaExterna) : null);
    const inscricaoId =
      pagamentoExistente?.inscricaoId || (!pedidoId ? referenciaExterna || null : null);

    if (!pagamentoExistente && !pedidoId && !inscricaoId) {
      this.logger.warn(
        `Pagamento ${gatewayPaymentId} aprovado sem referência local (ref=${referenciaExterna}).`,
      );
      return { ignorado: true };
    }

    const filtroInscricoes = pedidoId ? { pedidoId } : { id: inscricaoId! };
    // Pagou depois de a vaga ser liberada: confirma mesmo assim (o dinheiro
    // entrou), mas o admin precisa saber que pode ter passado do limite.
    const foraDoPrazo = await this.prisma.inscricao.findMany({
      where: {
        ...filtroInscricoes,
        status: { in: [StatusInscricao.EXPIRADA, StatusInscricao.CANCELADA] },
      },
      select: { id: true },
    });

    const pagamentoId = await this.prisma.$transaction(async (tx) => {
      if (pagamentoExistente) {
        await tx.pagamento.update({
          where: { id: pagamentoExistente.id },
          data: {
            status: StatusPagamento.APROVADO,
            dataPagamento: new Date(),
            gatewayPaymentId,
            ...(liquido !== null
              ? {
                  valorLiquido: liquido,
                  // O liquido do Mercado Pago ja vem sem a application_fee;
                  // sem tirar a comissao, a "tarifa" gravada era tarifa +
                  // comissao.
                  taxaGateway: Math.max(
                    0,
                    Number(
                      (
                        Number(pagamentoExistente.valor) -
                        liquido -
                        Number(pagamentoExistente.comissaoPlataforma ?? 0)
                      ).toFixed(2),
                    ),
                  ),
                }
              : {}),
          },
        });
      }

      await tx.inscricao.updateMany({
        where: filtroInscricoes,
        data: { status: StatusInscricao.CONFIRMADA },
      });

      if (pagamentoExistente) return pagamentoExistente.id;

      // Cobrança aprovada sem registro local: materializa para não sumir do
      // financeiro do organizador e do admin.
      const criado = await tx.pagamento.create({
        data: {
          inscricaoId,
          pedidoId,
          valor: valorPago ?? 0,
          valorLiquido: liquido,
          taxaGateway:
            liquido && valorPago ? Number((valorPago - liquido).toFixed(2)) : null,
          metodo: params.metodo ?? MetodoPagamento.PIX,
          status: StatusPagamento.APROVADO,
          gateway: this.gateway.nome,
          codigoTransacao: gatewayPaymentId,
          gatewayPaymentId,
          dataPagamento: new Date(),
        },
      });
      return criado.id;
    });

    if (foraDoPrazo.length > 0) {
      this.auditLogService.log({
        categoria: CategoriaAuditLog.FINANCEIRO,
        nivel: NivelAuditLog.WARN,
        mensagem: `Pagamento recebido depois de a inscrição expirar ou ser cancelada; ${foraDoPrazo.length} inscrição(ões) confirmada(s). Confira o limite de vagas.`,
        detalhes: { pagamentoId, inscricoes: foraDoPrazo.map((i) => i.id) },
      });
    }

    await this.notificarConfirmacao(pagamentoId);

    return { confirmado: true, pagamentoId };
  }

  async registrarEstorno(
    gatewayPaymentId: string,
    status: 'ESTORNADO' | 'CANCELADO' = 'ESTORNADO',
  ) {
    this.logger.warn(`Pagamento ${gatewayPaymentId} ${status.toLowerCase()}.`);

    await this.prisma.pagamento.updateMany({
      where: { gatewayPaymentId },
      data: {
        status:
          status === 'CANCELADO'
            ? StatusPagamento.CANCELADO
            : StatusPagamento.ESTORNADO,
      },
    });
  }

  /**
   * Envia os vouchers e notifica a comissão no painel admin.
   * Nunca propaga erro: a confirmação do pagamento já foi persistida.
   */
  private async notificarConfirmacao(pagamentoId: string) {
    try {
      const pagamento = await this.prisma.pagamento.findUnique({
        where: { id: pagamentoId },
      });
      if (!pagamento) return;

      const inscricoes = await this.prisma.inscricao.findMany({
        where: pagamento.pedidoId
          ? { pedidoId: pagamento.pedidoId }
          : { id: pagamento.inscricaoId! },
        include: INSCRICAO_COMPLETA_INCLUDE,
      });

      if (inscricoes.length === 0) return;

      const primeira = inscricoes[0];
      const evento = primeira.categoria.modalidade.evento;
      const comprador = primeira.cliente;
      const nomeComprador =
        comprador.pf?.nomeCompleto ||
        comprador.pj?.razaoSocial ||
        comprador.usuario.email;

      const valorTotal = Number(pagamento.valor);

      // Um comprovante por prova: o e-mail traz data, local e QR Code de um
      // evento so. Pedido comum tem um evento e sai um e-mail, como sempre.
      const porEvento = new Map<string, typeof inscricoes>();
      for (const insc of inscricoes) {
        const id = insc.categoria.modalidade.eventoId;
        porEvento.set(id, [...(porEvento.get(id) ?? []), insc]);
      }
      const totalTexto =
        porEvento.size > 1
          ? `${valorTotal.toFixed(2)} (total das ${porEvento.size} provas)`
          : valorTotal.toFixed(2);

      for (const doEvento of porEvento.values()) {
        const prova = doEvento[0].categoria.modalidade.evento;
        try {
          await this.emailService.enviarConfirmacaoInscricaoBatch({
            emailComprador: comprador.usuario.email,
            nomeComprador,
            nomeEvento: prova.nome,
            dataEvento: new Date(prova.dataInicio).toLocaleDateString('pt-BR'),
            localEvento: prova.local,
            cidadeEstado: `${prova.cidade}/${prova.estado}`,
            valorTotal: totalTexto,
            atletas: doEvento.map((insc) => ({
              inscricaoId: insc.id,
              nomeAtleta:
                insc.dependente?.nomeCompleto ||
                insc.atletaNome ||
                comprador.pf?.nomeCompleto ||
                'Atleta Esportivo',
              cpfAtleta:
                insc.dependente?.cpf || insc.atletaCpf || comprador.pf?.cpf || null,
              modalidade: insc.categoria.modalidade.nome,
              categoria: insc.categoria.nome,
              tamanhoCamisa: insc.tamanhoCamisa,
              numeroPeito: insc.numeroPeito,
              valor: valorTotal.toFixed(2),
            })),
          });
        } catch (err) {
          // O e-mail de uma prova nao pode segurar o da outra.
          this.logger.error(
            `Falha no comprovante de "${prova.nome}" do pagamento ${pagamentoId}: ${err}`,
          );
        }
      }

      const comissaoPercentual = percentualComissaoDoEvento(evento);
      // Na cobranca so da taxa o valor total ja e a comissao (mais a tarifa).
      const comissaoPlataforma =
        pagamento.naContaDaPlataforma && pagamento.comissaoPlataforma !== null
          ? Number(pagamento.comissaoPlataforma)
          : valorTotal * (comissaoPercentual / 100);
      if (comissaoPlataforma > 0) {
        this.notificacaoAdminService.notificarComissao(comissaoPlataforma, valorTotal);
      }
    } catch (err) {
      this.logger.error(
        `Falha ao notificar confirmação do pagamento ${pagamentoId}: ${err}`,
      );
    }
  }

  private validarMetodoAceitoPeloEvento(
    evento: { aceitaPix: boolean; aceitaCartao: boolean },
    metodo: MetodoPagamento,
  ) {
    if (metodo === MetodoPagamento.PIX && evento.aceitaPix === false) {
      throw new BadRequestException('Este evento não aceita pagamento via PIX.');
    }
    if (metodo === MetodoPagamento.CARTAO_CREDITO && evento.aceitaCartao === false) {
      throw new BadRequestException(
        'Este evento não aceita pagamento com cartão de crédito.',
      );
    }
    if (metodo !== MetodoPagamento.PIX && metodo !== MetodoPagamento.CARTAO_CREDITO) {
      throw new BadRequestException(
        'Método de pagamento não suportado. Utilize PIX ou cartão de crédito.',
      );
    }
  }

  private async descobrirSeEhPedido(refId: string): Promise<string | null> {
    try {
      const pedido = await this.prisma.pedido.findUnique({ where: { id: refId } });
      return pedido ? pedido.id : null;
    } catch {
      return null;
    }
  }

  private async getClienteIdOuFalhar(usuarioId: string): Promise<string> {
    const cliente = await this.prisma.cliente.findUnique({ where: { usuarioId } });
    if (!cliente) {
      throw new NotFoundException(
        'Complete seu perfil (PF ou PJ) antes de pagar uma inscrição.',
      );
    }
    return cliente.id;
  }
}
