import { store } from './store';
import type {
  AuthUser,
  Deployment,
  DevEnvironment,
  HarborProject,
  Image,
  TeamProject,
} from '../types';

export function getVisibleProjects(user: AuthUser): TeamProject[] {
  const projects = user.role === 'admin'
    ? store.getTeamProjects()
    : store.getTeamProjects().filter((project) => project.members.includes(user.id));
  return projects.map((project) => ({ ...project, members: [...project.members], namespaces: [...project.namespaces] }));
}

export function canAccessProject(user: AuthUser, projectId: string, action: 'read' | 'write'): boolean {
  const project = store.getTeamProjectById(projectId);
  if (!project) return false;
  if (user.role === 'admin') return true;
  if (!project.members.includes(user.id)) return false;
  if (action === 'write' && user.role !== 'developer') return false;
  return ['admin', 'developer', 'viewer'].includes(user.role);
}

export function resolveDeploymentProject(deployment: Deployment): TeamProject | undefined {
  const projects = store.getTeamProjects();
  if (deployment.projectId) {
    return projects.find((project) => project.id === deployment.projectId);
  }

  const namespaceMatches = projects.filter((project) => project.namespaces.includes(deployment.namespace));
  if (namespaceMatches.length === 1) return namespaceMatches[0];

  const harborMatches = projects.filter((project) => deployment.image.includes(`/${project.harborProjectId}/`));
  return harborMatches.length === 1 ? harborMatches[0] : undefined;
}

export function resolveImageProject(image: Image, harborProjects: HarborProject[]): TeamProject | undefined {
  const projects = store.getTeamProjects();
  const direct = projects.find(
    (project) => project.id === image.projectId || project.harborProjectId === image.projectId
  );
  if (direct) return direct;

  const harborProject = harborProjects.find((project) => project.id === image.projectId || project.name === image.projectId);
  if (harborProject) {
    const matches = projects.filter((project) => project.harborProjectId === harborProject.name);
    if (matches.length === 1) return matches[0];
  }

  const imageParts = image.fullName.split('/');
  const harborName = imageParts.length >= 2 ? imageParts[imageParts.length - 2] : '';
  const matches = projects.filter((project) => project.harborProjectId === harborName);
  return matches.length === 1 ? matches[0] : undefined;
}

export function canAccessEnvironment(
  user: AuthUser,
  environment: DevEnvironment,
  action: 'read' | 'write'
): boolean {
  if (user.role === 'admin') return true;
  if (environment.userId !== user.id) return false;
  return action === 'read' || user.role === 'developer';
}
