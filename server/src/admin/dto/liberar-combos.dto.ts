import { IsBoolean } from 'class-validator';

export class LiberarCombosDto {
  @IsBoolean()
  liberado: boolean;
}
