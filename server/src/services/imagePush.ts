import { spawn } from 'child_process';
import { v4 as uuidv4 } from 'uuid';
import { runtimeConfig } from '../config/platform';
import { store } from './store';
import { harborService } from './harbor';
import type { ImagePushPrecheckReport, ImagePushTask } from '../types';
import { operationOrchestrator } from './operations/orchestrator';


type ImagePushProvider = 'mock' | 'docker-cli' | 'workstation-agent';

interface CreatePushTaskInput {
  sourceImage: string;
  targetProject: string;
  targetProjectName?: string;
  targetName: string;
  targetTag: string;
  requestedByUserId: string;
  requestedByName: string;
  environmentId?: string;
}

type ImagePushTaskListener = (task: ImagePushTask) => void;

class ImagePushService {
  private readonly provider: ImagePushProvider;
  private readonly tasks = new Map<string, ImagePushTask>();
  private readonly maxPushAttempts: number;
  private readonly kindImageLoadEnabled: boolean;
  private taskListener?: ImagePushTaskListener;

  private appendTaskLog(task: ImagePushTask, message: string) {
    // Keep API payload JSON-safe by removing control characters from command output.
    const sanitized = String(message)
      .replace(/[\p{Cc}\p{Cf}]/gu, '')
      .trim();
    if (!sanitized) {
      return;
    }
    task.logs.push(sanitized);
  }

  private resolvePushTargetImage(targetImage: string) {
    const publicEndpoint = runtimeConfig.harborEndpoint;
    const pushEndpoint = runtimeConfig.harborPushEndpoint || publicEndpoint;
    if (!targetImage.startsWith(`${publicEndpoint}/`) || pushEndpoint === publicEndpoint) {
      return targetImage;
    }
    return `${pushEndpoint}/${targetImage.slice(publicEndpoint.length + 1)}`;
  }

  constructor() {
    this.provider = (process.env.IMAGE_PUSH_PROVIDER || 'mock') as ImagePushProvider;
    const configuredAttempts = Number(process.env.IMAGE_PUSH_MAX_ATTEMPTS || '3');
    this.maxPushAttempts = Number.isFinite(configuredAttempts) && configuredAttempts > 0
      ? Math.floor(configuredAttempts)
      : 3;
    this.kindImageLoadEnabled = String(process.env.IMAGE_PUSH_KIND_LOAD || 'true').toLowerCase() !== 'false';
    operationOrchestrator.setReconciler('image.push', async (operation) => {
      const targetImage = String(operation.request.targetImage || '');
      try {
        const artifact = await harborService.verifyPushedImage(targetImage);
        return {
          outcome: 'succeeded' as const,
          result: { digest: artifact.digest, size: artifact.size, verifiedBy: 'harbor' },
        };
      } catch (error) {
        return {
          outcome: 'blocked' as const,
          error: {
            code: 'harbor_reconciliation_failed',
            message: error instanceof Error ? error.message : 'Harbor reconciliation failed',
            retryable: true as const,
          },
        };
      }
    });
  }

  getRuntimeStatus() {
    return {
      provider: this.provider,
      configured: true,
      missingConfig: [] as string[],
      endpoint: runtimeConfig.harborEndpoint,
      authMode: this.provider === 'docker-cli'
        ? 'docker-login'
        : this.provider === 'workstation-agent'
        ? 'workstation-agent'
        : 'mock',
    };
  }

  async runSelfCheck() {
    if (this.provider === 'mock') {
      return {
        status: 'skipped' as const,
        details: '当前使用 mock provider，未执行真实 Docker 推送链路检查。',
      };
    }

    if (this.provider === 'workstation-agent') {
      if (!operationOrchestrator.hasDispatcher()) {
        return {
          status: 'failed' as const,
          details: '未注册开发机推送执行器，无法派发镜像推送任务。',
        };
      }
      return {
        status: 'passed' as const,
        details: '开发机推送执行器已注册，可派发镜像推送任务。',
      };
    }

    try {
      const dockerVersion = await this.runProbeCommand('docker', ['--version']);
      return {
        status: 'passed' as const,
        details: `Docker CLI 可用: ${dockerVersion.trim()}`,
      };
    } catch (error) {
      return {
        status: 'failed' as const,
        details: error instanceof Error ? error.message : 'Docker CLI 检查失败',
      };
    }
  }

  listTasks() {
    return Array.from(this.tasks.values()).sort(
      (left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime()
    );
  }

  getTask(id: string) {
    return this.tasks.get(id);
  }

  getProvider() {
    return this.provider;
  }

  async restoreOperations(): Promise<void> {
    const operations = operationOrchestrator.listOperations().filter((operation) => operation.type === 'image.push');
    for (const operation of operations) {
      const taskId = String(operation.request.taskId || '');
      if (!taskId) continue;
      let task = this.tasks.get(taskId);
      if (!task) {
        task = {
          id: taskId,
          provider: operation.executionTarget === 'agent' ? 'workstation-agent' : 'docker-cli',
          status: 'queued',
          sourceImage: String(operation.request.sourceImage || ''),
          targetProject: String(operation.request.targetProject || operation.projectId),
          targetName: String(operation.request.targetName || ''),
          targetTag: String(operation.request.targetTag || ''),
          targetImage: String(operation.request.targetImage || ''),
          logs: [],
          createdBy: String(operation.request.requestedByName || operation.createdBy),
          createdAt: String(operation.request.taskCreatedAt || operation.createdAt),
          environmentId: operation.environmentId,
          operationId: operation.id,
        };
        this.tasks.set(taskId, task);
      }
      task.operationId = operation.id;
      task.attemptCount = operation.attempt;

      if (operation.status === 'failed' || operation.status === 'cancelled') {
        task.status = 'failed';
        task.error = operation.error?.message || '推送任务已终止';
        task.completedAt = operation.completedAt;
      } else if (operation.status === 'succeeded') {
        const logs = operation.result?.logs;
        if (Array.isArray(logs)) logs.map(String).forEach((line) => this.appendTaskLog(task, line));
        if (!task.imageId) {
          try {
            const artifact = await harborService.verifyPushedImage(task.targetImage);
            const image = store.createImage({
              name: task.targetName,
              tag: task.targetTag,
              fullName: task.targetImage,
              size: artifact.size,
              digest: artifact.digest,
              pushedBy: task.createdBy,
              projectId: task.targetProject,
              vulnerabilities: { critical: 0, high: 0, medium: 0, low: 0 },
            });
            task.imageId = image.id;
            store.addActivityLog({
              userId: operation.createdBy,
              userName: task.createdBy,
              action: '恢复镜像推送结果',
              resource: '镜像',
              resourceId: image.id,
              details: `恢复镜像推送结果 ${image.fullName}`,
              type: 'success',
            });
          } catch (error) {
            task.status = 'running';
            task.error = error instanceof Error ? error.message : '镜像推送结果恢复失败';
            this.notifyTaskUpdated(task);
            continue;
          }
        }
        task.status = 'succeeded';
        task.completedAt = operation.completedAt || new Date().toISOString();
        task.error = undefined;
      } else if (task.status !== 'queued') {
        task.status = 'running';
      }
      this.notifyTaskUpdated(task);
    }
  }

  setTaskListener(listener: ImagePushTaskListener) {
    this.taskListener = listener;
  }

  private notifyTaskUpdated(task: ImagePushTask) {
    this.taskListener?.(task);
  }

  /** The project as the registry knows it, when the registry is real; nothing is asked behind mocks. */
  private async findProjectInRegistry(targetProject: string) {
    if (harborService.getRuntimeStatus().provider !== 'real') return undefined;
    try {
      return (await harborService.listProjects()).find(
        (item) => item.id === targetProject || item.name === targetProject
      );
    } catch {
      // A registry that cannot answer leaves the check to the catalog's verdict.
      return undefined;
    }
  }

  async runPushPrecheck(input: {
    sourceImage: string;
    targetProject: string;
    targetName: string;
    targetTag: string;
  }): Promise<ImagePushPrecheckReport> {
    const checks: ImagePushPrecheckReport['checks'] = [];

    if (!input.sourceImage.trim()) {
      checks.push({
        id: 'source-image',
        name: '源镜像格式',
        status: 'failed',
        detail: '源镜像不能为空',
      });
    } else {
      checks.push({
        id: 'source-image',
        name: '源镜像格式',
        status: 'passed',
        detail: `源镜像: ${input.sourceImage}`,
      });
    }

    const imageNamePattern = /^[a-z0-9]+(?:[._-][a-z0-9]+)*$/;
    const tagPattern = /^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$/;
    checks.push({
      id: 'target-name',
      name: '目标镜像名称',
      status: imageNamePattern.test(input.targetName) ? 'passed' : 'failed',
      detail: imageNamePattern.test(input.targetName)
        ? `目标名称合法: ${input.targetName}`
        : '目标名称仅允许小写字母、数字及 . _ -',
    });
    checks.push({
      id: 'target-tag',
      name: '目标标签格式',
      status: tagPattern.test(input.targetTag) ? 'passed' : 'failed',
      detail: tagPattern.test(input.targetTag)
        ? `目标标签合法: ${input.targetTag}`
        : '目标标签格式不合法',
    });

    const catalogued = store.getHarborProjects().find(
      (item) => item.id === input.targetProject || item.name === input.targetProject
    );
    // The platform's catalog is a fixed list; a project created in the registry
    // since is still there to push to.
    const project = catalogued || (await this.findProjectInRegistry(input.targetProject));
    checks.push({
      id: 'target-project',
      name: 'Harbor 目标项目',
      status: project ? 'passed' : 'failed',
      detail: project ? `目标项目可用: ${project.name}` : '目标 Harbor 项目不存在',
    });

    if (this.provider === 'docker-cli') {
      try {
        const dockerVersion = await this.runProbeCommand('docker', ['--version']);
        checks.push({
          id: 'docker-cli',
          name: 'Docker CLI 可用性',
          status: 'passed',
          detail: dockerVersion.trim(),
        });
      } catch (error) {
        checks.push({
          id: 'docker-cli',
          name: 'Docker CLI 可用性',
          status: 'failed',
          detail: error instanceof Error ? error.message : 'Docker CLI 检查失败',
        });
      }

      if (process.env.HARBOR_USERNAME && process.env.HARBOR_PASSWORD) {
        checks.push({
          id: 'harbor-credentials',
          name: 'Harbor 凭据检查',
          status: 'passed',
          detail: '检测到 HARBOR_USERNAME/HARBOR_PASSWORD，将在推送前执行 docker login',
        });
      } else {
        checks.push({
          id: 'harbor-credentials',
          name: 'Harbor 凭据检查',
          status: 'warning',
          detail: '未检测到 HARBOR_USERNAME/HARBOR_PASSWORD，将依赖当前工作站已有 docker login 会话',
        });
      }
    } else if (this.provider === 'workstation-agent') {
      checks.push({
        id: 'provider-mode',
        name: '推送 provider 模式',
        status: 'passed',
        detail: '当前为 workstation-agent provider，将把推送任务派发至开发机执行',
      });
      checks.push({
        id: 'agent-executor',
        name: '开发机执行器可用性',
        status: operationOrchestrator.hasDispatcher() ? 'passed' : 'failed',
        detail: operationOrchestrator.hasDispatcher()
          ? '已注册开发机执行器'
          : '未注册开发机执行器，无法执行镜像推送',
      });
    } else {
      checks.push({
        id: 'provider-mode',
        name: '推送 provider 模式',
        status: 'warning',
        detail: '当前为 mock provider，本次仅验证参数和项目映射，不执行真实推送',
      });
    }

    return {
      provider: this.provider,
      checkedAt: new Date().toISOString(),
      passed: checks.every((item) => item.status !== 'failed'),
      checks,
    };
  }

  async createTask(input: CreatePushTaskInput) {
    const project = store.getHarborProjects().find((item) => item.id === input.targetProject);
    const targetProjectName = input.targetProjectName || project?.name || input.targetProject;
    const targetImage = `${runtimeConfig.harborEndpoint}/${targetProjectName}/${input.targetName}:${input.targetTag}`;

    const task: ImagePushTask = {
      id: uuidv4(),
      provider: this.provider,
      environmentId: input.environmentId,
      status: 'queued',
      sourceImage: input.sourceImage,
      targetProject: input.targetProject,
      targetName: input.targetName,
      targetTag: input.targetTag,
      targetImage,
      logs: [`任务已创建，准备推送 ${input.sourceImage} -> ${targetImage}`],
      createdBy: input.requestedByName,
      createdAt: new Date().toISOString(),
      attemptCount: 0,
      maxAttempts: this.maxPushAttempts,
    };

    this.tasks.set(task.id, task);
    this.notifyTaskUpdated(task);
    void this.runTask(task.id, input);
    return task;
  }

  private async runTask(taskId: string, input: CreatePushTaskInput) {
    const task = this.tasks.get(taskId);
    if (!task) return;

    task.status = 'running';
    task.startedAt = new Date().toISOString();
    this.appendTaskLog(task, `开始执行推送 provider=${task.provider}`);
    this.notifyTaskUpdated(task);

    try {
      if (task.provider === 'docker-cli') {
        await this.runDockerPush(task);
      } else if (task.provider === 'workstation-agent') {
        await this.runAgentPush(task, input);
      } else {
        await this.runMockPush(task);
      }

      const artifact = task.provider === 'mock' || harborService.getRuntimeStatus().provider === 'mock'
        ? { digest: `mock:${uuidv4()}`, size: 0 }
        : await harborService.verifyPushedImage(task.targetImage);

      const image = store.createImage({
        name: task.targetName,
        tag: task.targetTag,
        fullName: task.targetImage,
        size: artifact.size,
        digest: artifact.digest,
        pushedBy: input.requestedByName,
        projectId: task.targetProject,
        vulnerabilities: {
          critical: 0,
          high: 0,
          medium: 0,
          low: 0,
        },
      });

      store.addActivityLog({
        userId: input.requestedByUserId,
        userName: input.requestedByName,
        action: '推送镜像',
        resource: '镜像',
        resourceId: image.id,
        details: `推送镜像 ${task.targetName}:${task.targetTag} 到 Harbor`,
        type: 'success',
      });

      task.imageId = image.id;

      if (task.provider === 'docker-cli' && this.kindImageLoadEnabled) {
        await this.tryLoadImageToKind(task, task.targetImage);
      }

      task.status = 'succeeded';
      task.completedAt = new Date().toISOString();
      this.appendTaskLog(task, `推送完成，平台镜像记录已创建: ${image.fullName}`);
      this.notifyTaskUpdated(task);
    } catch (error) {
      task.status = 'failed';
      task.completedAt = new Date().toISOString();
      task.error = error instanceof Error ? error.message : '镜像推送失败';
      this.appendTaskLog(task, `推送失败: ${task.error}`);
      this.notifyTaskUpdated(task);
    }
  }

  private async runMockPush(task: ImagePushTask) {
    this.appendTaskLog(task, 'Mock provider: 校验源镜像名称');
    if (!task.sourceImage.trim()) {
      throw new Error('源镜像不能为空');
    }

    await new Promise((resolve) => setTimeout(resolve, 150));
    this.appendTaskLog(task, `Mock provider: 已模拟 tag ${task.sourceImage} -> ${task.targetImage}`);
    await new Promise((resolve) => setTimeout(resolve, 150));
    this.appendTaskLog(task, `Mock provider: 已模拟 push ${task.targetImage}`);
  }

  private async runDockerPush(task: ImagePushTask) {
    if (!task.sourceImage.trim()) {
      throw new Error('源镜像不能为空');
    }

    const pushTargetImage = this.resolvePushTargetImage(task.targetImage);
    const pushRegistryHost = pushTargetImage.split('/')[0];

    await this.runCommand('docker', ['image', 'inspect', task.sourceImage], task);
    await this.runCommand('docker', ['tag', task.sourceImage, pushTargetImage], task);
    if (pushTargetImage !== task.targetImage) {
      await this.runCommand('docker', ['tag', task.sourceImage, task.targetImage], task);
    }

    if (process.env.HARBOR_USERNAME && process.env.HARBOR_PASSWORD) {
      await this.runCommand(
        'docker',
        ['login', pushRegistryHost, '-u', process.env.HARBOR_USERNAME, '--password-stdin'],
        task,
        process.env.HARBOR_PASSWORD
      );
    }

    await this.runDockerPushWithRetry(task, pushTargetImage);
  }

  private async runAgentPush(task: ImagePushTask, input: CreatePushTaskInput) {
    if (!operationOrchestrator.hasDispatcher()) {
      throw new Error('开发机推送执行器未就绪');
    }
    if (!task.sourceImage.trim()) {
      throw new Error('源镜像不能为空');
    }
    if (!input.environmentId) {
      throw new Error('workstation-agent 推送必须指定 environmentId');
    }

    const pushTargetImage = this.resolvePushTargetImage(task.targetImage);
    this.appendTaskLog(task, `派发开发机推送任务: ${task.sourceImage} -> ${pushTargetImage}`);
    const operation = operationOrchestrator.createOperation({
      type: 'image.push',
      projectId: input.targetProject,
      environmentId: input.environmentId,
      executionTarget: 'agent',
      request: {
        taskId: task.id,
        sourceImage: task.sourceImage,
        targetImage: pushTargetImage,
        targetProject: input.targetProject,
        targetName: input.targetName,
        targetTag: input.targetTag,
        requestedByName: input.requestedByName,
        taskCreatedAt: task.createdAt,
      },
      createdBy: input.requestedByUserId,
      idempotencyKey: task.id,
      maxAttempts: this.maxPushAttempts,
    });
    task.operationId = operation.id;
    const dispatched = await operationOrchestrator.dispatchOperation(operation.id);
    task.attemptCount = dispatched.attempt;
    if (dispatched.status === 'waiting_for_agent') {
      throw new Error(dispatched.error?.message || '目标开发机不可用');
    }

    const deadline = Date.now() + 15 * 60 * 1000;
    while (Date.now() < deadline) {
      const current = operationOrchestrator.getOperation(operation.id);
      if (current?.status === 'succeeded') {
        const logs = current.result?.logs;
        if (Array.isArray(logs)) logs.map(String).forEach((line) => this.appendTaskLog(task, line));
        return;
      }
      if (current?.status === 'failed') {
        throw new Error(current.error?.message || '开发机推送失败');
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('开发机推送任务超时，平台将在恢复后执行结果对账');
  }

  private async runDockerPushWithRetry(task: ImagePushTask, pushTargetImage: string) {
    let lastError: Error | null = null;
    for (let attempt = 1; attempt <= this.maxPushAttempts; attempt += 1) {
      task.attemptCount = attempt;
      task.maxAttempts = this.maxPushAttempts;
      this.appendTaskLog(task, `执行 push 尝试 ${attempt}/${this.maxPushAttempts}`);
      try {
        await this.runCommand('docker', ['push', pushTargetImage], task);
        return;
      } catch (error) {
        lastError = error instanceof Error ? error : new Error('docker push failed');
        if (attempt >= this.maxPushAttempts || !this.isRetryablePushError(lastError.message)) {
          break;
        }
        const backoff = attempt * 1000;
        this.appendTaskLog(task, `push 失败，${backoff}ms 后自动重试: ${lastError.message}`);
        await new Promise((resolve) => setTimeout(resolve, backoff));
      }
    }

    throw lastError || new Error('docker push failed');
  }

  private isRetryablePushError(message: string) {
    const lower = message.toLowerCase();
    return (
      lower.includes('timeout') ||
      lower.includes('timed out') ||
      lower.includes('connection reset') ||
      lower.includes('temporarily unavailable') ||
      lower.includes('tls handshake timeout') ||
      lower.includes('eof') ||
      lower.includes('network')
    );
  }

  private runCommand(command: string, args: string[], task: ImagePushTask, stdin?: string) {
    this.appendTaskLog(task, `执行命令: ${command} ${args.join(' ')}`);

    return new Promise<void>((resolve, reject) => {
      const child = spawn(command, args, {
        env: process.env,
      });

      child.stdout.on('data', (chunk) => {
        this.appendTaskLog(task, chunk.toString());
      });

      child.stderr.on('data', (chunk) => {
        this.appendTaskLog(task, chunk.toString());
      });

      child.on('error', (error) => reject(error));

      child.on('close', (code) => {
        if (code === 0) {
          resolve();
          return;
        }

        reject(new Error(`${command} ${args.join(' ')} exited with code ${code}`));
      });

      if (stdin) {
        child.stdin.write(stdin);
        child.stdin.end();
      }
    });
  }

  private runProbeCommand(command: string, args: string[]) {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(command, args, {
        env: process.env,
      });
      let stdout = '';
      let stderr = '';

      child.stdout.on('data', (chunk) => {
        stdout += chunk.toString();
      });
      child.stderr.on('data', (chunk) => {
        stderr += chunk.toString();
      });
      child.on('error', (error) => reject(error));
      child.on('close', (code) => {
        if (code === 0) {
          resolve(stdout || stderr);
          return;
        }
        reject(new Error(`${command} ${args.join(' ')} exited with code ${code}: ${stderr || stdout}`));
      });
    });
  }

  private async tryLoadImageToKind(task: ImagePushTask, image: string) {
    try {
      const clusters = await this.runProbeCommand('kind', ['get', 'clusters']);
      const names = clusters
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);
      if (!names.length) {
        this.appendTaskLog(task, '未检测到 kind 集群，跳过 kind load。');
        return;
      }

      const preferred = process.env.K8S_KIND_CLUSTER_NAME?.trim();
      const clusterName = preferred && names.includes(preferred)
        ? preferred
        : names.includes('teamwork-test')
        ? 'teamwork-test'
        : names[0];

      this.appendTaskLog(task, `尝试预加载镜像到 kind 集群(${clusterName}): ${image}`);
      await this.runCommand('kind', ['load', 'docker-image', image, '--name', clusterName], task);
      this.appendTaskLog(task, `kind 预加载完成: ${clusterName}/${image}`);
    } catch (error) {
      this.appendTaskLog(
        task,
        `kind 预加载跳过: ${error instanceof Error ? error.message : String(error)}`
      );
    }
  }
}

export const imagePushService = new ImagePushService();
