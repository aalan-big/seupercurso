import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { Genero } from '../../generated/prisma/enums';
import { IsCPF } from '../../common/validators/is-cpf.validator';

export class AtletaManualDto {
  @IsString()
  @IsNotEmpty({ message: 'Nome completo do atleta é obrigatório.' })
  nomeCompleto: string;

  @IsString()
  @IsNotEmpty({ message: 'CPF do atleta é obrigatório.' })
  @IsCPF()
  cpf: string;

  @IsDateString({}, { message: 'Data de nascimento do atleta é inválida.' })
  @IsNotEmpty({ message: 'Data de nascimento do atleta é obrigatória.' })
  dataNascimento: string;

  @IsEnum(Genero, { message: 'Gênero do atleta é inválido.' })
  genero: Genero;

  @IsBoolean()
  @IsOptional()
  pcd?: boolean;
}

export class CreateInscricaoItemDto {
  @IsUUID()
  categoriaId: string;

  @IsUUID()
  loteId: string;

  @IsOptional()
  @IsString()
  tamanhoCamisa?: string;

  @IsOptional()
  @IsBoolean()
  incluiCamisa?: boolean;

  @IsOptional()
  @IsUUID()
  modeloCamisaId?: string;

  @IsOptional()
  @IsString()
  cupomCodigo?: string;

  @IsOptional()
  @IsUUID()
  dependenteId?: string;

  @IsOptional()
  @ValidateNested()
  @Type(() => AtletaManualDto)
  atleta?: AtletaManualDto;

  /// Caminho devolvido por POST /inscricoes/documento-idoso. Exigido quando o
  /// evento aplica o desconto do idoso e este atleta tem 60+ na data da prova.
  @IsOptional()
  @IsString()
  documentoIdosoUrl?: string;

  /// Matrícula do servidor público, caso a categoria ou o evento tenha isenção
  @IsOptional()
  @IsString()
  matriculaServidor?: string;

  /// Contrato/crachá do funcionário da empresa organizadora, quando o evento
  /// tem desconto para funcionários. Não acumula com cupom nem idoso.
  @IsOptional()
  @IsString()
  matriculaFuncionario?: string;

  /// Equipe/assessoria do atleta, opcional e livre. So identificacao.
  @IsOptional()
  @IsString()
  @MaxLength(60, { message: 'O nome da equipe pode ter no máximo 60 caracteres.' })
  equipe?: string;
}

export class CreateInscricaoBatchDto {
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => CreateInscricaoItemDto)
  items: CreateInscricaoItemDto[];
}
