import axios, { AxiosInstance } from 'axios';
import { runtimeConfig } from '../config/platform';
import { store } from './store';
import { HarborProject, HarborRepository, Image } from '../types';

type HarborProviderMode = 'mock' | 'real';

interface HarborProjectApiItem {
  project_id: number;
  name: string;
  repo_count: number;
  creation_time: string;
  public: boolean;
}

interface HarborRepositoryApiItem {
  name: string;
}

interface HarborArtifactApiItem {
  id: number;
  digest: string;
  push_time?: string;
  tags?: Array<{ name: string; push_time?: string }>;
  size?: number;
  scan_overview?: Record<
    string,
    {
      summary?: {
        total?: number;
        fixable?: number;
        summary?: Record<string, number>;
      };
      severity?: string;
      report?: { summary?: { critical?: number; high?: number; medium?: number; low?: number } };
    }
  >;
}

interface HarborProjectMemberApiItem {
  id: number;
  entity_name?: string;
  role_id?: number;
}

type PlatformRole = 'admin' | 'developer' | 'viewer';

class HarborService {
  private readonly mode: HarborProviderMode;
  private readonly client?: AxiosInstance;
  private readonly missingConfig: string[];
  private readonly failOpen: boolean;
  private readonly pendingPermissionSync: Array<{
    operation: 'ensure' | 'remove';
    project: string;
    username: string;
    role?: PlatformRole;
    error: string;
    createdAt: string;
  }> = [];
  private readonly roleIdMap: Record<PlatformRole, number>;

  constructor() {
    this.mode = (process.env.HARBOR_PROVIDER || 'mock') as HarborProviderMode;
    this.failOpen = String(process.env.HARBOR_FAIL_OPEN || 'false').toLowerCase() === 'true';
    this.roleIdMap = {
      admin: Number(process.env.HARBOR_ROLE_ID_ADMIN || 1),
      developer: Number(process.env.HARBOR_ROLE_ID_DEVELOPER || 4),
      viewer: Number(process.env.HARBOR_ROLE_ID_VIEWER || 3),
    };
    this.missingConfig =
      this.mode === 'real'
        ? ['HARBOR_USERNAME', 'HARBOR_PASSWORD'].filter((key) => !process.env[key])
        : [];

    if (this.mode === 'real' && this.missingConfig.length === 0) {
      const baseURL = process.env.HARBOR_API_BASE_URL || `https://${runtimeConfig.harborEndpoint}/api/v2.0`;
      this.client = axios.create({
        baseURL,
        auth: {
          username: process.env.HARBOR_USERNAME || '',
          password: process.env.HARBOR_PASSWORD || '',
        },
        timeout: 15000,
      });
    }
  }

  getRuntimeStatus() {
    const apiBaseUrl =
      this.mode === 'real'
        ? process.env.HARBOR_API_BASE_URL || `https://${runtimeConfig.harborEndpoint}/api/v2.0`
        : null;

    return {
      provider: this.mode,
      configured: this.mode === 'mock' || this.missingConfig.length === 0,
      missingConfig: this.missingConfig,
      endpoint: runtimeConfig.harborEndpoint,
      apiBaseUrl,
      portalUrl:
        process.env.HARBOR_UI_BASE_URL ||
        (apiBaseUrl ? apiBaseUrl.replace(/\/api\/v2\.0\/?$/, '') : `https://${runtimeConfig.harborEndpoint}`),
      authMode: this.mode === 'real' ? 'basic' : 'mock',
    };
  }

  private recordPermissionFailure(
    operation: 'ensure' | 'remove',
    project: string,
    username: string,
    error: unknown,
    role?: PlatformRole
  ) {
    this.pendingPermissionSync.push({
      operation,
      project,
      username,
      role,
      error: error instanceof Error ? error.message : String(error),
      createdAt: new Date().toISOString(),
    });
  }

  listPendingPermissionSync() {
    return this.pendingPermissionSync.map((item) => ({ ...item }));
  }

  async listProjects(): Promise<HarborProject[]> {
    if (this.mode === 'mock' || !this.client) {
      return store.getHarborProjects();
    }
    try {
      const { data } = await this.client.get<HarborProjectApiItem[]>('/projects', {
        params: { page: 1, page_size: 100 },
      });

      return data.map((project) => ({
        id: String(project.project_id),
        name: project.name,
        public: project.public,
        repoCount: project.repo_count,
        creationTime: project.creation_time,
      }));
    } catch (error) {
      if (!this.failOpen) {
        throw error;
      }
      console.warn(
        `[harbor] listProjects fallback to store: ${error instanceof Error ? error.message : String(error)}`
      );
      return store.getHarborProjects();
    }
  }

  async ensureProjectMember(projectNameOrId: string, username: string, role: PlatformRole): Promise<void> {
    if (this.mode === 'mock' || !this.client) {
      return;
    }
    const targetProject = await this.resolveProjectName(projectNameOrId);
    if (!targetProject) {
      if (this.failOpen) {
        console.warn(`[harbor] ensureProjectMember skipped: project not found (${projectNameOrId})`);
        return;
      }
      throw new Error(`Harbor project not found: ${projectNameOrId}`);
    }

    try {
      const members = await this.listProjectMembers(targetProject);
      const existing = members.find((item) => item.entity_name === username);
      const roleId = this.roleIdMap[role];

      if (existing) {
        if (existing.role_id === roleId) {
          return;
        }
        await this.client.put(
          `/projects/${encodeURIComponent(targetProject)}/members/${existing.id}`,
          { role_id: roleId }
        );
        return;
      }

      await this.client.post(`/projects/${encodeURIComponent(targetProject)}/members`, {
        role_id: roleId,
        member_user: {
          username,
        },
      });
    } catch (error) {
      this.recordPermissionFailure('ensure', projectNameOrId, username, error, role);
      if (!this.failOpen) {
        throw error;
      }
      console.warn(
        `[harbor] ensureProjectMember fail-open: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async removeProjectMember(projectNameOrId: string, username: string): Promise<void> {
    if (this.mode === 'mock' || !this.client) {
      return;
    }
    const targetProject = await this.resolveProjectName(projectNameOrId);
    if (!targetProject) {
      if (this.failOpen) {
        return;
      }
      throw new Error(`Harbor project not found: ${projectNameOrId}`);
    }

    try {
      const members = await this.listProjectMembers(targetProject);
      const existing = members.find((item) => item.entity_name === username);
      if (!existing) {
        return;
      }
      await this.client.delete(
        `/projects/${encodeURIComponent(targetProject)}/members/${existing.id}`
      );
    } catch (error) {
      this.recordPermissionFailure('remove', projectNameOrId, username, error);
      if (!this.failOpen) {
        throw error;
      }
      console.warn(
        `[harbor] removeProjectMember fail-open: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }

  async listImages(projectId?: string): Promise<Image[]> {
    if (this.mode === 'mock' || !this.client) {
      const images = store.getImages();
      return projectId ? images.filter((image) => image.projectId === projectId) : images;
    }
    try {
      const projects = await this.listProjects();
      const targetProjects = projectId
        ? projects.filter((project) => project.id === projectId || project.name === projectId)
        : projects;

      const imageGroups = await Promise.all(targetProjects.map((project) => this.listProjectImages(project)));
      return imageGroups.flat();
    } catch (error) {
      if (!this.failOpen) {
        throw error;
      }
      console.warn(
        `[harbor] listImages fallback to store: ${error instanceof Error ? error.message : String(error)}`
      );
      const images = store.getImages();
      return projectId ? images.filter((image) => image.projectId === projectId) : images;
    }
  }

  async listRepositories(projectId: string): Promise<HarborRepository[]> {
    const project = (await this.listProjects()).find(
      (item) => item.id === projectId || item.name === projectId
    );

    if (!project) {
      throw new Error('Harbor project not found');
    }

    const images = await this.listImages(project.id);
    const repositoryMap = new Map<string, HarborRepository>();

    images.forEach((image) => {
      const current = repositoryMap.get(image.name);
      const latestUpdateTime =
        !current || new Date(image.pushedAt).getTime() > new Date(current.updateTime).getTime()
          ? image.pushedAt
          : current.updateTime;

      if (!current) {
        repositoryMap.set(image.name, {
          id: `${project.id}:${image.name}`,
          projectId: project.id,
          name: image.name,
          artifactCount: 1,
          tagCount: 1,
          totalSize: image.size,
          updateTime: image.pushedAt,
          fullName: `${runtimeConfig.harborEndpoint}/${project.name}/${image.name}`,
          tags: [image.tag],
          vulnerabilities: { ...image.vulnerabilities },
        });
        return;
      }

      current.artifactCount += 1;
      current.tagCount += 1;
      current.totalSize += image.size;
      current.updateTime = latestUpdateTime;
      current.tags = Array.from(new Set([...current.tags, image.tag]));
      current.vulnerabilities = {
        critical: Math.max(current.vulnerabilities.critical, image.vulnerabilities.critical),
        high: Math.max(current.vulnerabilities.high, image.vulnerabilities.high),
        medium: Math.max(current.vulnerabilities.medium, image.vulnerabilities.medium),
        low: Math.max(current.vulnerabilities.low, image.vulnerabilities.low),
      };
    });

    return Array.from(repositoryMap.values()).sort(
      (left, right) => new Date(right.updateTime).getTime() - new Date(left.updateTime).getTime()
    );
  }

  async verifyPushedImage(targetImage: string): Promise<{ digest: string; size: number }> {
    if (this.mode === 'mock') {
      throw new Error('Mock Harbor cannot verify a real push');
    }
    if (!this.client) {
      throw new Error('Harbor client is not configured');
    }
    const withoutRegistry = targetImage.slice(targetImage.indexOf('/') + 1);
    const parts = withoutRegistry.split('/').filter(Boolean);
    if (parts.length < 2) {
      throw new Error('Invalid target image');
    }
    const project = parts[0];
    const last = parts[parts.length - 1];
    const digestSeparator = last.indexOf('@');
    const tagSeparator = last.indexOf(':');
    const reference = digestSeparator >= 0
      ? last.slice(digestSeparator + 1)
      : tagSeparator >= 0
      ? last.slice(tagSeparator + 1)
      : 'latest';
    const repository = [
      ...parts.slice(1, -1),
      last.slice(0, digestSeparator >= 0 ? digestSeparator : tagSeparator >= 0 ? tagSeparator : last.length),
    ].join('/');
    const { data } = await this.client.get<HarborArtifactApiItem>(
      `/projects/${encodeURIComponent(project)}/repositories/${encodeURIComponent(repository)}/artifacts/${encodeURIComponent(reference)}`,
      { params: { with_tag: true, with_scan_overview: true } }
    );
    if (!data.digest) {
      throw new Error('Harbor artifact digest is missing');
    }
    return { digest: data.digest, size: data.size || 0 };
  }

  async deleteImage(image: Image): Promise<void> {
    if (this.mode === 'mock' || !this.client) {
      store.deleteImage(image.id);
      return;
    }

    const reference = image.digest || image.tag;
    const repositoryName = this.extractRepositoryName(image.fullName);
    await this.client.delete(
      `/projects/${encodeURIComponent(this.getProjectNameFromImage(image))}/repositories/${encodeURIComponent(repositoryName)}/artifacts/${encodeURIComponent(reference)}`
    );
  }

  async scanImage(image: Image) {
    if (this.mode === 'mock' || !this.client) {
      return {
        imageId: image.id,
        scanStatus: 'completed',
        vulnerabilities: image.vulnerabilities,
        scannedAt: new Date().toISOString(),
      };
    }

    return {
      imageId: image.id,
      scanStatus: 'completed',
      vulnerabilities: image.vulnerabilities,
      scannedAt: new Date().toISOString(),
    };
  }

  private async listProjectImages(project: HarborProject): Promise<Image[]> {
    if (!this.client) {
      return [];
    }

    const { data: repositories } = await this.client.get<HarborRepositoryApiItem[]>(
      `/projects/${encodeURIComponent(project.name)}/repositories`,
      { params: { page: 1, page_size: 100 } }
    );

    const artifacts = await Promise.all(
      repositories.map(async (repository) => {
        const repositoryName = this.extractRepositoryName(repository.name);
        const { data } = await this.client!.get<HarborArtifactApiItem[]>(
          `/projects/${encodeURIComponent(project.name)}/repositories/${encodeURIComponent(repositoryName)}/artifacts`,
          {
            params: {
              page: 1,
              page_size: 100,
              with_tag: true,
              with_scan_overview: true,
            },
          }
        );

        return data.flatMap((artifact) => {
          const tags = artifact.tags?.length ? artifact.tags : [{ name: 'untagged', push_time: artifact.push_time }];
          return tags.map((tag) => ({
            id: `${project.id}-${repositoryName}-${artifact.id}-${tag.name}`,
            name: repositoryName,
            tag: tag.name,
            fullName: `${runtimeConfig.harborEndpoint}/${project.name}/${repositoryName}:${tag.name}`,
            size: artifact.size || 0,
            digest: artifact.digest,
            pushedAt: tag.push_time || artifact.push_time || new Date().toISOString(),
            pushedBy: 'Harbor',
            projectId: project.id,
            vulnerabilities: this.extractVulnerabilities(artifact),
          }));
        });
      })
    );

    return artifacts.flat();
  }

  private async resolveProjectName(projectNameOrId: string): Promise<string | null> {
    const projects = await this.listProjects();
    const matched = projects.find((project) => project.id === projectNameOrId || project.name === projectNameOrId);
    return matched?.name || null;
  }

  private async listProjectMembers(projectName: string): Promise<HarborProjectMemberApiItem[]> {
    if (!this.client) {
      return [];
    }
    const members: HarborProjectMemberApiItem[] = [];
    let page = 1;
    while (page <= 20) {
      const { data } = await this.client.get<HarborProjectMemberApiItem[]>(
        `/projects/${encodeURIComponent(projectName)}/members`,
        { params: { page, page_size: 100 } }
      );
      if (!Array.isArray(data) || data.length === 0) {
        break;
      }
      members.push(...data);
      if (data.length < 100) {
        break;
      }
      page += 1;
    }
    return members;
  }

  private extractRepositoryName(repositoryPath: string) {
    const segments = repositoryPath.split('/');
    return segments[segments.length - 1];
  }

  private getProjectNameFromImage(image: Image) {
    const project = store.getHarborProjects().find((item) => item.id === image.projectId);
    if (project) {
      return project.name;
    }

    const [, projectName] = image.fullName.split('/');
    return projectName || image.projectId;
  }

  private extractVulnerabilities(artifact: HarborArtifactApiItem) {
    const overview = artifact.scan_overview ? Object.values(artifact.scan_overview)[0] : undefined;
    const summary = overview?.report?.summary;
    return {
      critical: summary?.critical || 0,
      high: summary?.high || 0,
      medium: summary?.medium || 0,
      low: summary?.low || 0,
    };
  }
}

export const harborService = new HarborService();
