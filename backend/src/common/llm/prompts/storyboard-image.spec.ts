import { storyboardImageLayoutPrompt } from './storyboard-image';

describe('storyboardImageLayoutPrompt', () => {
  it('uses a single frame by default and only honors explicit multi-frame requests', () => {
    expect(storyboardImageLayoutPrompt('企鹅爬上树，下一秒树枝断裂')).toContain('禁止二格、四格');
    expect(storyboardImageLayoutPrompt('生成四格动作拆解故事板')).toContain('按用户要求生成多格故事板');
    expect(storyboardImageLayoutPrompt('不要四格，改成单图')).toContain('必须输出单幅、单镜头插画');
  });
});
