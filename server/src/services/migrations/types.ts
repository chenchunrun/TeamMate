export interface MigrationRisk {
  code: string;
  message: string;
  blocking: boolean;
}

export interface MigrationServicePlan {
  name: string;
  image: string;
  ports: number[];
  envKeys: string[];
  dependencies: string[];
  mounts: Array<{ name: string; destination: string; persistent: boolean }>;
}

export interface MigrationPlanData {
  services: MigrationServicePlan[];
  risks: MigrationRisk[];
  manifest: string;
  checks: Array<Record<string, unknown>>;
}

export interface DockerInventoryResult {
  containers: Array<{
    name: string;
    image: string;
    status?: string;
    ports?: Record<string, unknown>;
    envKeys?: string[];
    mounts?: Array<{ type?: string; name?: string; destination?: string }>;
  }>;
  composeProjects: Array<{
    name: string;
    configFiles?: string[];
    config: {
      services: Record<string, {
        image?: string;
        ports?: Array<string | number>;
        dependsOn?: string[];
        environment?: string[];
        volumes?: string[];
      }>;
    };
  }>;
  warnings: string[];
}
