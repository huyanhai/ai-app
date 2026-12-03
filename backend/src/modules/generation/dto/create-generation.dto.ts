import { IsIn, IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class CreateGenerationDto {
  @IsOptional()
  @IsString()
  @IsNotEmpty()
  @MaxLength(80)
  workspaceId?: string;

  @IsIn(['image', 'video', 'music', 'audio'])
  kind: 'image' | 'video' | 'music' | 'audio';

  @IsString()
  @IsNotEmpty()
  prompt: string;

  @IsString()
  @IsNotEmpty()
  modelId: string;

  @IsString()
  @IsNotEmpty()
  modelName: string;

  @IsObject()
  config: Record<string, unknown>;

  @IsString()
  @IsOptional()
  referenceUrl?: string;
}
