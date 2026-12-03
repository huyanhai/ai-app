import { parseStageMotionSearchRequest, searchStageMotions, stageMotionLibrary } from './stage-motions';
import type { StageAsset } from '../stage/stage-store.service';

const imported: StageAsset[] = [{
  id: 'motion-1', name: '自制跑步', type: 'motion', format: 'fbx',
  url: '/stage/assets/motion-1/content', duration: 2.5, createdAt: '2026-11-30T00:00:00Z',
}];

describe('stage motion library', () => {
  it('exposes the existing built-in motion catalog even without uploaded assets', () => {
    expect(stageMotionLibrary([])).toEqual({ presetCount: 6, importedCount: 0, total: 6, searchTool: 'stage_search_motions' });
    const result = searchStageMotions([], parseStageMotionSearchRequest({ nodeId: 'stage-1', query: '沿路径跑步' }));
    expect(result.total).toBeGreaterThan(0);
    expect(result.items[0]).toMatchObject({
      name: '沿路径跑步', source: 'preset', duration: 4,
      motionAssetId: 'dpa_886247fbae0e5c6d8c55b9aac2f15d77',
      motionUrl: '/api/motions/dpa_886247fbae0e5c6d8c55b9aac2f15d77',
    });
    expect(JSON.stringify(result)).not.toMatch(/fileUrl|x-signature|expiresAt/);
  });

  it('returns imported motion URLs and uploaded durations without routing their IDs through the preset proxy', () => {
    const result = searchStageMotions(imported, parseStageMotionSearchRequest({ nodeId: 'stage-1', query: '自制', kind: 'run' }));
    expect(result.items).toEqual([{ id: 'motion-1', name: '自制跑步', description: '我的动作', source: 'mine', kind: 'run', duration: 2.5, motionUrl: imported[0].url }]);
    expect(stageMotionLibrary(imported).importedCount).toBe(1);
  });

  it('paginates and searches descriptions with bounded result sizes', () => {
    const first = searchStageMotions([], parseStageMotionSearchRequest({ nodeId: 'stage-1', limit: 2 }));
    const second = searchStageMotions([], parseStageMotionSearchRequest({ nodeId: 'stage-1', limit: 2, offset: first.nextOffset! }));
    expect(first.items).toHaveLength(2);
    expect(second.items).toHaveLength(2);
    expect(second.items[0].id).not.toBe(first.items[0].id);
    const end = searchStageMotions([], parseStageMotionSearchRequest({ nodeId: 'stage-1', offset: first.total }));
    expect(end.items).toEqual([]);
    expect(end.nextOffset).toBeNull();
    const description = searchStageMotions([], parseStageMotionSearchRequest({ nodeId: 'stage-1', query: '站着摇晃身体祈祷' }));
    expect(description.items[0].name).toBe('祈祷');
    expect(() => parseStageMotionSearchRequest({ nodeId: '../stage', limit: 0 })).toThrow();
    expect(() => parseStageMotionSearchRequest({ nodeId: 'stage-1', limit: 51 })).toThrow();
    expect(() => parseStageMotionSearchRequest({ nodeId: 'stage-1', offset: -1 })).toThrow();
  });
});
