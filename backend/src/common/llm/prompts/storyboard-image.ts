export const STORYBOARD_LAYOUT_RULE = '分镜图默认只呈现一个关键瞬间和单幅连续画面。只有用户明确要求多格、漫画、条漫、动作拆解或方案对比时才使用多格；多格仅用于审查与对比，不作为视频首帧。';

const SINGLE_FRAME_PROMPT = '每幅分镜图只呈现一个关键瞬间和一个连续画面，不把“下一秒”“随后”等动作节拍拆格；必须输出单幅、单镜头插画，禁止二格、四格、多格拼图、分镜表、角色设定表或三视图排版。角色三视图仅用于保持身份外观，不得复制其排版。';
const MULTI_FRAME_PROMPT = '按用户要求生成多格故事板，以清晰分格展示动作拆解、方案对比或连续叙事；保持各格角色身份、服装、场景和美术风格一致，不要擅自改为单幅。格子数量与排版以用户要求为准。';
const MULTI_FRAME_REQUEST = /多格|[二两三四六八九234689]格|九宫格|漫画|条漫|动作拆解|方案对比|故事板总览/;
const SINGLE_FRAME_REQUEST = /单幅|单镜头|单图|(?:不要|禁止|避免|取消|去除)[^，。；]{0,8}(?:多格|[二两三四六八九234689]格|九宫格)/;

export const storyboardImageLayoutPrompt = (prompt = '') =>
  !SINGLE_FRAME_REQUEST.test(prompt) && MULTI_FRAME_REQUEST.test(prompt)
    ? MULTI_FRAME_PROMPT
    : SINGLE_FRAME_PROMPT;
