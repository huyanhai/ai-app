import { HttpException } from '@nestjs/common';
import { PlatformFilter } from './platform.filter';

describe('PlatformFilter', () => {
  const responseMock = (path = '/internal/platform/v1/tools/canvas_apply_ops') => {
    const response = {
      status: jest.fn().mockReturnThis(),
      setHeader: jest.fn().mockReturnThis(),
      json: jest.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getResponse: () => response,
        getRequest: () => ({ path }),
      }),
    } as any;
    return { response, host };
  };

  it('returns an unexpected error message without exposing its stack', () => {
    const { response, host } = responseMock();

    new PlatformFilter().catch(new Error('upstream request failed'), host);

    expect(response.status).toHaveBeenCalledWith(500);
    expect(response.json).toHaveBeenCalledWith({
      code: 500,
      msg: 'upstream request failed',
    });
    expect(JSON.stringify(response.json.mock.calls)).not.toContain('at Object');
  });

  it('preserves an unexpected model error in the provider error envelope', () => {
    const { response, host } = responseMock('/internal/platform/v1/model/chat/completions');

    new PlatformFilter().catch(new Error('provider rejected the request'), host);

    expect(response.setHeader).toHaveBeenCalledWith('X-Agent-Error-Code', '500');
    expect(response.json).toHaveBeenCalledWith({
      error: { message: 'provider rejected the request', type: 'api_error' },
    });
  });

  it('keeps the fallback message when the error has no message', () => {
    const { response, host } = responseMock();

    new PlatformFilter().catch(new Error(''), host);

    expect(response.json).toHaveBeenCalledWith({
      code: 500,
      msg: '平台桥接内部错误',
    });
  });

  it('preserves the existing HttpException response message', () => {
    const { response, host } = responseMock();

    new PlatformFilter().catch(
      new HttpException({ message: 'invalid stage revision' }, 409),
      host,
    );

    expect(response.status).toHaveBeenCalledWith(409);
    expect(response.json).toHaveBeenCalledWith({
      code: 409,
      msg: 'invalid stage revision',
    });
  });
});
