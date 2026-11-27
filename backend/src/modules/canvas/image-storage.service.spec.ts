import { ImageStorageService } from './image-storage.service';
import { spawnSync } from 'child_process';
import { mkdtemp, readFile, rm, writeFile } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';

const upload = jest.fn().mockResolvedValue({ url: 'https://ik.imagekit.io/demo/canvas/image.png' });
jest.mock('@imagekit/nodejs', () => ({
  __esModule: true,
  default: jest.fn().mockImplementation(() => ({ files: { upload } })),
}));

describe('ImageStorageService', () => {
  beforeEach(() => { upload.mockClear(); process.env.UPLOAD_IMAGE_PRIVATE_KEY = 'test-key'; });
  it('uploads images and audio, transcodes WebM to MP4 and rejects other content', async () => {
    process.env.UPLOAD_IMAGE_PRIVATE_KEY = 'test-key';
    const service = new ImageStorageService();
    const dataUrl = `data:image/png;base64,${Buffer.from('image').toString('base64')}`;

    await expect(service.upload(dataUrl)).resolves.toBe('https://ik.imagekit.io/demo/canvas/image.png');
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ fileName: expect.stringMatching(/\.png$/) }));
    const audioUrl = `data:audio/mpeg;base64,${Buffer.from('audio').toString('base64')}`;
    await expect(service.upload(audioUrl)).resolves.toBe('https://ik.imagekit.io/demo/canvas/image.png');
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ fileName: expect.stringMatching(/\.mp3$/) }));
    const videoUrl = `data:video/webm;base64,${Buffer.from('video').toString('base64')}`;
    const transcode = jest.spyOn(service as any, 'transcodeWebm').mockResolvedValue(Buffer.from('mp4').toString('base64'));
    await expect(service.upload(videoUrl)).resolves.toBe('https://ik.imagekit.io/demo/canvas/image.png');
    expect(transcode).toHaveBeenCalled();
    expect(upload).toHaveBeenCalledWith(expect.objectContaining({ fileName: expect.stringMatching(/\.mp4$/) }));
    await expect(service.upload('data:text/plain;base64,aGVsbG8=')).rejects.toThrow('Invalid media data URL');
  });

  it('forwards supported frame rates and rejects invalid values before uploading', async () => {
    const service = new ImageStorageService();
    const transcode = jest.spyOn(service as any, 'transcodeWebm').mockResolvedValue('bXA0');
    for (const frameRate of [24, 25, 30, 50, 60]) {
      await service.upload('data:video/webm;base64,dmlkZW8=', frameRate);
      expect(transcode).toHaveBeenLastCalledWith('dmlkZW8=', frameRate);
    }
    const count = upload.mock.calls.length;
    for (const frameRate of [0, 29.97, 120, NaN, null, '30']) {
      await expect(service.upload('data:video/webm;base64,dmlkZW8=', frameRate as number)).rejects.toMatchObject({ status: 400 });
    }
    expect(upload).toHaveBeenCalledTimes(count);
  });

  it('encodes an actual high-rate WebM as the selected constant 30 fps MP4', async () => {
    const ffmpeg = require('ffmpeg-static') as string;
    const directory = await mkdtemp(join(tmpdir(), 'canvas-fps-test-'));
    try {
      const input = join(directory, 'input.webm');
      const generated = spawnSync(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=size=64x64:rate=120', '-t', '0.4', '-c:v', 'libvpx-vp9', input], { encoding: 'utf8' });
      expect(generated.status).toBe(0);
      const service = new ImageStorageService();
      await service.upload(`data:video/webm;base64,${(await readFile(input)).toString('base64')}`, 30);
      const output = join(directory, 'output.mp4');
      await writeFile(output, Buffer.from(upload.mock.calls.at(-1)![0].file, 'base64'));
      const probe = spawnSync(ffmpeg, ['-hide_banner', '-i', output], { encoding: 'utf8' });
      expect(probe.stderr).toMatch(/Video:.*\b30 fps\b/);
      expect(upload.mock.calls.at(-1)![0].fileName).toMatch(/\.mp4$/);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 15000);
});
