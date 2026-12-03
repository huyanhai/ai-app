/** Hide only the exact context suffix appended by older director-stage clients. */
export function displayUserMessage(text: string): string {
  return text.replace(
    /\n\n@\[导演台\]\(node:[A-Za-z0-9_-]{1,128}\)\n当前任务范围：编辑该三维导演台，保留未涉及的场景内容。$/,
    "",
  );
}
