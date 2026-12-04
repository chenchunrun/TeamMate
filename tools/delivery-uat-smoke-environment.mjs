/**
 * The environment a smoke run that found none must stop before it ends.
 *
 * A first delivery that succeeds names the environment in the run's record. One
 * that fails never does, although it created the environment just the same, so
 * the project is asked then. `listed` answers the UAT environments the
 * developer may see; a list that cannot be read names nothing.
 */
export async function environmentTheRunCreated(created, { projectId, listed }) {
  if (created.previous !== null) return '';
  if (created.environmentId) return created.environmentId;
  if (!projectId || !listed) return '';
  const environments = await listed().catch(() => []);
  return (environments.find((item) => item.projectId === projectId) || {}).id || '';
}
