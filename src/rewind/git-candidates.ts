export function requireCompleteGitCandidates(
  result: { code: number; truncated: boolean; stdout: string; stderr?: string },
  action: string,
): string {
  if (result.code !== 0 || result.truncated) {
    const reason = result.truncated ? "Git 输出被截断" : result.stderr?.trim() || `exit ${result.code}`;
    throw new Error(`${action}：${reason}`);
  }
  return result.stdout;
}

export function parseGitPathList(output: string): string[] {
  return [...new Set(output.split("\0").filter(Boolean))];
}

export function collectGitCandidates(diffOutput: string, otherOutput: string, previousLarge: string[]): string[] {
  return [...new Set([...previousLarge, ...parseGitPathList(diffOutput), ...parseGitPathList(otherOutput)])];
}

export function needsFullCandidateScan(...results: { truncated: boolean }[]): boolean {
  return results.some((result) => result.truncated);
}
