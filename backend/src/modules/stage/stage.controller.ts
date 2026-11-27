import { Body, Controller, Get, Param, Post, Query, Res, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import { StageStoreService, StageUpload } from './stage-store.service';

@Controller('stage')
export class StageController {
  constructor(private readonly stages: StageStoreService) {}

  @Get('get-state')
  load(@Query('canvasId') canvasId: string, @Query('nodeId') nodeId: string) {
    return this.stages.load(canvasId, nodeId);
  }

  @Post('save-state')
  save(@Body() body: { canvasId: string; nodeId: string; snapshot: Record<string, unknown>; expectedRevision: number; label?: string }) {
    return this.stages.save(body.canvasId, body.nodeId, body.snapshot, body.expectedRevision, body.label);
  }

  @Get('revisions')
  revisions(@Query('canvasId') canvasId: string, @Query('nodeId') nodeId: string) {
    return this.stages.revisions(canvasId, nodeId);
  }

  @Get('assets')
  assets(@Query('type') type?: string) { return this.stages.listAssets(type); }

  @Post('upload-asset')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 30 * 1024 * 1024, files: 1, fields: 3 } }))
  upload(@UploadedFile() file: StageUpload, @Body() body: { type: string; kind?: string; duration?: string }) {
    return this.stages.uploadAsset(file, body.type, body.kind, body.duration === undefined ? undefined : Number(body.duration));
  }

  @Get('assets/:id/content')
  async content(@Param('id') id: string, @Res() response: Response) {
    const asset = await this.stages.assetContent(id);
    response.type(asset.mimeType).setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    response.sendFile(asset.path);
  }
}
