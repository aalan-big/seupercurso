import {
  IsBoolean,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class CriarSorteioDto {
  @IsString()
  @IsNotEmpty({ message: 'Informe o brinde.' })
  @MaxLength(80, {
    message: 'O nome do brinde pode ter no máximo 80 caracteres.',
  })
  brinde: string;

  /** Quantas unidades do brinde: sai um ganhador por vez ate completar. */
  @IsOptional()
  @IsInt({ message: 'A quantidade precisa ser um número inteiro.' })
  @Min(1, { message: 'A quantidade mínima é 1.' })
  @Max(500, { message: 'A quantidade máxima é 500.' })
  quantidade?: number;

  /** Filtro opcional: so concorre quem esta nesta modalidade. */
  @IsOptional()
  @IsUUID()
  modalidadeId?: string;

  /** Filtro opcional: so concorre quem esta nesta categoria. */
  @IsOptional()
  @IsUUID()
  categoriaId?: string;

  /** Quem ja ganhou outro brinde do evento fica de fora (padrao: sim). */
  @IsOptional()
  @IsBoolean()
  excluirGanhadoresAnteriores?: boolean;
}
