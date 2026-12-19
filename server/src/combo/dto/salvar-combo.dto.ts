import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsDateString,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';

const QUANTIDADE = { message: 'A quantidade precisa ser um número inteiro.' };

export class OpcaoComboDto {
  /// Vazio = opcao nova.
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsNotEmpty({ message: 'Dê um nome para cada distância do combo.' })
  @MaxLength(60)
  nome: string;

  @IsBoolean()
  ativo: boolean;

  @IsOptional()
  @IsInt(QUANTIDADE)
  @Min(1, { message: 'A quantidade precisa ser pelo menos 1.' })
  quantidade?: number | null;

  /// Uma por evento, na mesma ordem de `eventoIds`.
  @IsArray()
  @IsUUID(undefined, {
    each: true,
    message: 'Escolha a distância de cada prova do combo.',
  })
  modalidadeIds: string[];
}

export class PrecoOpcaoDto {
  /// Preco de cada prova, na mesma ordem de `eventoIds`.
  @IsArray()
  @IsNumber(
    { maxDecimalPlaces: 2 },
    { each: true, message: 'Informe o preço de cada prova do combo.' },
  )
  @Min(0, { each: true, message: 'O preço não pode ser negativo.' })
  @Max(99999, { each: true, message: 'Preço alto demais.' })
  valores: number[];
}

export class LoteComboDto {
  /// Vazio = lote novo.
  @IsOptional()
  @IsUUID()
  id?: string;

  @IsString()
  @IsNotEmpty({ message: 'Dê um nome para cada lote do combo.' })
  @MaxLength(60)
  nome: string;

  @IsOptional()
  @IsInt(QUANTIDADE)
  @Min(1, { message: 'A quantidade precisa ser pelo menos 1.' })
  quantidade?: number | null;

  @IsDateString({}, { message: 'Informe o início da venda do lote.' })
  inicioVenda: string;

  @IsDateString({}, { message: 'Informe o fim da venda do lote.' })
  fimVenda: string;

  /// Um por opcao, na mesma ordem de `opcoes`.
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PrecoOpcaoDto)
  precos: PrecoOpcaoDto[];
}

/** O combo inteiro, como esta na tela: salva tudo de uma vez ou nada. */
export class SalvarComboDto {
  @IsString()
  @IsNotEmpty({ message: 'Dê um nome para o combo.' })
  @MaxLength(80, { message: 'O nome pode ter no máximo 80 caracteres.' })
  nome: string;

  @IsOptional()
  @IsString()
  @MaxLength(1000, {
    message: 'A descrição pode ter no máximo 1000 caracteres.',
  })
  descricao?: string | null;

  /// Percentual sobre o combo inteiro. Vazio = sem desconto.
  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1, { message: 'O desconto do idoso precisa ser pelo menos 1%.' })
  @Max(99, { message: 'O desconto do idoso pode ser no máximo 99%.' })
  descontoIdoso?: number | null;

  @IsOptional()
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(1, { message: 'O desconto PCD precisa ser pelo menos 1%.' })
  @Max(99, { message: 'O desconto PCD pode ser no máximo 99%.' })
  descontoPcd?: number | null;

  @IsArray()
  @ArrayMinSize(2, { message: 'Escolha pelo menos duas provas.' })
  @ArrayMaxSize(10, { message: 'O combo pode ter no máximo 10 provas.' })
  @ArrayUnique({ message: 'A mesma prova está duas vezes no combo.' })
  @IsUUID(undefined, { each: true })
  eventoIds: string[];

  @IsArray()
  @ArrayMinSize(1, { message: 'Cadastre pelo menos uma distância.' })
  @ArrayMaxSize(20, { message: 'O combo pode ter no máximo 20 distâncias.' })
  @ValidateNested({ each: true })
  @Type(() => OpcaoComboDto)
  opcoes: OpcaoComboDto[];

  @IsArray()
  @ArrayMinSize(1, { message: 'Cadastre pelo menos um lote com os preços.' })
  @ArrayMaxSize(20, { message: 'O combo pode ter no máximo 20 lotes.' })
  @ValidateNested({ each: true })
  @Type(() => LoteComboDto)
  lotes: LoteComboDto[];
}

export class AtivarComboDto {
  @IsBoolean()
  ativo: boolean;
}
