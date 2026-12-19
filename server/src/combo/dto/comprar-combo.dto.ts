import {
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { AtletaManualDto } from '../../inscricao/dto/create-inscricao-batch.dto';

export class EtapaCompraDto {
  @IsUUID()
  eventoId: string;

  @IsUUID()
  categoriaId: string;

  @IsOptional()
  @IsBoolean()
  incluiCamisa?: boolean;

  @IsOptional()
  @IsString()
  tamanhoCamisa?: string;

  @IsOptional()
  @IsUUID()
  modeloCamisaId?: string;
}

/**
 * Um atleta por compra, informado uma vez: as inscricoes saem todas no mesmo
 * CPF por construcao. A distancia vem da opcao; por etapa so a categoria.
 */
export class ComprarComboDto {
  @IsUUID()
  opcaoId: string;

  @IsOptional()
  @IsUUID()
  dependenteId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AtletaManualDto)
  atleta?: AtletaManualDto;

  /// Um documento so, para o desconto de idoso ou PCD do combo inteiro.
  @IsOptional()
  @IsString()
  documentoIdosoUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(60, {
    message: 'O nome da equipe pode ter no máximo 60 caracteres.',
  })
  equipe?: string;

  @IsArray()
  @ArrayMinSize(2)
  @ValidateNested({ each: true })
  @Type(() => EtapaCompraDto)
  etapas: EtapaCompraDto[];
}
