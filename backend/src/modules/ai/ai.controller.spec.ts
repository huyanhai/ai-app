import { Test, TestingModule } from '@nestjs/testing';
import { AiController } from './ai.controller';
import { AiService } from './ai.service';

describe('AiController', () => {
  let controller: AiController;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      controllers: [AiController],
      providers: [
        AiService,
        {
          provide: require('../models/models.service').ModelsService,
          useValue: {},
        },
        {
          provide: require('../canvas/agent-canvas.service').AgentCanvasService,
          useValue: {},
        },
        {
          provide: require('../canvas/image-storage.service').ImageStorageService,
          useValue: {},
        },
      ],
    }).compile();

    controller = module.get<AiController>(AiController);
  });

  it('should be defined', () => {
    expect(controller).toBeDefined();
  });
});
