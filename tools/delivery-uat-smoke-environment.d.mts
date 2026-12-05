export interface ListedEnvironment {
  id: string;
  projectId: string;
}

export function environmentTheRunCreated(
  created: { previous: unknown; environmentId?: string },
  options: { projectId?: string; listed: () => Promise<ListedEnvironment[]> }
): Promise<string>;
