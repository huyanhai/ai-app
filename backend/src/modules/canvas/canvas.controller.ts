import { Body, Controller, DefaultValuePipe, Delete, Get, Param, ParseBoolPipe, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { CanvasService, CanvasSnapshot, GenerationInput } from './canvas.service';
import { ImageStorageService } from './image-storage.service';

@Controller('canvas')
export class CanvasController {
  constructor(
    private readonly canvas: CanvasService,
    private readonly images: ImageStorageService,
  ) {}

  @Post('assets')
  async uploadAsset(@Body() body: { dataUrl: string; frameRate?: number }) {
    return { url: await this.images.upload(body.dataUrl, body.frameRate) };
  }

  @Get()
  list() {
    return this.canvas.list();
  }

  @Post()
  create(@Body() body: { title?: string }) {
    return this.canvas.create(body.title);
  }

  @Get('generations')
  allGenerations() {
    return this.canvas.allGenerations();
  }

  @Delete('generations')
  removeGenerations(@Body() body: { ids: string[] }) {
    return this.canvas.deleteGenerations(body.ids);
  }

  @Get(':id')
  get(@Param('id') id: string) {
    return this.canvas.get(id);
  }

  @Get(':id/graph')
  graph(@Param('id') id: string, @Query('after', new DefaultValuePipe(-1), ParseIntPipe) after: number) {
    return this.canvas.getGraph(id, after);
  }

  @Put(':id')
  save(@Param('id') id: string, @Body() body: CanvasSnapshot) {
    return this.canvas.save(id, body);
  }

  @Patch(':id/viewport')
  saveViewport(
    @Param('id') id: string,
    @Body() body: { x: number; y: number; zoom: number },
  ) {
    return this.canvas.saveViewport(id, body);
  }

  @Put(':id/title')
  rename(@Param('id') id: string, @Body() body: { title: string }) {
    return this.canvas.rename(id, body.title);
  }

  @Post(':id/duplicate')
  duplicate(@Param('id') id: string) {
    return this.canvas.duplicate(id);
  }

  @Delete(':id')
  remove(@Param('id') id: string) {
    return this.canvas.remove(id);
  }

  @Get(':id/generations')
  generations(
    @Param('id') id: string,
    @Query('nodeId') nodeId?: string,
    @Query('all', new DefaultValuePipe(false), ParseBoolPipe) all = false,
  ) {
    return this.canvas.generations(id, nodeId, all);
  }

  @Post(':id/generations')
  createGeneration(@Param('id') id: string, @Body() body: GenerationInput) {
    return this.canvas.createGeneration(id, body);
  }
}
