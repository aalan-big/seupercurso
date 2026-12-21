import { IsBoolean, IsNumber, IsOptional, Max, Min, ValidateIf } from 'class-validator';

export class ComissaoEventoDto {
  /** Null volta a usar a comissao do organizador. */
  @ValidateIf((o) => o.comissaoPercentual !== null)
  @IsNumber({ maxDecimalPlaces: 2 })
  @Min(0)
  @Max(100)
  comissaoPercentual: number | null;

  /** Levar a mesma comissao as outras provas de um combo ligado. */
  @IsOptional()
  @IsBoolean()
  aplicarNoCombo?: boolean;
}
