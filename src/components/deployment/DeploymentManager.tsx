import { useStore } from '@/hooks/useStore';
import { api } from '@/lib/api';
import { canManagePlatform, WRITE_PERMISSION_HINT } from '@/lib/permissions';
import { formatActionError } from '@/lib/errorHints';
import { cn } from '@/lib/utils';
import type {
  DeploymentAuditExportTask,
  DeploymentChangeRecord,
  DeploymentHealthCheckReport,
  DeploymentReleasePrecheckReport,
  DeploymentReleaseRequest,
  DeploymentRollbackCandidate,
  K8sDiagnostics,
  K8sEventSummary,
  K8sIngressSummary,
  K8sNamespace,
  PlatformNetworkClosureReport,
  PlatformPreflightReport,
  ProviderSelfCheckReport,
  K8sPodLog,
  K8sPodSummary,
  PlatformRuntime,
  K8sServiceSummary,
} from '@/types';
import {
  Rocket,
  Plus,
  Search,
  Filter,
  RefreshCw,
  Play,
  Square,
  RotateCcw,
  Trash2,
  ExternalLink,
  Clock,
  ChevronDown,
  AlertCircle,
  ServerCog,
  Database,
  Boxes,
  Globe,
  Terminal,
  Siren,
  ShieldCheck,
  History,
  Undo2,
  Download,
  FileUp,
} from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Badge } from '@/components/ui/badge';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
  DialogFooter,
  DialogDescription,
} from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { useEffect, useRef, useState } from 'react';
import gsap from 'gsap';

const DEPLOYMENT_CREATE_DRAFT_KEY = 'teamwork:deployment-create-draft';
const DEPLOYMENT_RELEASE_DRAFT_KEY = 'teamwork:deployment-release-draft';
const DEFAULT_CREATE_FORM = {
  name: '',
  namespace: 'default',
  imageId: '',
  image: '',
  tag: '',
  replicas: 1,
  containerPort: 8080,
  servicePort: 80,
  ingressEnabled: false,
  ingressHost: '',
  persistenceEnabled: false,
  pvcName: '',
  mountPath: '/data',
  storageSize: '10Gi',
  storageClassName: '',
  accessMode: 'ReadWriteOnce' as 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany',
};
const DEFAULT_RELEASE_DRAFT = {
  targetImage: '',
  reason: '升级镜像版本',
};

type GovernanceQueryState = {
  deploymentId?: string;
  changeOperatorFilter?: string;
  changeTimeRange?: 'all' | '24h' | '7d' | '30d';
  changeLogPage?: number;
  pendingRequestPage?: number;
  reviewedRequestPage?: number;
  releaseApplicantFilter?: string;
  releaseReviewerFilter?: string;
};

type DatabaseTemplateKind = 'mysql' | 'postgres' | 'redis';

type DatabaseTemplateForm = {
  kind: DatabaseTemplateKind;
  namespace: string;
  appName: string;
  image: string;
  servicePort: number;
  storageSize: string;
  storageClassName: string;
  accessMode: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany';
  username: string;
  password: string;
  database: string;
  schemaInitEnabled: boolean;
  schemaInitImage: string;
  schemaSql: string;
};

type AppBundleTemplateForm = {
  namespace: string;
  appName: string;
  appImage: string;
  appPort: number;
  ingressEnabled: boolean;
  ingressHost: string;
  db: DatabaseTemplateForm;
};

function buildDatabaseManifestYaml(form: DatabaseTemplateForm) {
  const pvcName = `${form.appName}-data`;
  const mountPath =
    form.kind === 'mysql'
      ? '/var/lib/mysql'
      : form.kind === 'postgres'
      ? '/var/lib/postgresql/data'
      : '/data';
  const envLines =
    form.kind === 'mysql'
      ? [
          `        - name: MYSQL_ROOT_PASSWORD`,
          `          value: "${form.password}"`,
          `        - name: MYSQL_DATABASE`,
          `          value: "${form.database}"`,
          `        - name: MYSQL_USER`,
          `          value: "${form.username}"`,
          `        - name: MYSQL_PASSWORD`,
          `          value: "${form.password}"`,
        ]
      : form.kind === 'postgres'
      ? [
          `        - name: POSTGRES_DB`,
          `          value: "${form.database}"`,
          `        - name: POSTGRES_USER`,
          `          value: "${form.username}"`,
          `        - name: POSTGRES_PASSWORD`,
          `          value: "${form.password}"`,
        ]
      : [];
  const commandLines =
    form.kind === 'redis'
      ? [
          '      command:',
          '        - redis-server',
          '        - --appendonly',
          '        - "yes"',
        ]
      : [];

  const schemaConfigMapName = `${form.appName}-schema-init`;
  const schemaJobName = `${form.appName}-schema-init-job`;
  const shouldGenerateSchemaInit =
    form.schemaInitEnabled && form.kind !== 'redis' && form.schemaSql.trim().length > 0;
  const schemaSqlBlock = form.schemaSql
    .split('\n')
    .map((line) => `    ${line}`)
    .join('\n');
  const schemaJobScript =
    form.kind === 'mysql'
      ? [
          '        - /bin/sh',
          '        - -c',
          `        - mysql -h "$DB_HOST" -P "$DB_PORT" -u"$DB_USER" -p"$DB_PASSWORD" "$DB_NAME" < /schema/init.sql`,
        ]
      : [
          '        - /bin/sh',
          '        - -c',
          '        - export PGPASSWORD="$DB_PASSWORD" && psql -h "$DB_HOST" -p "$DB_PORT" -U "$DB_USER" -d "$DB_NAME" -f /schema/init.sql',
        ];

  return [
    'apiVersion: v1',
    'kind: PersistentVolumeClaim',
    'metadata:',
    `  name: ${pvcName}`,
    `  namespace: ${form.namespace}`,
    'spec:',
    `  accessModes: ["${form.accessMode}"]`,
    form.storageClassName.trim() ? `  storageClassName: ${form.storageClassName.trim()}` : '',
    '  resources:',
    '    requests:',
    `      storage: ${form.storageSize}`,
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: ${form.appName}`,
    `  namespace: ${form.namespace}`,
    'spec:',
    '  replicas: 1',
    '  selector:',
    '    matchLabels:',
    `      app: ${form.appName}`,
    '  template:',
    '    metadata:',
    '      labels:',
    `        app: ${form.appName}`,
    '    spec:',
    '      containers:',
    `      - name: ${form.kind}`,
    `        image: ${form.image}`,
    '        ports:',
    `        - containerPort: ${form.servicePort}`,
    ...envLines,
    ...commandLines,
    '        volumeMounts:',
    '        - name: data',
    `          mountPath: ${mountPath}`,
    '      volumes:',
    '      - name: data',
    '        persistentVolumeClaim:',
    `          claimName: ${pvcName}`,
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: ${form.appName}`,
    `  namespace: ${form.namespace}`,
    'spec:',
    '  selector:',
    `    app: ${form.appName}`,
    '  ports:',
    `  - port: ${form.servicePort}`,
    `    targetPort: ${form.servicePort}`,
    '    protocol: TCP',
    '  type: ClusterIP',
    shouldGenerateSchemaInit ? '---' : '',
    shouldGenerateSchemaInit ? 'apiVersion: v1' : '',
    shouldGenerateSchemaInit ? 'kind: ConfigMap' : '',
    shouldGenerateSchemaInit ? 'metadata:' : '',
    shouldGenerateSchemaInit ? `  name: ${schemaConfigMapName}` : '',
    shouldGenerateSchemaInit ? `  namespace: ${form.namespace}` : '',
    shouldGenerateSchemaInit ? 'data:' : '',
    shouldGenerateSchemaInit ? '  init.sql: |' : '',
    shouldGenerateSchemaInit ? schemaSqlBlock : '',
    shouldGenerateSchemaInit ? '---' : '',
    shouldGenerateSchemaInit ? 'apiVersion: batch/v1' : '',
    shouldGenerateSchemaInit ? 'kind: Job' : '',
    shouldGenerateSchemaInit ? 'metadata:' : '',
    shouldGenerateSchemaInit ? `  name: ${schemaJobName}` : '',
    shouldGenerateSchemaInit ? `  namespace: ${form.namespace}` : '',
    shouldGenerateSchemaInit ? 'spec:' : '',
    shouldGenerateSchemaInit ? '  backoffLimit: 3' : '',
    shouldGenerateSchemaInit ? '  template:' : '',
    shouldGenerateSchemaInit ? '    spec:' : '',
    shouldGenerateSchemaInit ? '      restartPolicy: OnFailure' : '',
    shouldGenerateSchemaInit ? '      containers:' : '',
    shouldGenerateSchemaInit ? '      - name: schema-init' : '',
    shouldGenerateSchemaInit ? `        image: ${form.schemaInitImage || form.image}` : '',
    shouldGenerateSchemaInit ? '        env:' : '',
    shouldGenerateSchemaInit ? '        - name: DB_HOST' : '',
    shouldGenerateSchemaInit ? `          value: "${form.appName}"` : '',
    shouldGenerateSchemaInit ? '        - name: DB_PORT' : '',
    shouldGenerateSchemaInit ? `          value: "${form.servicePort}"` : '',
    shouldGenerateSchemaInit ? '        - name: DB_NAME' : '',
    shouldGenerateSchemaInit ? `          value: "${form.database}"` : '',
    shouldGenerateSchemaInit ? '        - name: DB_USER' : '',
    shouldGenerateSchemaInit ? `          value: "${form.username}"` : '',
    shouldGenerateSchemaInit ? '        - name: DB_PASSWORD' : '',
    shouldGenerateSchemaInit ? `          value: "${form.password}"` : '',
    ...(shouldGenerateSchemaInit ? schemaJobScript : []),
    shouldGenerateSchemaInit ? '        volumeMounts:' : '',
    shouldGenerateSchemaInit ? '        - name: schema' : '',
    shouldGenerateSchemaInit ? '          mountPath: /schema/init.sql' : '',
    shouldGenerateSchemaInit ? '          subPath: init.sql' : '',
    shouldGenerateSchemaInit ? '      volumes:' : '',
    shouldGenerateSchemaInit ? '      - name: schema' : '',
    shouldGenerateSchemaInit ? '        configMap:' : '',
    shouldGenerateSchemaInit ? `          name: ${schemaConfigMapName}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

function buildAppWithDatabaseManifestYaml(form: AppBundleTemplateForm) {
  const dbYaml = buildDatabaseManifestYaml(form.db);
  const appEnvLines =
    form.db.kind === 'redis'
      ? [
          `        - name: REDIS_HOST`,
          `          value: "${form.db.appName}"`,
          `        - name: REDIS_PORT`,
          `          value: "${form.db.servicePort}"`,
        ]
      : [
          `        - name: DB_HOST`,
          `          value: "${form.db.appName}"`,
          `        - name: DB_PORT`,
          `          value: "${form.db.servicePort}"`,
          `        - name: DB_NAME`,
          `          value: "${form.db.database}"`,
          `        - name: DB_USER`,
          `          value: "${form.db.username}"`,
          `        - name: DB_PASSWORD`,
          `          value: "${form.db.password}"`,
        ];
  const ingressYaml = form.ingressEnabled
    ? [
        '---',
        'apiVersion: networking.k8s.io/v1',
        'kind: Ingress',
        'metadata:',
        `  name: ${form.appName}-ingress`,
        `  namespace: ${form.namespace}`,
        'spec:',
        '  rules:',
        `  - host: ${form.ingressHost}`,
        '    http:',
        '      paths:',
        '      - path: /',
        '        pathType: Prefix',
        '        backend:',
        '          service:',
        `            name: ${form.appName}`,
        '            port:',
        `              number: ${form.appPort}`,
      ]
    : [];

  return [
    dbYaml,
    '---',
    'apiVersion: apps/v1',
    'kind: Deployment',
    'metadata:',
    `  name: ${form.appName}`,
    `  namespace: ${form.namespace}`,
    'spec:',
    '  replicas: 1',
    '  selector:',
    '    matchLabels:',
    `      app: ${form.appName}`,
    '  template:',
    '    metadata:',
    '      labels:',
    `        app: ${form.appName}`,
    '    spec:',
    '      containers:',
    '      - name: app',
    `        image: ${form.appImage}`,
    '        ports:',
    `        - containerPort: ${form.appPort}`,
    '        env:',
    ...appEnvLines,
    '---',
    'apiVersion: v1',
    'kind: Service',
    'metadata:',
    `  name: ${form.appName}`,
    `  namespace: ${form.namespace}`,
    'spec:',
    '  selector:',
    `    app: ${form.appName}`,
    '  ports:',
    `  - port: ${form.appPort}`,
    `    targetPort: ${form.appPort}`,
    '    protocol: TCP',
    '  type: ClusterIP',
    ...ingressYaml,
  ]
    .filter(Boolean)
    .join('\n');
}

function readGovernanceQueryState(): GovernanceQueryState {
  const params = new URLSearchParams(window.location.search);
  const toPositiveInt = (value: string | null) => {
    if (!value) return undefined;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : undefined;
  };
  const range = params.get('govRange');
  const changeTimeRange =
    range === '24h' || range === '7d' || range === '30d' || range === 'all'
      ? range
      : undefined;

  return {
    deploymentId: params.get('govDeploymentId') || undefined,
    changeOperatorFilter: params.get('govChangeOperator') || undefined,
    changeTimeRange,
    changeLogPage: toPositiveInt(params.get('govChangePage')),
    pendingRequestPage: toPositiveInt(params.get('govPendingPage')),
    reviewedRequestPage: toPositiveInt(params.get('govReviewedPage')),
    releaseApplicantFilter: params.get('govApplicant') || undefined,
    releaseReviewerFilter: params.get('govReviewer') || undefined,
  };
}

function writeGovernanceQueryState(state: GovernanceQueryState) {
  const params = new URLSearchParams(window.location.search);
  const setOrDelete = (key: string, value?: string | number) => {
    if (value === undefined || value === null || value === '' || value === 1 || value === 'all') {
      params.delete(key);
      return;
    }
    params.set(key, String(value));
  };

  setOrDelete('govDeploymentId', state.deploymentId);
  setOrDelete('govChangeOperator', state.changeOperatorFilter);
  setOrDelete('govRange', state.changeTimeRange);
  setOrDelete('govChangePage', state.changeLogPage);
  setOrDelete('govPendingPage', state.pendingRequestPage);
  setOrDelete('govReviewedPage', state.reviewedRequestPage);
  setOrDelete('govApplicant', state.releaseApplicantFilter);
  setOrDelete('govReviewer', state.releaseReviewerFilter);

  const query = params.toString();
  const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${window.location.hash}`;
  window.history.replaceState(window.history.state, '', nextUrl);
}

export function DeploymentManager() {
  const {
    currentUser,
    deployments,
    images,
    platformProfile,
    focusedDeploymentId,
    deploymentStatusFilter,
    setFocusedDeploymentId,
    setDeploymentStatusFilter,
    createDeployment,
    setDeployments,
    deleteDeployment,
    restartDeployment,
    stopDeployment,
  } = useStore();
  const sectionRef = useRef<HTMLDivElement>(null);
  const resourceSectionRef = useRef<HTMLDivElement>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [selectedStatus, setSelectedStatus] = useState('all');
  const [showCreateDialog, setShowCreateDialog] = useState(false);
  const [showImportDialog, setShowImportDialog] = useState(false);
  const [showDeleteDialog, setShowDeleteDialog] = useState(false);
  const [selectedDeployment, setSelectedDeployment] = useState<typeof deployments[0] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [manifestYaml, setManifestYaml] = useState('');
  const [manifestSubmitting, setManifestSubmitting] = useState(false);
  const [manifestValidating, setManifestValidating] = useState(false);
  const [manifestResult, setManifestResult] = useState<string | null>(null);
  const [manifestAppliedDetails, setManifestAppliedDetails] = useState<string[]>([]);
  const [manifestSkippedDetails, setManifestSkippedDetails] = useState<string[]>([]);
  const [manifestImportedDeploymentIds, setManifestImportedDeploymentIds] = useState<string[]>([]);
  const [manifestHealthCheckRunning, setManifestHealthCheckRunning] = useState(false);
  const [manifestHealthReports, setManifestHealthReports] = useState<DeploymentHealthCheckReport[]>([]);
  const [manifestTemplateKind, setManifestTemplateKind] = useState<DatabaseTemplateKind>('mysql');
  const [manifestTemplateNamespace, setManifestTemplateNamespace] = useState('default');
  const [manifestTemplateAppName, setManifestTemplateAppName] = useState('mysql-db');
  const [manifestTemplateImage, setManifestTemplateImage] = useState('mysql:8.4');
  const [manifestTemplateServicePort, setManifestTemplateServicePort] = useState(3306);
  const [manifestTemplateStorageSize, setManifestTemplateStorageSize] = useState('20Gi');
  const [manifestTemplateStorageClass, setManifestTemplateStorageClass] = useState('');
  const [manifestTemplateAccessMode, setManifestTemplateAccessMode] =
    useState<'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany'>('ReadWriteOnce');
  const [manifestTemplateUser, setManifestTemplateUser] = useState('app');
  const [manifestTemplatePassword, setManifestTemplatePassword] = useState('change-me');
  const [manifestTemplateDatabase, setManifestTemplateDatabase] = useState('appdb');
  const [manifestTemplateSchemaInitEnabled, setManifestTemplateSchemaInitEnabled] = useState(true);
  const [manifestTemplateSchemaInitImage, setManifestTemplateSchemaInitImage] = useState('mysql:8.4');
  const [manifestTemplateSchemaSql, setManifestTemplateSchemaSql] = useState(
    'CREATE TABLE IF NOT EXISTS users (\n  id BIGINT PRIMARY KEY AUTO_INCREMENT,\n  username VARCHAR(64) NOT NULL,\n  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP\n);'
  );
  const [bundleTemplateAppName, setBundleTemplateAppName] = useState('ai-service');
  const [bundleTemplateAppImage, setBundleTemplateAppImage] = useState('nginx:1.27');
  const [bundleTemplateAppPort, setBundleTemplateAppPort] = useState(8080);
  const [bundleTemplateIngressEnabled, setBundleTemplateIngressEnabled] = useState(false);
  const [bundleTemplateIngressHost, setBundleTemplateIngressHost] = useState('');
  const [diagnostics, setDiagnostics] = useState<K8sDiagnostics | null>(null);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState(false);
  const [platformRuntime, setPlatformRuntime] = useState<PlatformRuntime | null>(null);
  const [platformRuntimeError, setPlatformRuntimeError] = useState<string | null>(null);
  const [releaseReadinessRunning, setReleaseReadinessRunning] = useState(false);
  const [releaseReadinessCheckedAt, setReleaseReadinessCheckedAt] = useState<string | null>(null);
  const [releaseSelfCheck, setReleaseSelfCheck] = useState<ProviderSelfCheckReport | null>(null);
  const [releasePlatformPreflight, setReleasePlatformPreflight] = useState<PlatformPreflightReport | null>(null);
  const [releaseNetworkClosure, setReleaseNetworkClosure] = useState<PlatformNetworkClosureReport | null>(null);
  const [releaseReadinessError, setReleaseReadinessError] = useState<string | null>(null);
  const [namespaces, setNamespaces] = useState<K8sNamespace[]>([]);
  const [resourceLoading, setResourceLoading] = useState(false);
  const [resourceError, setResourceError] = useState<string | null>(null);
  const [deploymentPods, setDeploymentPods] = useState<K8sPodSummary[]>([]);
  const [deploymentServices, setDeploymentServices] = useState<K8sServiceSummary[]>([]);
  const [deploymentIngresses, setDeploymentIngresses] = useState<K8sIngressSummary[]>([]);
  const [deploymentEvents, setDeploymentEvents] = useState<K8sEventSummary[]>([]);
  const [podLog, setPodLog] = useState<K8sPodLog | null>(null);
  const [podLogError, setPodLogError] = useState<string | null>(null);
  const [podLogLoading, setPodLogLoading] = useState(false);
  const [showPodLogDialog, setShowPodLogDialog] = useState(false);
  const [warningDeploymentIds, setWarningDeploymentIds] = useState<string[]>([]);
  const [pendingReleaseRequests, setPendingReleaseRequests] = useState<DeploymentReleaseRequest[]>([]);
  const [reviewedReleaseRequests, setReviewedReleaseRequests] = useState<DeploymentReleaseRequest[]>([]);
  const [changeLog, setChangeLog] = useState<DeploymentChangeRecord[]>([]);
  const [rollbackCandidates, setRollbackCandidates] = useState<DeploymentRollbackCandidate[]>([]);
  const [governanceLoading, setGovernanceLoading] = useState(false);
  const [governanceError, setGovernanceError] = useState<string | null>(null);
  const [releaseTargetImage, setReleaseTargetImage] = useState('');
  const [releaseReason, setReleaseReason] = useState('升级镜像版本');
  const [releaseSubmitting, setReleaseSubmitting] = useState(false);
  const [releasePrecheckReport, setReleasePrecheckReport] = useState<DeploymentReleasePrecheckReport | null>(null);
  const [releasePrecheckLoading, setReleasePrecheckLoading] = useState(false);
  const [changeOperatorFilter, setChangeOperatorFilter] = useState('');
  const [changeTimeRange, setChangeTimeRange] = useState<'all' | '24h' | '7d' | '30d'>('all');
  const [changeLogPage, setChangeLogPage] = useState(1);
  const [changeLogTotal, setChangeLogTotal] = useState(0);
  const [changeLogTotalPages, setChangeLogTotalPages] = useState(1);
  const [pendingRequestPage, setPendingRequestPage] = useState(1);
  const [pendingRequestTotal, setPendingRequestTotal] = useState(0);
  const [pendingRequestTotalPages, setPendingRequestTotalPages] = useState(1);
  const [reviewedRequestPage, setReviewedRequestPage] = useState(1);
  const [reviewedRequestTotal, setReviewedRequestTotal] = useState(0);
  const [reviewedRequestTotalPages, setReviewedRequestTotalPages] = useState(1);
  const [releaseApplicantFilter, setReleaseApplicantFilter] = useState('');
  const [releaseReviewerFilter, setReleaseReviewerFilter] = useState('');
  const [exportSubmitting, setExportSubmitting] = useState(false);
  const [exportTasks, setExportTasks] = useState<DeploymentAuditExportTask[]>([]);
  const [exportTaskPage, setExportTaskPage] = useState(1);
  const [exportTaskTotal, setExportTaskTotal] = useState(0);
  const [exportTaskTotalPages, setExportTaskTotalPages] = useState(1);
  const [exportStatusFilter, setExportStatusFilter] = useState<'all' | 'queued' | 'running' | 'succeeded' | 'failed'>('all');
  const [exportTemplate, setExportTemplate] = useState<'summary' | 'detailed'>('detailed');
  const [auditDigestChecks, setAuditDigestChecks] = useState<Record<string, { status: 'passed' | 'failed' | 'error'; message: string }>>({});
  const [auditDigestCheckingTaskId, setAuditDigestCheckingTaskId] = useState<string | null>(null);
  const [createDraftRestored, setCreateDraftRestored] = useState(false);
  const [releaseDraftRestored, setReleaseDraftRestored] = useState(false);
  const initialGovernanceStateRef = useRef<GovernanceQueryState | null>(null);
  const hasInitializedQueryStateRef = useRef(false);
  const canManage = canManagePlatform(currentUser);
  const runtimeHardBlockers = [
    platformRuntime?.providers.harbor.provider === 'real' && platformRuntime.providers.harbor.configured === false
      ? 'Harbor 处于 real 模式但未完成配置'
      : null,
    platformRuntime?.providers.k8s.provider === 'real' && platformRuntime.providers.k8s.configured === false
      ? 'Kubernetes 处于 real 模式但未完成配置'
      : null,
    platformRuntime?.providers.harbor.initError ? `Harbor 初始化失败: ${platformRuntime.providers.harbor.initError}` : null,
    platformRuntime?.providers.k8s.initError ? `Kubernetes 初始化失败: ${platformRuntime.providers.k8s.initError}` : null,
  ].filter(Boolean) as string[];
  const runtimeHardBlocked = runtimeHardBlockers.length > 0;
  const releaseReadinessBlockers = [
    ...runtimeHardBlockers,
    releaseSelfCheck && releaseSelfCheck.summary.failed > 0
      ? `Provider 自检失败 ${releaseSelfCheck.summary.failed} 项`
      : null,
    releasePlatformPreflight && releasePlatformPreflight.summary.failed > 0
      ? `发布预检失败 ${releasePlatformPreflight.summary.failed} 项`
      : null,
    releaseNetworkClosure && releaseNetworkClosure.policy.workspaceClosure !== true
      ? '网络策略未启用 workspace 闭环'
      : null,
    releaseNetworkClosure && releaseNetworkClosure.policy.externalDataExchange !== 'blocked'
      ? `网络策略 externalDataExchange=${releaseNetworkClosure.policy.externalDataExchange}`
      : null,
  ].filter(Boolean) as string[];
  const releaseReadinessBlocked = releaseReadinessBlockers.length > 0;
  const releaseActionBlocked = runtimeHardBlocked || releaseReadinessBlocked;

  // Form state
  const [formData, setFormData] = useState(DEFAULT_CREATE_FORM);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    try {
      const rawCreateDraft = window.localStorage.getItem(DEPLOYMENT_CREATE_DRAFT_KEY);
      if (rawCreateDraft) {
        setFormData((current) => ({
          ...current,
          ...(JSON.parse(rawCreateDraft) as typeof formData),
        }));
        setCreateDraftRestored(true);
      }
      const rawReleaseDraft = window.localStorage.getItem(DEPLOYMENT_RELEASE_DRAFT_KEY);
      if (rawReleaseDraft) {
        const draft = JSON.parse(rawReleaseDraft) as { targetImage?: string; reason?: string };
        if (draft.targetImage) {
          setReleaseTargetImage(draft.targetImage);
        }
        if (draft.reason) {
          setReleaseReason(draft.reason);
        }
        setReleaseDraftRestored(true);
      }
    } catch {
      window.localStorage.removeItem(DEPLOYMENT_CREATE_DRAFT_KEY);
      window.localStorage.removeItem(DEPLOYMENT_RELEASE_DRAFT_KEY);
    }
  }, []);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const hasDraft = JSON.stringify(formData) !== JSON.stringify(DEFAULT_CREATE_FORM);
    if (!hasDraft) {
      window.localStorage.removeItem(DEPLOYMENT_CREATE_DRAFT_KEY);
      return;
    }
    window.localStorage.setItem(DEPLOYMENT_CREATE_DRAFT_KEY, JSON.stringify(formData));
  }, [formData]);

  useEffect(() => {
    if (typeof window === 'undefined') {
      return;
    }
    const draftPayload = {
      targetImage: releaseTargetImage,
      reason: releaseReason,
    };
    if (JSON.stringify(draftPayload) === JSON.stringify(DEFAULT_RELEASE_DRAFT)) {
      window.localStorage.removeItem(DEPLOYMENT_RELEASE_DRAFT_KEY);
      return;
    }
    window.localStorage.setItem(DEPLOYMENT_RELEASE_DRAFT_KEY, JSON.stringify(draftPayload));
  }, [releaseTargetImage, releaseReason]);

  useEffect(() => {
    if (sectionRef.current) {
      gsap.fromTo(
        sectionRef.current.querySelectorAll('.animate-section'),
        { opacity: 0, y: 20 },
        {
          opacity: 1,
          y: 0,
          duration: 0.5,
          stagger: 0.1,
          ease: 'power3.out',
        }
      );
    }
  }, []);

  useEffect(() => {
    void loadDiagnostics();
    void loadNamespaces();
    void loadPlatformRuntime();
  }, []);

  useEffect(() => {
    setSelectedStatus(deploymentStatusFilter);
  }, [deploymentStatusFilter]);

  useEffect(() => {
    if (initialGovernanceStateRef.current) {
      return;
    }
    initialGovernanceStateRef.current = readGovernanceQueryState();
    const initial = initialGovernanceStateRef.current;
    if (!initial) {
      return;
    }
    if (initial.changeOperatorFilter) setChangeOperatorFilter(initial.changeOperatorFilter);
    if (initial.changeTimeRange) setChangeTimeRange(initial.changeTimeRange);
    if (initial.changeLogPage) setChangeLogPage(initial.changeLogPage);
    if (initial.pendingRequestPage) setPendingRequestPage(initial.pendingRequestPage);
    if (initial.reviewedRequestPage) setReviewedRequestPage(initial.reviewedRequestPage);
    if (initial.releaseApplicantFilter) setReleaseApplicantFilter(initial.releaseApplicantFilter);
    if (initial.releaseReviewerFilter) setReleaseReviewerFilter(initial.releaseReviewerFilter);
  }, []);

  useEffect(() => {
    if (!selectedDeployment && deployments.length) {
      setSelectedDeployment(deployments[0]);
    }
  }, [deployments, selectedDeployment]);

  useEffect(() => {
    if (hasInitializedQueryStateRef.current) {
      return;
    }
    const initial = initialGovernanceStateRef.current;
    if (!initial?.deploymentId || !deployments.length) {
      hasInitializedQueryStateRef.current = true;
      return;
    }

    const matched = deployments.find((deployment) => deployment.id === initial.deploymentId);
    if (matched) {
      setSelectedDeployment(matched);
    }
    hasInitializedQueryStateRef.current = true;
  }, [deployments]);

  useEffect(() => {
    if (!focusedDeploymentId) {
      return;
    }

    const targetDeployment = deployments.find((deployment) => deployment.id === focusedDeploymentId);
    if (targetDeployment) {
      setSelectedDeployment(targetDeployment);
      setFocusedDeploymentId(null);
    }
  }, [deployments, focusedDeploymentId, setFocusedDeploymentId]);

  useEffect(() => {
    if (!selectedDeployment) {
      setDeploymentPods([]);
      setDeploymentServices([]);
      setDeploymentIngresses([]);
      setDeploymentEvents([]);
      setPendingReleaseRequests([]);
      setReviewedReleaseRequests([]);
      setChangeLog([]);
      setChangeLogPage(1);
      setChangeLogTotal(0);
      setChangeLogTotalPages(1);
      setPendingRequestPage(1);
      setPendingRequestTotal(0);
      setPendingRequestTotalPages(1);
      setReviewedRequestPage(1);
      setReviewedRequestTotal(0);
      setReviewedRequestTotalPages(1);
      setExportTasks([]);
      setExportTaskPage(1);
      setExportTaskTotal(0);
      setExportTaskTotalPages(1);
      setExportStatusFilter('all');
      setRollbackCandidates([]);
      setResourceError(null);
      setGovernanceError(null);
      return;
    }

    void loadDeploymentResources(selectedDeployment);
    void loadDeploymentGovernance(selectedDeployment);
  }, [selectedDeployment]);

  useEffect(() => {
    setChangeLogPage(1);
  }, [changeOperatorFilter, changeTimeRange]);

  useEffect(() => {
    setPendingRequestPage(1);
  }, [releaseApplicantFilter, changeTimeRange]);

  useEffect(() => {
    setReviewedRequestPage(1);
  }, [releaseReviewerFilter, changeTimeRange]);

  useEffect(() => {
    setExportTaskPage(1);
  }, [exportStatusFilter]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    void loadDeploymentChangeLog(selectedDeployment, changeLogPage);
  }, [selectedDeployment, changeOperatorFilter, changeTimeRange, changeLogPage]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    void loadPendingReleaseRequests(selectedDeployment, pendingRequestPage);
  }, [selectedDeployment, releaseApplicantFilter, changeTimeRange, pendingRequestPage]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    void loadReviewedReleaseRequests(selectedDeployment, reviewedRequestPage);
  }, [selectedDeployment, releaseReviewerFilter, changeTimeRange, reviewedRequestPage]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    void loadExportTasks(selectedDeployment, exportTaskPage);
  }, [selectedDeployment, exportTaskPage, exportStatusFilter]);

  useEffect(() => {
    if (!selectedDeployment) {
      return;
    }

    if (!exportTasks.some((task) => task.status === 'queued' || task.status === 'running')) {
      return;
    }

    const timer = window.setTimeout(() => {
      void loadExportTasks(selectedDeployment, exportTaskPage);
    }, 1500);

    return () => window.clearTimeout(timer);
  }, [selectedDeployment, exportTasks, exportTaskPage]);

  useEffect(() => {
    if (selectedStatus !== 'warning') {
      return;
    }

    let cancelled = false;

    const loadWarningDeploymentIds = async () => {
      try {
        const eventGroups = await Promise.all(
          deployments.map(async (deployment) => ({
            id: deployment.id,
            events: await api.getDeploymentEvents(deployment.id),
          }))
        );

        if (cancelled) {
          return;
        }

        setWarningDeploymentIds(
          eventGroups
            .filter(({ events }) => events.some((event) => event.type === 'Warning'))
            .map(({ id }) => id)
        );
      } catch {
        if (!cancelled) {
          setWarningDeploymentIds([]);
        }
      }
    };

    void loadWarningDeploymentIds();

    return () => {
      cancelled = true;
    };
  }, [deployments, selectedStatus]);

  const filteredDeployments = deployments.filter((deployment) => {
    const matchesSearch =
      deployment.name.toLowerCase().includes(searchQuery.toLowerCase()) ||
      deployment.namespace.toLowerCase().includes(searchQuery.toLowerCase()) ||
      deployment.image.toLowerCase().includes(searchQuery.toLowerCase());
    const matchesStatus =
      selectedStatus === 'all'
        ? true
        : selectedStatus === 'warning'
        ? deployment.status === 'pending' || deployment.status === 'failed' || warningDeploymentIds.includes(deployment.id)
        : deployment.status === selectedStatus;
    return matchesSearch && matchesStatus;
  });

  useEffect(() => {
    if (!filteredDeployments.length) {
      return;
    }

    if (!selectedDeployment || !filteredDeployments.some((deployment) => deployment.id === selectedDeployment.id)) {
      setSelectedDeployment(filteredDeployments[0]);
    }
  }, [filteredDeployments, selectedDeployment]);

  const getStatusBadge = (status: string) => {
    switch (status) {
      case 'running':
        return (
          <Badge className="bg-green-500/20 text-green-500 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-green-500 mr-1.5 animate-pulse" />
            运行中
          </Badge>
        );
      case 'pending':
        return (
          <Badge className="bg-yellow-500/20 text-yellow-500 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-yellow-500 mr-1.5 animate-pulse" />
            等待中
          </Badge>
        );
      case 'stopped':
        return (
          <Badge className="bg-gray-500/20 text-gray-400 border-0">
            <div className="w-1.5 h-1.5 rounded-full bg-gray-400 mr-1.5" />
            已停止
          </Badge>
        );
      case 'failed':
        return (
          <Badge className="bg-red-500/20 text-red-500 border-0">
            <AlertCircle className="w-3 h-3 mr-1" />
            失败
          </Badge>
        );
      default:
        return <Badge variant="outline">{status}</Badge>;
    }
  };

  const resetForm = () => {
    setFormData(DEFAULT_CREATE_FORM);
    if (typeof window !== 'undefined') {
      window.localStorage.removeItem(DEPLOYMENT_CREATE_DRAFT_KEY);
    }
    setCreateDraftRestored(false);
  };

  const handleRefresh = async () => {
    try {
      setError(null);
      const [nextDeployments, nextDiagnostics, nextNamespaces] = await Promise.all([
        api.getDeployments(),
        api.getK8sDiagnostics(),
        api.getK8sNamespaces().catch(() => namespaces),
      ]);
      setDeployments(nextDeployments);
      setDiagnostics(nextDiagnostics);
      setNamespaces(nextNamespaces);
      setDiagnosticsError(null);
    } catch (err) {
      setError(formatActionError(err, '刷新部署失败'));
    }
  };

  const loadDiagnostics = async () => {
    try {
      setDiagnosticsLoading(true);
      const nextDiagnostics = await api.getK8sDiagnostics();
      setDiagnostics(nextDiagnostics);
      setDiagnosticsError(null);
    } catch (err) {
      setDiagnosticsError(err instanceof Error ? err.message : '读取 Kubernetes 诊断失败');
    } finally {
      setDiagnosticsLoading(false);
    }
  };

  const loadNamespaces = async () => {
    try {
      const nextNamespaces = await api.getK8sNamespaces();
      setNamespaces(nextNamespaces);
    } catch {
      // Keep diagnostics/default namespaces as fallback.
    }
  };

  const loadPlatformRuntime = async () => {
    try {
      const runtime = await api.getPlatformRuntime();
      setPlatformRuntime(runtime);
      setPlatformRuntimeError(null);
    } catch (err) {
      setPlatformRuntimeError(err instanceof Error ? err.message : '读取平台运行态失败');
      setPlatformRuntime(null);
    }
  };

  const runReleaseReadinessCheck = async () => {
    try {
      setReleaseReadinessRunning(true);
      setReleaseReadinessError(null);
      const [runtime, selfCheckResult, preflightResult, networkClosure] = await Promise.all([
        api.getPlatformRuntime(),
        api.runPlatformSelfCheck(),
        api.runPlatformPreflight({ enableWrite: false }),
        api.getPlatformNetworkClosure(),
      ]);
      setPlatformRuntime(runtime);
      setPlatformRuntimeError(null);
      setReleaseSelfCheck(selfCheckResult.report);
      setReleasePlatformPreflight(preflightResult.report);
      setReleaseNetworkClosure(networkClosure);
      setReleaseReadinessCheckedAt(new Date().toISOString());
    } catch (err) {
      setReleaseReadinessError(formatActionError(err, '发布前置检查执行失败', 'deployment-release'));
    } finally {
      setReleaseReadinessRunning(false);
    }
  };

  const availableNamespaces = namespaces.length
    ? namespaces
    : diagnostics?.namespaces.map((item) => ({
        name: item.namespace,
        status: item.status,
      })) || [
        { name: 'default', status: 'Active' },
        { name: 'production', status: 'Active' },
        { name: 'staging', status: 'Active' },
        { name: 'ai-platform', status: 'Active' },
        { name: 'data-science', status: 'Active' },
      ];
  const hasAvailableImages = images.length > 0;
  const canSubmitCreateDeployment = Boolean(
    formData.name.trim()
      && formData.namespace.trim()
      && formData.image.trim()
      && formData.tag.trim()
      && (
        !formData.persistenceEnabled
        || (
          formData.pvcName.trim()
          && formData.mountPath.trim().startsWith('/')
          && formData.storageSize.trim()
        )
      )
  );

  useEffect(() => {
    if (!showCreateDialog || formData.imageId || !images.length) {
      return;
    }
    const first = images[0];
    setFormData((current) => ({
      ...current,
      imageId: first.id,
      image: first.fullName,
      tag: first.tag,
    }));
  }, [showCreateDialog, formData.imageId, images]);

  useEffect(() => {
    if (manifestTemplateKind === 'mysql') {
      setManifestTemplateAppName('mysql-db');
      setManifestTemplateImage('mysql:8.4');
      setManifestTemplateServicePort(3306);
      setManifestTemplateSchemaInitEnabled(true);
      setManifestTemplateSchemaInitImage('mysql:8.4');
      setManifestTemplateSchemaSql(
        'CREATE TABLE IF NOT EXISTS users (\n  id BIGINT PRIMARY KEY AUTO_INCREMENT,\n  username VARCHAR(64) NOT NULL,\n  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP\n);'
      );
      return;
    }
    if (manifestTemplateKind === 'postgres') {
      setManifestTemplateAppName('postgres-db');
      setManifestTemplateImage('postgres:16');
      setManifestTemplateServicePort(5432);
      setManifestTemplateSchemaInitEnabled(true);
      setManifestTemplateSchemaInitImage('postgres:16');
      setManifestTemplateSchemaSql(
        'CREATE TABLE IF NOT EXISTS users (\n  id BIGSERIAL PRIMARY KEY,\n  username VARCHAR(64) NOT NULL,\n  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP\n);'
      );
      return;
    }
    setManifestTemplateAppName('redis-cache');
    setManifestTemplateImage('redis:7.2');
    setManifestTemplateServicePort(6379);
    setManifestTemplateSchemaInitEnabled(false);
  }, [manifestTemplateKind]);

  const handleCreate = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (releaseActionBlocked) {
      setError(`部署前置检查未通过：${releaseReadinessBlockers[0] || '存在阻断项'}`);
      return;
    }
    try {
      setSubmitting(true);
      setError(null);
      const newDeployment = await api.createDeployment({
        name: formData.name,
        namespace: formData.namespace,
        image: formData.image,
        tag: formData.tag,
        replicas: formData.replicas,
        ports: [
          {
            containerPort: formData.containerPort,
            servicePort: formData.servicePort,
            protocol: 'TCP',
          },
        ],
        ingressEnabled: formData.ingressEnabled,
        ingressHost: formData.ingressEnabled ? (formData.ingressHost.trim() || undefined) : undefined,
        env: {},
        persistence: formData.persistenceEnabled
          ? {
              enabled: true,
              pvcName: formData.pvcName.trim(),
              mountPath: formData.mountPath.trim(),
              size: formData.storageSize.trim(),
              storageClassName: formData.storageClassName.trim() || undefined,
              accessMode: formData.accessMode,
            }
          : undefined,
      });
      createDeployment(newDeployment);
      setShowCreateDialog(false);
      resetForm();
    } catch (err) {
      setError(formatActionError(err, '创建部署失败', 'deployment-create'));
    } finally {
      setSubmitting(false);
    }
  };

  const importManifestAndRefresh = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return null;
    }
    if (!manifestYaml.trim()) {
      setManifestResult('请先粘贴编排 YAML 内容');
      return null;
    }
    try {
      setManifestSubmitting(true);
      setManifestResult(null);
      setManifestAppliedDetails([]);
      setManifestSkippedDetails([]);
      setManifestImportedDeploymentIds([]);
      setManifestHealthReports([]);
      const result = await api.importDeploymentManifest({ manifest: manifestYaml });
      const nextDeployments = await api.getDeployments();
      setDeployments(nextDeployments);
      const summary = `导入完成：变更 ${result.applied.length} 项，跳过 ${result.skipped.length} 项。`;
      const warning = result.warnings.length ? ` 警告：${result.warnings.join('；')}` : '';
      setManifestResult(`${summary}${warning}`);
      setManifestAppliedDetails(
        result.applied.map((item) => `${item.kind} ${item.namespace}/${item.name} (${item.action})`)
      );
      setManifestSkippedDetails(
        result.skipped.map((item) => `${item.kind} ${item.namespace}/${item.name}: ${item.reason}`)
      );
      const deploymentIds = result.deployments.map((item) => item.id);
      setManifestImportedDeploymentIds(deploymentIds);
      if (result.applied.length > 0) {
        setManifestYaml('');
      }
      return deploymentIds;
    } catch (err) {
      setManifestResult(formatActionError(err, '导入编排失败', 'deployment-create'));
      return null;
    } finally {
      setManifestSubmitting(false);
    }
  };

  const handleImportManifest = async () => {
    await importManifestAndRefresh();
  };

  const handleValidateManifest = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!manifestYaml.trim()) {
      setManifestResult('请先粘贴编排 YAML 内容');
      return;
    }
    try {
      setManifestValidating(true);
      setManifestResult(null);
      setManifestAppliedDetails([]);
      const result = await api.validateDeploymentManifest({ manifest: manifestYaml });
      setManifestSkippedDetails(
        result.skipped.map((item) => `${item.kind} ${item.namespace}/${item.name}: ${item.reason}`)
      );
      const warning = result.warnings.length ? ` 警告：${result.warnings.join('；')}` : '';
      setManifestResult(
        result.valid
          ? `预检通过：解析 ${result.parsedDocuments} 项，可执行 ${result.applicableDocuments} 项。${warning}`
          : `预检未通过：解析 ${result.parsedDocuments} 项，可执行 ${result.applicableDocuments} 项，跳过 ${result.skipped.length} 项。${warning}`
      );
    } catch (err) {
      setManifestResult(formatActionError(err, '编排预检失败', 'deployment-create'));
    } finally {
      setManifestValidating(false);
    }
  };

  const handleGenerateDatabaseTemplate = () => {
    const yaml = buildDatabaseManifestYaml({
      kind: manifestTemplateKind,
      namespace: manifestTemplateNamespace.trim() || 'default',
      appName: manifestTemplateAppName.trim() || (manifestTemplateKind === 'redis' ? 'redis-cache' : `${manifestTemplateKind}-db`),
      image: manifestTemplateImage.trim(),
      servicePort: manifestTemplateServicePort > 0 ? manifestTemplateServicePort : 3306,
      storageSize: manifestTemplateStorageSize.trim() || '20Gi',
      storageClassName: manifestTemplateStorageClass.trim(),
      accessMode: manifestTemplateAccessMode,
      username: manifestTemplateUser.trim() || 'app',
      password: manifestTemplatePassword.trim() || 'change-me',
      database: manifestTemplateDatabase.trim() || 'appdb',
      schemaInitEnabled: manifestTemplateSchemaInitEnabled,
      schemaInitImage: manifestTemplateSchemaInitImage.trim() || manifestTemplateImage.trim(),
      schemaSql: manifestTemplateSchemaSql,
    });
    setManifestYaml(yaml);
    setManifestResult('数据库模板 YAML 已生成，可直接导入或手工调整。');
  };

  const handleGenerateAppBundleTemplate = () => {
    const namespace = manifestTemplateNamespace.trim() || 'default';
    const ingressHost = bundleTemplateIngressHost.trim()
      || `${(bundleTemplateAppName.trim() || 'ai-service').toLowerCase()}-${namespace}.${
        platformRuntime?.platform.ingressDomain || 'ai-platform.office.local'
      }`;
    const yaml = buildAppWithDatabaseManifestYaml({
      namespace,
      appName: bundleTemplateAppName.trim() || 'ai-service',
      appImage: bundleTemplateAppImage.trim() || 'nginx:1.27',
      appPort: bundleTemplateAppPort > 0 ? bundleTemplateAppPort : 8080,
      ingressEnabled: bundleTemplateIngressEnabled,
      ingressHost,
      db: {
        kind: manifestTemplateKind,
        namespace,
        appName: manifestTemplateAppName.trim() || (manifestTemplateKind === 'redis' ? 'redis-cache' : `${manifestTemplateKind}-db`),
        image: manifestTemplateImage.trim(),
        servicePort: manifestTemplateServicePort > 0 ? manifestTemplateServicePort : 3306,
        storageSize: manifestTemplateStorageSize.trim() || '20Gi',
        storageClassName: manifestTemplateStorageClass.trim(),
        accessMode: manifestTemplateAccessMode,
        username: manifestTemplateUser.trim() || 'app',
        password: manifestTemplatePassword.trim() || 'change-me',
        database: manifestTemplateDatabase.trim() || 'appdb',
        schemaInitEnabled: manifestTemplateSchemaInitEnabled,
        schemaInitImage: manifestTemplateSchemaInitImage.trim() || manifestTemplateImage.trim(),
        schemaSql: manifestTemplateSchemaSql,
      },
    });
    setManifestYaml(yaml);
    setManifestResult('应用+数据库组合模板 YAML 已生成，可直接导入联调。');
  };

  const handleRunImportedDeploymentHealthCheck = async (deploymentIds?: string[]) => {
    const targetIds = deploymentIds && deploymentIds.length ? deploymentIds : manifestImportedDeploymentIds;
    if (!targetIds.length) {
      setManifestResult('暂无可检查的部署，请先导入包含 Deployment 的编排 YAML。');
      return;
    }
    try {
      setManifestHealthCheckRunning(true);
      const reports = await api.runDeploymentHealthCheck({
        deploymentIds: targetIds,
        waitForReady: true,
        timeoutMs: 90_000,
        intervalMs: 3_000,
      });
      setManifestHealthReports(reports);
      const critical = reports.filter((item) => item.level === 'critical').length;
      const warning = reports.filter((item) => item.level === 'warning').length;
      setManifestResult(`健康检查完成：critical=${critical}，warning=${warning}，total=${reports.length}`);
    } catch (err) {
      setManifestResult(formatActionError(err, '导入后健康检查失败', 'deployment-create'));
    } finally {
      setManifestHealthCheckRunning(false);
    }
  };

  const handleImportAndWaitReady = async () => {
    const deploymentIds = await importManifestAndRefresh();
    if (!deploymentIds) {
      return;
    }
    if (deploymentIds.length === 0) {
      setManifestResult('导入完成但未识别到 Deployment，无法执行等待就绪检查。');
      return;
    }
    await handleRunImportedDeploymentHealthCheck(deploymentIds);
  };

  const loadDeploymentResources = async (deployment: NonNullable<typeof selectedDeployment>) => {
    try {
      setResourceLoading(true);
      const [pods, services, ingresses, events] = await Promise.all([
        api.getK8sPods(deployment.namespace),
        api.getK8sServices(deployment.namespace),
        api.getK8sIngresses(deployment.namespace),
        api.getDeploymentEvents(deployment.id),
      ]);

      setDeploymentPods(
        pods.filter(
          (pod) => pod.deployment === deployment.name || pod.name.startsWith(`${deployment.name}-`)
        )
      );
      setDeploymentServices(services.filter((service) => service.name === deployment.name));
      setDeploymentIngresses(
        ingresses.filter(
          (ingress) =>
            ingress.backend.serviceName === deployment.name ||
            ingress.name === `${deployment.name}-ingress`
        )
      );
      setDeploymentEvents(events);
      setResourceError(null);
    } catch (err) {
      setResourceError(err instanceof Error ? err.message : '读取部署资源失败');
      setDeploymentPods([]);
      setDeploymentServices([]);
      setDeploymentIngresses([]);
      setDeploymentEvents([]);
    } finally {
      setResourceLoading(false);
    }
  };

  const loadDeploymentGovernance = async (deployment: NonNullable<typeof selectedDeployment>) => {
    try {
      setGovernanceLoading(true);
      const candidates = await api.getDeploymentRollbackCandidates(deployment.id);
      setRollbackCandidates(candidates);
      setGovernanceError(null);
    } catch (err) {
      setGovernanceError(err instanceof Error ? err.message : '读取部署治理数据失败');
      setRollbackCandidates([]);
    } finally {
      setGovernanceLoading(false);
    }
  };

  const loadPendingReleaseRequests = async (
    deployment: NonNullable<typeof selectedDeployment>,
    page: number
  ) => {
    try {
      const response = await api.getDeploymentReleaseRequests({
        deploymentId: deployment.id,
        status: 'pending',
        applicant: releaseApplicantFilter || undefined,
        range: changeTimeRange,
        page,
        limit: 5,
      });
      setPendingReleaseRequests(response.items);
      setPendingRequestPage(response.page);
      setPendingRequestTotal(response.total);
      setPendingRequestTotalPages(response.totalPages);
      setGovernanceError(null);
    } catch (err) {
      setGovernanceError(err instanceof Error ? err.message : '读取待审批发布请求失败');
      setPendingReleaseRequests([]);
      setPendingRequestTotal(0);
      setPendingRequestTotalPages(1);
    }
  };

  const loadReviewedReleaseRequests = async (
    deployment: NonNullable<typeof selectedDeployment>,
    page: number
  ) => {
    try {
      const response = await api.getDeploymentReleaseRequests({
        deploymentId: deployment.id,
        status: 'reviewed',
        reviewer: releaseReviewerFilter || undefined,
        range: changeTimeRange,
        page,
        limit: 4,
      });
      setReviewedReleaseRequests(response.items);
      setReviewedRequestPage(response.page);
      setReviewedRequestTotal(response.total);
      setReviewedRequestTotalPages(response.totalPages);
      setGovernanceError(null);
    } catch (err) {
      setGovernanceError(err instanceof Error ? err.message : '读取审批结果失败');
      setReviewedReleaseRequests([]);
      setReviewedRequestTotal(0);
      setReviewedRequestTotalPages(1);
    }
  };

  const loadDeploymentChangeLog = async (
    deployment: NonNullable<typeof selectedDeployment>,
    page: number
  ) => {
    try {
      const response = await api.getDeploymentChangeLog(deployment.id, {
        operator: changeOperatorFilter || undefined,
        range: changeTimeRange,
        page,
        limit: 6,
      });
      setChangeLog(response.items);
      setChangeLogPage(response.page);
      setChangeLogTotal(response.total);
      setChangeLogTotalPages(response.totalPages);
      setGovernanceError(null);
    } catch (err) {
      setGovernanceError(err instanceof Error ? err.message : '读取部署变更记录失败');
      setChangeLog([]);
      setChangeLogTotal(0);
      setChangeLogTotalPages(1);
    }
  };

  const loadExportTasks = async (
    deployment: NonNullable<typeof selectedDeployment>,
    page: number
  ) => {
    try {
      const response = await api.getDeploymentAuditExportTasks({
        deploymentId: deployment.id,
        status: exportStatusFilter,
        page,
        limit: 6,
      });
      setExportTasks(response.items);
      setExportTaskPage(response.page);
      setExportTaskTotal(response.total);
      setExportTaskTotalPages(response.totalPages);
      setGovernanceError(null);
    } catch (err) {
      setGovernanceError(err instanceof Error ? err.message : '读取导出任务失败');
      setExportTasks([]);
      setExportTaskTotal(0);
      setExportTaskTotalPages(1);
    }
  };

  const handleRunReleasePrecheck = async () => {
    if (!selectedDeployment || !releaseTargetImage) {
      setError('请先选择目标镜像');
      return;
    }
    try {
      setReleasePrecheckLoading(true);
      setError(null);
      const report = await api.runDeploymentReleasePrecheck(selectedDeployment.id, {
        targetImage: releaseTargetImage,
      });
      setReleasePrecheckReport(report);
      if (!report.passed) {
        const failed = report.checks.find((item) => item.status === 'failed');
        if (failed) {
          setError(failed.detail);
        }
      }
    } catch (err) {
      setError(formatActionError(err, '发布预检失败', 'deployment-release'));
      setReleasePrecheckReport(null);
    } finally {
      setReleasePrecheckLoading(false);
    }
  };

  const handleCreateReleaseRequest = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (releaseActionBlocked) {
      setError(`发布前置检查未通过：${releaseReadinessBlockers[0] || '存在阻断项'}`);
      return;
    }
    if (!selectedDeployment || !releaseTargetImage) {
      return;
    }
    if (releaseTargetImage === selectedDeployment.image) {
      setError('目标镜像不能与当前部署镜像相同');
      return;
    }
    try {
      setReleaseSubmitting(true);
      setError(null);
      const report = await api.runDeploymentReleasePrecheck(selectedDeployment.id, {
        targetImage: releaseTargetImage,
      });
      setReleasePrecheckReport(report);
      if (!report.passed) {
        const failed = report.checks.find((item) => item.status === 'failed');
        setError(failed?.detail || '发布预检失败');
        return;
      }
      const releaseRequest = await api.createDeploymentReleaseRequest(selectedDeployment.id, {
        targetImage: releaseTargetImage,
        reason: releaseReason,
      });
      setReleaseTargetImage('');
      setReleaseReason('升级镜像版本');
      if (typeof window !== 'undefined') {
        window.localStorage.removeItem(DEPLOYMENT_RELEASE_DRAFT_KEY);
      }
      setReleaseDraftRestored(false);
      if (releaseRequest.status === 'approved') {
        const latestDeployments = await api.getDeployments();
        setDeployments(latestDeployments);
        const refreshedSelected = latestDeployments.find((item) => item.id === selectedDeployment.id);
        if (refreshedSelected) {
          setSelectedDeployment(refreshedSelected);
        }
      }
      await loadDeploymentGovernance(selectedDeployment);
      await loadPendingReleaseRequests(selectedDeployment, pendingRequestPage);
      await loadReviewedReleaseRequests(selectedDeployment, reviewedRequestPage);
      await loadDeploymentChangeLog(selectedDeployment, changeLogPage);
    } catch (err) {
      setError(formatActionError(err, '提交发布审批失败', 'deployment-release'));
    } finally {
      setReleaseSubmitting(false);
    }
  };

  const handleApproveReleaseRequest = async (requestId: string) => {
    try {
      setReleaseSubmitting(true);
      const result = await api.approveDeploymentReleaseRequest(requestId);
      setDeployments(deployments.map((item) => (item.id === result.deployment.id ? result.deployment : item)));
      if (selectedDeployment?.id === result.deployment.id) {
        setSelectedDeployment(result.deployment);
      }
      await loadDeploymentGovernance(result.deployment);
      await loadPendingReleaseRequests(result.deployment, pendingRequestPage);
      await loadReviewedReleaseRequests(result.deployment, reviewedRequestPage);
      await loadDeploymentChangeLog(result.deployment, changeLogPage);
    } catch (err) {
      setError(formatActionError(err, '审批发布失败', 'deployment-release'));
    } finally {
      setReleaseSubmitting(false);
    }
  };

  const handleRejectReleaseRequest = async (requestId: string) => {
    try {
      setReleaseSubmitting(true);
      await api.rejectDeploymentReleaseRequest(requestId, '镜像校验未通过');
      if (selectedDeployment) {
        await loadDeploymentGovernance(selectedDeployment);
        await loadPendingReleaseRequests(selectedDeployment, pendingRequestPage);
        await loadReviewedReleaseRequests(selectedDeployment, reviewedRequestPage);
        await loadDeploymentChangeLog(selectedDeployment, changeLogPage);
      }
    } catch (err) {
      setError(formatActionError(err, '驳回发布失败', 'deployment-release'));
    } finally {
      setReleaseSubmitting(false);
    }
  };

  const handleRollback = async (candidate?: DeploymentRollbackCandidate) => {
    if (!selectedDeployment) {
      return;
    }
    try {
      setReleaseSubmitting(true);
      const updated = await api.rollbackDeployment(selectedDeployment.id, {
        changeId: candidate?.changeId,
        reason: candidate ? `回滚到 ${candidate.image}` : '回滚到最近稳定版本',
      });
      setDeployments(deployments.map((item) => (item.id === updated.id ? updated : item)));
      setSelectedDeployment(updated);
      await loadDeploymentGovernance(updated);
      await loadPendingReleaseRequests(updated, pendingRequestPage);
      await loadReviewedReleaseRequests(updated, reviewedRequestPage);
      await loadDeploymentChangeLog(updated, changeLogPage);
    } catch (err) {
      setError(formatActionError(err, '回滚部署失败', 'deployment-release'));
    } finally {
      setReleaseSubmitting(false);
    }
  };

  const handleOpenPodLog = async (pod: K8sPodSummary) => {
    try {
      setPodLogLoading(true);
      setPodLogError(null);
      setShowPodLogDialog(true);
      const nextPodLog = await api.getK8sPodLogs(pod.namespace, pod.name, { tailLines: 200 });
      setPodLog(nextPodLog);
    } catch (err) {
      setPodLog(null);
      setPodLogError(err instanceof Error ? err.message : '读取 Pod 日志失败');
    } finally {
      setPodLogLoading(false);
    }
  };

  const handleOpenEventLog = async (event: K8sEventSummary) => {
    const relatedPod =
      (event.involvedKind === 'Pod'
        ? deploymentPods.find((pod) => pod.name === event.involvedName)
        : undefined) || deploymentPods[0];

    if (!relatedPod) {
      setPodLog(null);
      setPodLogError('当前事件未匹配到可查看日志的 Pod');
      setShowPodLogDialog(true);
      return;
    }

    await handleOpenPodLog(relatedPod);
  };

  const handleDelete = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!selectedDeployment) return;

    try {
      setSubmitting(true);
      setError(null);
      await api.deleteDeployment(selectedDeployment.id);
      deleteDeployment(selectedDeployment.id);
      setShowDeleteDialog(false);
      setSelectedDeployment(null);
    } catch (err) {
      setError(formatActionError(err, '删除部署失败', 'deployment-create'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleRestart = async (id: string) => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const updated = await api.restartDeployment(id);
      restartDeployment(id);
      setDeployments(deployments.map((item) => (item.id === id ? updated : item)));
    } catch (err) {
      setError(formatActionError(err, '重启部署失败', 'deployment-release'));
    }
  };

  const handleStop = async (id: string) => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    try {
      setError(null);
      const updated = await api.stopDeployment(id);
      stopDeployment(id);
      setDeployments(deployments.map((item) => (item.id === id ? updated : item)));
    } catch (err) {
      setError(formatActionError(err, '停止部署失败', 'deployment-release'));
    }
  };

  const statusFilterLabels: Record<string, string> = {
    all: '全部状态',
    running: '运行中',
    pending: '等待中',
    warning: '告警中',
    stopped: '已停止',
    failed: '失败',
  };

  const clearStatusFilter = () => {
    setSelectedStatus('all');
    setDeploymentStatusFilter('all');
  };

  const isWarningDeployment = (deploymentId: string) => warningDeploymentIds.includes(deploymentId);

  const focusDeploymentWarnings = (deployment: typeof deployments[number]) => {
    setSelectedDeployment(deployment);
    requestAnimationFrame(() => {
      resourceSectionRef.current?.scrollIntoView({
        behavior: 'smooth',
        block: 'start',
      });
    });
  };

  const isAdmin = currentUser?.role === 'admin';
  const selectedTargetIsCurrentImage = Boolean(
    selectedDeployment && releaseTargetImage && releaseTargetImage === selectedDeployment.image
  );

  useEffect(() => {
    setReleasePrecheckReport(null);
  }, [selectedDeployment?.id, releaseTargetImage]);

  const handleResetGovernanceFilters = () => {
    setChangeOperatorFilter('');
    setChangeTimeRange('all');
    setChangeLogPage(1);
    setPendingRequestPage(1);
    setReviewedRequestPage(1);
    setReleaseApplicantFilter('');
    setReleaseReviewerFilter('');
  };

  const handleRefreshGovernance = async () => {
    if (!selectedDeployment) {
      return;
    }

    setGovernanceError(null);
    setResourceError(null);

    await Promise.all([
      loadDeploymentResources(selectedDeployment),
      loadDeploymentGovernance(selectedDeployment),
      loadPendingReleaseRequests(selectedDeployment, pendingRequestPage),
      loadReviewedReleaseRequests(selectedDeployment, reviewedRequestPage),
      loadDeploymentChangeLog(selectedDeployment, changeLogPage),
      loadExportTasks(selectedDeployment, exportTaskPage),
    ]);
  };

  const downloadTextFile = (filename: string, content: string) => {
    const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  };

  const computeSha256Hex = async (content: string) => {
    if (!globalThis.crypto?.subtle) {
      throw new Error('当前浏览器不支持 SHA-256 校验');
    }
    const data = new TextEncoder().encode(content);
    const digest = await globalThis.crypto.subtle.digest('SHA-256', data);
    return Array.from(new Uint8Array(digest))
      .map((byte) => byte.toString(16).padStart(2, '0'))
      .join('');
  };

  const handleExportAudit = async () => {
    if (!canManage) {
      setError(WRITE_PERMISSION_HINT);
      return;
    }
    if (!selectedDeployment) {
      return;
    }

    try {
      setExportSubmitting(true);
      const task = await api.createDeploymentAuditExportTask(selectedDeployment.id, {
        range: changeTimeRange,
        changeOperator: changeOperatorFilter || undefined,
        applicant: releaseApplicantFilter || undefined,
        reviewer: releaseReviewerFilter || undefined,
        template: exportTemplate,
      });

      let latest = task;
      for (let attempt = 0; attempt < 30; attempt += 1) {
        if (latest.status === 'succeeded' || latest.status === 'failed') {
          break;
        }
        await new Promise((resolve) => setTimeout(resolve, 150));
        latest = await api.getDeploymentAuditExportTask(task.id);
      }

      if (latest.status !== 'succeeded') {
        throw new Error(latest.error || '审计导出任务未完成');
      }

      const content = await api.downloadDeploymentAuditExportTask(latest.id);
      downloadTextFile(latest.fileName || `deployment-audit-${selectedDeployment.name}.csv`, content);
      await loadExportTasks(selectedDeployment, exportTaskPage);
    } catch (err) {
      setError(formatActionError(err, '导出审计文件失败'));
    } finally {
      setExportSubmitting(false);
    }
  };

  const handleDownloadAuditTask = async (taskId: string, fileName?: string) => {
    try {
      const content = await api.downloadDeploymentAuditExportTask(taskId);
      downloadTextFile(fileName || `deployment-audit-${taskId}.csv`, content);
    } catch (err) {
      setError(formatActionError(err, '下载导出文件失败'));
    }
  };

  const handleVerifyAuditDigest = async (task: DeploymentAuditExportTask) => {
    if (!task.artifactDigest) {
      setError('当前任务缺少摘要，无法校验');
      try {
        await api.createActivity({
          action: '校验审计摘要',
          resource: '部署',
          resourceId: task.deploymentId,
          details: `审计任务 ${task.id} 缺少摘要，无法校验`,
          type: 'warning',
        });
      } catch {
        // Ignore logging failures for UI continuity.
      }
      return;
    }
    try {
      setAuditDigestCheckingTaskId(task.id);
      const content = await api.downloadDeploymentAuditExportTask(task.id);
      const localDigest = await computeSha256Hex(content);
      const passed = localDigest.toLowerCase() === task.artifactDigest.toLowerCase();
      const message = passed ? '摘要校验通过' : `摘要不一致: ${localDigest.slice(0, 16)}...`;
      setAuditDigestChecks((prev) => ({
        ...prev,
        [task.id]: {
          status: passed ? 'passed' : 'failed',
          message,
        },
      }));
      try {
        await api.createActivity({
          action: '校验审计摘要',
          resource: '部署',
          resourceId: task.deploymentId,
          details: `审计任务 ${task.id} ${message}，期望 ${task.artifactDigest.slice(0, 16)}...`,
          type: passed ? 'success' : 'warning',
        });
      } catch {
        // Ignore logging failures for UI continuity.
      }
    } catch (err) {
      const errorMessage = err instanceof Error ? err.message : '摘要校验失败';
      setAuditDigestChecks((prev) => ({
        ...prev,
        [task.id]: {
          status: 'error',
          message: errorMessage,
        },
      }));
      try {
        await api.createActivity({
          action: '校验审计摘要',
          resource: '部署',
          resourceId: task.deploymentId,
          details: `审计任务 ${task.id} 校验失败: ${errorMessage}`,
          type: 'warning',
        });
      } catch {
        // Ignore logging failures for UI continuity.
      }
    } finally {
      setAuditDigestCheckingTaskId(null);
    }
  };

  useEffect(() => {
    writeGovernanceQueryState({
      deploymentId: selectedDeployment?.id,
      changeOperatorFilter,
      changeTimeRange,
      changeLogPage,
      pendingRequestPage,
      reviewedRequestPage,
      releaseApplicantFilter,
      releaseReviewerFilter,
    });
  }, [
    selectedDeployment?.id,
    changeOperatorFilter,
    changeTimeRange,
    changeLogPage,
    pendingRequestPage,
    reviewedRequestPage,
    releaseApplicantFilter,
    releaseReviewerFilter,
  ]);

  return (
    <div ref={sectionRef} className="p-6 space-y-6">
      <Card className="animate-section bg-[#474951]/40 border-[#474951]">
        <CardContent className="p-5 space-y-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
            <div>
              <h2 className="flex items-center gap-2 text-lg font-semibold text-white">
                <ServerCog className="w-5 h-5 text-[#ff6a3d]" />
                Kubernetes 联调诊断
              </h2>
              <p className="mt-1 text-sm text-[#d5d5d5]">
                读取当前 provider、节点健康状态和命名空间资源分布，用于切换 real mode 前后的只读核对。
              </p>
            </div>
            <Button
              variant="outline"
              onClick={() => void loadDiagnostics()}
              className="border-[#474951] text-[#d5d5d5] hover:text-white"
            >
              <RefreshCw className={cn('w-4 h-4 mr-2', diagnosticsLoading && 'animate-spin')} />
              刷新诊断
            </Button>
          </div>

          {diagnosticsError ? (
            <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
              {diagnosticsError}
            </div>
          ) : null}

          <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">Provider</p>
              <p className="mt-2 text-lg font-semibold text-white">
                {diagnostics?.runtime.provider?.toUpperCase() || (diagnosticsLoading ? '加载中' : '未知')}
              </p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">节点数</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.nodeCount ?? '-'}</p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">命名空间</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.namespaceCount ?? '-'}</p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">Pods</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.podCount ?? '-'}</p>
            </div>
            <div className="rounded-2xl bg-[#1f2129]/80 p-4">
              <p className="text-xs text-[#d5d5d5]">异常节点</p>
              <p className="mt-2 text-lg font-semibold text-white">{diagnostics?.summary.unhealthyNodeCount ?? '-'}</p>
            </div>
          </div>

          <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 text-sm text-[#d5d5d5]">
            <p>集群: {diagnostics?.runtime.clusterName || platformProfile.name}</p>
            <p className="mt-2">版本: {diagnostics?.runtime.clusterVersion || '-'}</p>
            {diagnostics?.runtime.kubeconfig ? <p className="mt-2">Kubeconfig: {diagnostics.runtime.kubeconfig}</p> : null}
            {diagnostics?.runtime.configured === false && diagnostics.runtime.missingConfig?.length ? (
              <p className="mt-2 text-amber-300">缺失配置: {diagnostics.runtime.missingConfig.join(', ')}</p>
            ) : null}
            {diagnostics?.runtime.initError ? (
              <p className="mt-2 text-amber-300">初始化错误: {diagnostics.runtime.initError}</p>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-3 xl:grid-cols-2">
            {diagnostics?.namespaces?.length ? diagnostics.namespaces.map((item) => (
              <div key={item.namespace} className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center justify-between gap-3">
                  <div>
                    <p className="font-medium text-white">{item.namespace}</p>
                    <p className="mt-1 text-xs text-[#d5d5d5]">状态: {item.status}</p>
                  </div>
                  <Badge className="bg-white/10 text-[#d5d5d5] border-0">
                    <Database className="w-3 h-3 mr-1" />
                    {item.podCount} Pods
                  </Badge>
                </div>
                <div className="mt-4 grid grid-cols-3 gap-3 text-sm">
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">Pods</p>
                    <p className="mt-2 text-white">{item.podCount}</p>
                  </div>
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">Services</p>
                    <p className="mt-2 text-white">{item.serviceCount}</p>
                  </div>
                  <div className="rounded-xl bg-[#262935] p-3">
                    <p className="text-[#d5d5d5]">Ingresses</p>
                    <p className="mt-2 text-white">{item.ingressCount}</p>
                  </div>
                </div>
              </div>
            )) : (
              <div className="rounded-2xl border border-dashed border-white/10 bg-[#1f2129]/50 p-4 text-sm text-[#d5d5d5] xl:col-span-2">
                {diagnosticsLoading ? '正在读取 Kubernetes 诊断...' : '当前暂无 Kubernetes 诊断数据。'}
              </div>
            )}
          </div>
        </CardContent>
      </Card>

      {/* Page Title */}
      <div className="animate-section flex items-start justify-between">
        <div>
          <h1 className="text-2xl font-bold text-white">应用部署</h1>
          <p className="text-[#d5d5d5] mt-1">
            管理 K8s 应用部署，支持镜像选择、端口配置和 Ingress 规则关联
          </p>
          {!canManage ? <p className="mt-2 text-xs text-amber-300">{WRITE_PERMISSION_HINT}</p> : null}
        </div>
        <div className="flex items-center gap-2">
          <Dialog open={showImportDialog} onOpenChange={setShowImportDialog}>
            <DialogTrigger asChild>
              <Button
                disabled={!canManage}
                variant="outline"
                className="border-[#474951] text-[#d5d5d5] hover:text-white"
              >
                <FileUp className="w-4 h-4 mr-2" />
                导入编排
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-3xl">
                <DialogHeader>
                <DialogTitle>导入编排 YAML</DialogTitle>
                <DialogDescription className="text-[#d5d5d5]">
                  支持 Deployment / Service / Ingress / PersistentVolumeClaim / ConfigMap / Job。用于多组件批量发布（含数据库初始化）。
                </DialogDescription>
              </DialogHeader>
              <div className="mt-4 space-y-3">
                <div className="rounded-xl border border-white/10 bg-[#252833]/60 p-3">
                  <p className="text-sm font-medium text-white">数据库模板生成</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div>
                      <Label className="text-[#d5d5d5]">模板类型</Label>
                      <Select
                        value={manifestTemplateKind}
                        onValueChange={(value: DatabaseTemplateKind) => setManifestTemplateKind(value)}
                      >
                        <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-[#1f2129] border-[#474951] text-white">
                          <SelectItem value="mysql" className="text-white focus:text-white">MySQL</SelectItem>
                          <SelectItem value="postgres" className="text-white focus:text-white">PostgreSQL</SelectItem>
                          <SelectItem value="redis" className="text-white focus:text-white">Redis</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">命名空间</Label>
                      <Input
                        value={manifestTemplateNamespace}
                        onChange={(event) => setManifestTemplateNamespace(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">应用名</Label>
                      <Input
                        value={manifestTemplateAppName}
                        onChange={(event) => setManifestTemplateAppName(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">镜像</Label>
                      <Input
                        value={manifestTemplateImage}
                        onChange={(event) => setManifestTemplateImage(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">服务端口</Label>
                      <Input
                        type="number"
                        value={manifestTemplateServicePort}
                        onChange={(event) => setManifestTemplateServicePort(parseInt(event.target.value, 10) || 0)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">存储容量</Label>
                      <Input
                        value={manifestTemplateStorageSize}
                        onChange={(event) => setManifestTemplateStorageSize(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">StorageClass</Label>
                      <Input
                        value={manifestTemplateStorageClass}
                        onChange={(event) => setManifestTemplateStorageClass(event.target.value)}
                        placeholder="可选"
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">PVC 访问模式</Label>
                      <Select
                        value={manifestTemplateAccessMode}
                        onValueChange={(value: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany') =>
                          setManifestTemplateAccessMode(value)
                        }
                      >
                        <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-[#1f2129] border-[#474951] text-white">
                          <SelectItem value="ReadWriteOnce" className="text-white focus:text-white">ReadWriteOnce</SelectItem>
                          <SelectItem value="ReadWriteMany" className="text-white focus:text-white">ReadWriteMany</SelectItem>
                          <SelectItem value="ReadOnlyMany" className="text-white focus:text-white">ReadOnlyMany</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    {manifestTemplateKind !== 'redis' ? (
                      <>
                        <div>
                          <Label className="text-[#d5d5d5]">数据库名</Label>
                          <Input
                            value={manifestTemplateDatabase}
                            onChange={(event) => setManifestTemplateDatabase(event.target.value)}
                            className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                          />
                        </div>
                        <div>
                          <Label className="text-[#d5d5d5]">用户名</Label>
                          <Input
                            value={manifestTemplateUser}
                            onChange={(event) => setManifestTemplateUser(event.target.value)}
                            className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                          />
                        </div>
                      </>
                    ) : null}
                    <div>
                      <Label className="text-[#d5d5d5]">密码</Label>
                      <Input
                        type="password"
                        value={manifestTemplatePassword}
                        onChange={(event) => setManifestTemplatePassword(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    {manifestTemplateKind !== 'redis' ? (
                      <>
                        <div className="col-span-1 md:col-span-3 flex items-center gap-3">
                          <Switch
                            checked={manifestTemplateSchemaInitEnabled}
                            onCheckedChange={(checked) => setManifestTemplateSchemaInitEnabled(checked)}
                          />
                          <Label className="text-[#d5d5d5]">生成 Schema 初始化 Job</Label>
                        </div>
                        {manifestTemplateSchemaInitEnabled ? (
                          <>
                            <div className="col-span-1 md:col-span-3">
                              <Label className="text-[#d5d5d5]">Schema 初始化镜像</Label>
                              <Input
                                value={manifestTemplateSchemaInitImage}
                                onChange={(event) => setManifestTemplateSchemaInitImage(event.target.value)}
                                placeholder="例如 mysql:8.4 / postgres:16 / 团队自定义 DB 客户端镜像"
                                className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                              />
                            </div>
                            <div className="col-span-1 md:col-span-3">
                              <Label className="text-[#d5d5d5]">Schema SQL</Label>
                              <Textarea
                                value={manifestTemplateSchemaSql}
                                onChange={(event) => setManifestTemplateSchemaSql(event.target.value)}
                                className="min-h-[160px] bg-[#2a2c38] border-[#474951] text-white font-mono text-xs mt-1"
                              />
                            </div>
                          </>
                        ) : null}
                      </>
                    ) : (
                      <div className="col-span-1 md:col-span-3 rounded-lg border border-white/10 bg-black/10 px-3 py-2 text-xs text-[#d5d5d5]">
                        Redis 模板不生成 Schema 初始化 Job。
                      </div>
                    )}
                  </div>
                  <div className="mt-3">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleGenerateDatabaseTemplate}
                      className="border-[#474951] text-[#d5d5d5]"
                    >
                      生成数据库模板 YAML
                    </Button>
                  </div>
                </div>
                <div className="rounded-xl border border-white/10 bg-[#252833]/60 p-3">
                  <p className="text-sm font-medium text-white">应用 + 数据库组合模板</p>
                  <div className="mt-3 grid grid-cols-1 gap-3 md:grid-cols-3">
                    <div>
                      <Label className="text-[#d5d5d5]">业务应用名</Label>
                      <Input
                        value={bundleTemplateAppName}
                        onChange={(event) => setBundleTemplateAppName(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">业务镜像</Label>
                      <Input
                        value={bundleTemplateAppImage}
                        onChange={(event) => setBundleTemplateAppImage(event.target.value)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">业务端口</Label>
                      <Input
                        type="number"
                        value={bundleTemplateAppPort}
                        onChange={(event) => setBundleTemplateAppPort(parseInt(event.target.value, 10) || 0)}
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div className="col-span-1 md:col-span-3 flex items-center gap-3">
                      <Switch
                        checked={bundleTemplateIngressEnabled}
                        onCheckedChange={(checked) => setBundleTemplateIngressEnabled(checked)}
                      />
                      <Label className="text-[#d5d5d5]">为业务应用生成 Ingress</Label>
                    </div>
                    {bundleTemplateIngressEnabled ? (
                      <div className="col-span-1 md:col-span-3">
                        <Label className="text-[#d5d5d5]">Ingress 域名（可选）</Label>
                        <Input
                          value={bundleTemplateIngressHost}
                          onChange={(event) => setBundleTemplateIngressHost(event.target.value)}
                          placeholder={`默认: ${bundleTemplateAppName || 'ai-service'}-${manifestTemplateNamespace || 'default'}.${platformRuntime?.platform.ingressDomain || 'ai-platform.office.local'}`}
                          className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                        />
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-3">
                    <Button
                      type="button"
                      variant="outline"
                      onClick={handleGenerateAppBundleTemplate}
                      className="border-[#474951] text-[#d5d5d5]"
                    >
                      生成应用+数据库组合 YAML
                    </Button>
                  </div>
                </div>
                <Textarea
                  value={manifestYaml}
                  onChange={(event) => setManifestYaml(event.target.value)}
                  placeholder={'apiVersion: apps/v1\nkind: Deployment\nmetadata:\n  name: app\n  namespace: default\n...'}
                  className="min-h-[280px] bg-[#2a2c38] border-[#474951] text-white font-mono text-xs"
                />
                {manifestResult ? <p className="text-xs text-[#d5d5d5]">{manifestResult}</p> : null}
                {manifestAppliedDetails.length ? (
                  <div className="rounded-lg border border-emerald-400/30 bg-emerald-500/10 p-3">
                    <p className="text-xs font-medium text-emerald-200">已变更资源</p>
                    <div className="mt-2 max-h-28 overflow-y-auto text-xs text-emerald-100 space-y-1">
                      {manifestAppliedDetails.map((item) => (
                        <p key={item}>{item}</p>
                      ))}
                    </div>
                  </div>
                ) : null}
                {manifestSkippedDetails.length ? (
                  <div className="rounded-lg border border-amber-400/30 bg-amber-500/10 p-3">
                    <p className="text-xs font-medium text-amber-200">跳过资源</p>
                    <div className="mt-2 max-h-28 overflow-y-auto text-xs text-amber-100 space-y-1">
                      {manifestSkippedDetails.map((item) => (
                        <p key={item}>{item}</p>
                      ))}
                    </div>
                  </div>
                ) : null}
                {manifestHealthReports.length ? (
                  <div className="rounded-lg border border-sky-400/30 bg-sky-500/10 p-3">
                    <p className="text-xs font-medium text-sky-200">导入后健康检查</p>
                    <div className="mt-2 max-h-40 overflow-y-auto space-y-2 text-xs text-sky-100">
                      {manifestHealthReports.map((report) => (
                        <div key={report.deploymentId} className="rounded border border-white/10 bg-black/10 p-2">
                          <p className="font-medium text-white">
                            {report.deploymentName} ({report.namespace}) - {report.level}
                          </p>
                          {report.checks.map((check) => (
                            <p key={`${report.deploymentId}-${check.id}`} className="mt-1">
                              [{check.status}] {check.name}: {check.detail}
                            </p>
                          ))}
                        </div>
                      ))}
                    </div>
                  </div>
                ) : null}
              </div>
              <DialogFooter className="mt-4">
                <Button
                  variant="outline"
                  onClick={() => setShowImportDialog(false)}
                  className="border-[#474951] text-[#d5d5d5]"
                >
                  取消
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void handleValidateManifest()}
                  disabled={!canManage || manifestSubmitting || manifestHealthCheckRunning || manifestValidating}
                  className="border-[#474951] text-[#d5d5d5]"
                >
                  {manifestValidating ? '预检中...' : '仅预检'}
                </Button>
                <Button
                  variant="outline"
                  onClick={() => void handleRunImportedDeploymentHealthCheck()}
                  disabled={!canManage || manifestHealthCheckRunning || manifestValidating || !manifestImportedDeploymentIds.length}
                  className="border-[#474951] text-[#d5d5d5]"
                >
                  {manifestHealthCheckRunning ? '检查中...' : '导入后健康检查'}
                </Button>
                <Button
                  onClick={() => void handleImportManifest()}
                  disabled={!canManage || manifestSubmitting || manifestHealthCheckRunning || manifestValidating}
                  variant="outline"
                  className="border-[#474951] text-[#d5d5d5]"
                >
                  {manifestSubmitting ? '导入中...' : '开始导入'}
                </Button>
                <Button
                  onClick={() => void handleImportAndWaitReady()}
                  disabled={!canManage || manifestSubmitting || manifestHealthCheckRunning || manifestValidating}
                  className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                >
                  {manifestSubmitting || manifestHealthCheckRunning ? '处理中...' : '导入并等待就绪'}
                </Button>
              </DialogFooter>
            </DialogContent>
          </Dialog>
          <Dialog open={showCreateDialog} onOpenChange={setShowCreateDialog}>
            <DialogTrigger asChild>
              <Button disabled={!canManage} className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white">
                <Plus className="w-4 h-4 mr-2" />
                创建部署
              </Button>
            </DialogTrigger>
            <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-2xl max-h-[80vh] overflow-y-auto">
            <DialogHeader>
              <DialogTitle>创建新部署</DialogTitle>
              <DialogDescription className="text-[#d5d5d5]">
                配置应用部署参数，自动生成 K8s 部署配置
              </DialogDescription>
            </DialogHeader>
            <div className="space-y-4 mt-4">
              {(createDraftRestored || Object.values(formData).some((value) => typeof value === 'string' ? value.trim().length > 0 : Boolean(value))) ? (
                <div className="rounded-xl border border-emerald-500/20 bg-emerald-500/10 p-3 text-xs text-emerald-300">
                  创建部署表单已自动保存为本地草稿，页面刷新或误关闭后可继续恢复。
                </div>
              ) : null}
              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-[#d5d5d5]">应用名称</Label>
                  <Input
                    value={formData.name}
                    onChange={(e) => setFormData({ ...formData, name: e.target.value })}
                    placeholder="my-app"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">命名空间</Label>
                  <Select
                    value={formData.namespace}
                    onValueChange={(value) => setFormData({ ...formData, namespace: value })}
                  >
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    {availableNamespaces.map((namespace) => (
                      <SelectItem key={namespace.name} value={namespace.name} className="text-white focus:text-white">
                        {namespace.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                </div>
              </div>

              <div>
                <Label className="text-[#d5d5d5]">选择镜像</Label>
                <Select
                  value={formData.imageId}
                  onValueChange={(value) => {
                    const image = images.find((i) => i.id === value);
                    if (image) {
                      setFormData({
                        ...formData,
                        imageId: image.id,
                        image: image.fullName,
                        tag: image.tag,
                      });
                    }
                  }}
                >
                  <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                    <SelectValue placeholder="选择 Harbor 镜像" />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951] text-white">
                    {images.map((image) => (
                      <SelectItem key={image.id} value={image.id} className="text-white focus:text-white">
                        {image.name}:{image.tag}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {!hasAvailableImages ? (
                  <p className="mt-2 text-xs text-amber-300">
                    当前无可用镜像，请先到镜像管理推送镜像后再创建部署。
                  </p>
                ) : null}
              </div>

              <div>
                <Label className="text-[#d5d5d5]">副本数</Label>
                <div className="flex items-center gap-4 mt-1">
                  <Input
                    type="number"
                    min={1}
                    max={10}
                    value={formData.replicas}
                    onChange={(e) =>
                      setFormData({ ...formData, replicas: parseInt(e.target.value) || 1 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white w-24"
                  />
                  <span className="text-[#d5d5d5] text-sm">Pod 实例数量</span>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4">
                <div>
                  <Label className="text-[#d5d5d5]">容器端口</Label>
                  <Input
                    type="number"
                    value={formData.containerPort}
                    onChange={(e) =>
                      setFormData({ ...formData, containerPort: parseInt(e.target.value) || 80 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
                <div>
                  <Label className="text-[#d5d5d5]">服务端口</Label>
                  <Input
                    type="number"
                    value={formData.servicePort}
                    onChange={(e) =>
                      setFormData({ ...formData, servicePort: parseInt(e.target.value) || 80 })
                    }
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
              </div>

              <div className="flex items-center gap-4">
                <Switch
                  checked={formData.ingressEnabled}
                  onCheckedChange={(checked) =>
                    setFormData({ ...formData, ingressEnabled: checked })
                  }
                />
                <Label className="text-[#d5d5d5]">启用 Ingress 访问</Label>
              </div>

              {formData.ingressEnabled && (
                <div>
                  <Label className="text-[#d5d5d5]">Ingress Host（可选）</Label>
                  <Input
                    value={formData.ingressHost}
                    onChange={(e) => setFormData({ ...formData, ingressHost: e.target.value })}
                    placeholder="app.office.local 或 10.202.17.74；留空表示无 host 规则"
                    className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                  />
                </div>
              )}

              <div className="rounded-xl border border-white/10 bg-[#252833]/70 p-4">
                <div className="flex items-center gap-4">
                  <Switch
                    checked={formData.persistenceEnabled}
                    onCheckedChange={(checked) =>
                      setFormData((current) => ({
                        ...current,
                        persistenceEnabled: checked,
                        pvcName: checked ? (current.pvcName || `${current.name || 'app'}-data`) : '',
                      }))
                    }
                  />
                  <Label className="text-[#d5d5d5]">启用数据持久化（PVC）</Label>
                </div>
                {formData.persistenceEnabled ? (
                  <div className="mt-4 grid grid-cols-2 gap-4">
                    <div>
                      <Label className="text-[#d5d5d5]">PVC 名称</Label>
                      <Input
                        value={formData.pvcName}
                        onChange={(e) => setFormData({ ...formData, pvcName: e.target.value })}
                        placeholder="my-app-data"
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">挂载路径</Label>
                      <Input
                        value={formData.mountPath}
                        onChange={(e) => setFormData({ ...formData, mountPath: e.target.value })}
                        placeholder="/data"
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">存储容量</Label>
                      <Input
                        value={formData.storageSize}
                        onChange={(e) => setFormData({ ...formData, storageSize: e.target.value })}
                        placeholder="10Gi"
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                    <div>
                      <Label className="text-[#d5d5d5]">访问模式</Label>
                      <Select
                        value={formData.accessMode}
                        onValueChange={(value: 'ReadWriteOnce' | 'ReadWriteMany' | 'ReadOnlyMany') =>
                          setFormData({ ...formData, accessMode: value })
                        }
                      >
                        <SelectTrigger className="bg-[#2a2c38] border-[#474951] text-white mt-1">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent className="bg-[#1f2129] border-[#474951] text-white">
                          <SelectItem value="ReadWriteOnce" className="text-white focus:text-white">ReadWriteOnce</SelectItem>
                          <SelectItem value="ReadWriteMany" className="text-white focus:text-white">ReadWriteMany</SelectItem>
                          <SelectItem value="ReadOnlyMany" className="text-white focus:text-white">ReadOnlyMany</SelectItem>
                        </SelectContent>
                      </Select>
                    </div>
                    <div className="col-span-2">
                      <Label className="text-[#d5d5d5]">StorageClass（可选）</Label>
                      <Input
                        value={formData.storageClassName}
                        onChange={(e) => setFormData({ ...formData, storageClassName: e.target.value })}
                        placeholder="nfs-client"
                        className="bg-[#2a2c38] border-[#474951] text-white mt-1"
                      />
                    </div>
                  </div>
                ) : null}
              </div>
            </div>
            <DialogFooter className="mt-6">
              <Button
                variant="outline"
                onClick={() => setShowCreateDialog(false)}
                className="border-[#474951] text-[#d5d5d5]"
              >
                取消
              </Button>
              <Button
                onClick={handleCreate}
                disabled={!canManage || submitting || !hasAvailableImages || !canSubmitCreateDeployment || releaseActionBlocked}
                className="bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
              >
                <Rocket className="w-4 h-4 mr-2" />
                创建部署
              </Button>
            </DialogFooter>
            </DialogContent>
          </Dialog>
        </div>
      </div>

      <div className="animate-section rounded-2xl border border-white/10 bg-[#1f2129]/70 p-4">
        <div className="flex items-center justify-between gap-3">
          <div>
            <p className="text-sm font-medium text-white">发布前置检查（Harbor / Kubernetes）</p>
            <p className="mt-1 text-xs text-[#d5d5d5]">real 模式下要求 Harbor 与 Kubernetes provider 均配置完成。</p>
          </div>
          <Button
            variant="outline"
            onClick={() => void runReleaseReadinessCheck()}
            className="border-[#474951] text-[#d5d5d5] hover:text-white"
            disabled={releaseReadinessRunning}
          >
            <RefreshCw className={cn('w-4 h-4 mr-2', releaseReadinessRunning && 'animate-spin')} />
            {releaseReadinessRunning ? '检查中...' : '一键检查'}
          </Button>
        </div>
        {platformRuntimeError ? (
          <p className="mt-2 text-xs text-amber-300">{platformRuntimeError}</p>
        ) : null}
        {releaseReadinessError ? (
          <p className="mt-2 text-xs text-amber-300">{releaseReadinessError}</p>
        ) : null}
        {releaseReadinessCheckedAt ? (
          <p className="mt-2 text-xs text-[#d5d5d5]">最近检查: {new Date(releaseReadinessCheckedAt).toLocaleString('zh-CN')}</p>
        ) : null}
        {(releaseSelfCheck || releasePlatformPreflight || releaseNetworkClosure) ? (
          <p className="mt-1 text-xs text-[#d5d5d5]">
            自检失败 {releaseSelfCheck?.summary.failed ?? '-'} · 预检失败 {releasePlatformPreflight?.summary.failed ?? '-'} ·
            外部交换策略 {releaseNetworkClosure?.policy.externalDataExchange ?? '-'}
          </p>
        ) : null}
        {releaseActionBlocked ? (
          <div className="mt-2 rounded-lg border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-200">
            {releaseReadinessBlockers.map((item) => (
              <p key={item}>- {item}</p>
            ))}
          </div>
        ) : (
          <p className="mt-2 text-xs text-emerald-300">前置检查通过，可继续创建部署和提交发布审批。</p>
        )}
      </div>

      {/* Filters */}
      <div className="animate-section flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-[#d5d5d5]" />
          <Input
            placeholder="搜索部署名称、命名空间或镜像..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="pl-10 bg-[#1f2129] border-[#474951] text-white"
          />
        </div>
        <Select
          value={selectedStatus}
          onValueChange={(value) => {
            setSelectedStatus(value);
            setDeploymentStatusFilter(value as typeof deploymentStatusFilter);
          }}
        >
          <SelectTrigger className="w-40 bg-[#1f2129] border-[#474951] text-white">
            <Filter className="w-4 h-4 mr-2" />
            <SelectValue placeholder="状态筛选" />
          </SelectTrigger>
          <SelectContent className="bg-[#1f2129] border-[#474951]">
            <SelectItem value="all">全部状态</SelectItem>
            <SelectItem value="running">运行中</SelectItem>
            <SelectItem value="pending">等待中</SelectItem>
            <SelectItem value="warning">告警中</SelectItem>
            <SelectItem value="stopped">已停止</SelectItem>
            <SelectItem value="failed">失败</SelectItem>
          </SelectContent>
        </Select>
        <Button
          variant="outline"
          onClick={handleRefresh}
          className="border-[#474951] text-[#d5d5d5] hover:text-white"
        >
          <RefreshCw className="w-4 h-4 mr-2" />
          刷新
        </Button>
      </div>

      {selectedStatus !== 'all' && (
        <div className="animate-section flex flex-col gap-3 rounded-2xl border border-[#ff6a3d]/20 bg-[#ff6a3d]/10 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="text-sm">
            <p className="font-medium text-white">
              当前正在查看 `{statusFilterLabels[selectedStatus] || selectedStatus}` 部署视图
            </p>
            <p className="mt-1 text-[#ffd2c4]">
              {selectedStatus === 'warning'
                ? '该筛选包含 Warning 事件命中的部署，以及处于等待中或失败状态的应用。'
                : '你可能是从首页告警卡片或通知跳转进入该筛选。'}
            </p>
          </div>
          <Button
            variant="outline"
            onClick={clearStatusFilter}
            className="border-[#ff6a3d]/40 bg-transparent text-[#ffd2c4] hover:bg-[#ff6a3d]/10 hover:text-white"
          >
            清除筛选
          </Button>
        </div>
      )}

      {/* Deployments Grid */}
      {error && <div className="animate-section text-sm text-red-400">{error}</div>}
      <div className="animate-section grid grid-cols-1 lg:grid-cols-2 gap-4">
        {filteredDeployments.map((deployment, index) => (
          <Card
            key={deployment.id}
            className={cn(
              'bg-[#474951]/50 border-[#474951] hover:border-[#ff6a3d]/50 transition-all duration-300 cursor-pointer',
              isWarningDeployment(deployment.id) && 'border-amber-500/40 bg-amber-500/5',
              selectedDeployment?.id === deployment.id && 'border-[#ff6a3d] shadow-[0_0_0_1px_rgba(255,106,61,0.35)]'
            )}
            style={{ animationDelay: `${index * 0.05}s` }}
            onClick={() => setSelectedDeployment(deployment)}
          >
            <CardContent className="p-5">
              {/* Header */}
              <div className="flex items-start justify-between mb-4">
                <div className="flex items-center gap-3">
                  <div
                    className={cn(
                      'w-10 h-10 rounded-lg flex items-center justify-center',
                      deployment.status === 'running'
                        ? 'bg-green-500/20'
                        : deployment.status === 'pending'
                        ? 'bg-yellow-500/20'
                        : 'bg-gray-500/20'
                    )}
                  >
                    <Rocket
                      className={cn(
                        'w-5 h-5',
                        deployment.status === 'running'
                          ? 'text-green-500'
                          : deployment.status === 'pending'
                          ? 'text-yellow-500'
                          : 'text-gray-400'
                      )}
                    />
                  </div>
                  <div>
                    <h3 className="text-white font-semibold">{deployment.name}</h3>
                    <div className="flex items-center gap-2 mt-0.5">
                      <Badge variant="outline" className="text-xs border-[#474951]">
                        {deployment.namespace}
                      </Badge>
                      {getStatusBadge(deployment.status)}
                      {isWarningDeployment(deployment.id) && (
                        <button
                          type="button"
                          onClick={(event) => {
                            event.stopPropagation();
                            focusDeploymentWarnings(deployment);
                          }}
                          className="inline-flex items-center rounded-full bg-amber-500/20 px-2.5 py-1 text-xs text-amber-200 transition-colors hover:bg-amber-500/30"
                        >
                          <Siren className="mr-1 h-3 w-3" />
                          查看告警
                        </button>
                      )}
                    </div>
                  </div>
                </div>
                <DropdownMenu>
                  <DropdownMenuTrigger asChild>
                    <Button
                      variant="ghost"
                      size="sm"
                      className="text-[#d5d5d5] hover:text-white"
                    >
                      <ChevronDown className="w-4 h-4" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent className="bg-[#1f2129] border-[#474951]">
                    {deployment.status === 'running' && (
                      <DropdownMenuItem
                        className="text-white hover:bg-[#474951] cursor-pointer"
                        disabled={!canManage}
                        onClick={() => handleStop(deployment.id)}
                      >
                        <Square className="w-4 h-4 mr-2" />
                        停止
                      </DropdownMenuItem>
                    )}
                    {(deployment.status === 'stopped' || deployment.status === 'failed') && (
                      <DropdownMenuItem
                        className="text-white hover:bg-[#474951] cursor-pointer"
                        disabled={!canManage}
                        onClick={() => handleRestart(deployment.id)}
                      >
                        <Play className="w-4 h-4 mr-2" />
                        启动
                      </DropdownMenuItem>
                    )}
                    <DropdownMenuItem
                      className="text-white hover:bg-[#474951] cursor-pointer"
                      disabled={!canManage}
                      onClick={() => handleRestart(deployment.id)}
                    >
                      <RotateCcw className="w-4 h-4 mr-2" />
                      重启
                    </DropdownMenuItem>
                    <DropdownMenuItem
                      className="text-red-400 hover:bg-red-500/10 cursor-pointer"
                      disabled={!canManage}
                      onClick={() => {
                        setSelectedDeployment(deployment);
                        setShowDeleteDialog(true);
                      }}
                    >
                      <Trash2 className="w-4 h-4 mr-2" />
                      删除
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>

              {/* Info */}
              <div className="space-y-2 mb-4">
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">镜像</span>
                  <span className="text-white font-mono text-xs truncate max-w-[200px]">
                    {deployment.image}
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">副本</span>
                  <span className="text-white">
                    {deployment.availableReplicas}/{deployment.replicas} 可用
                  </span>
                </div>
                <div className="flex items-center justify-between text-sm">
                  <span className="text-[#d5d5d5]">端口映射</span>
                  <span className="text-white font-mono text-xs">
                    {deployment.ports.map((p) => `${p.containerPort}:${p.servicePort}`).join(', ')}
                  </span>
                </div>
                {deployment.persistence?.enabled ? (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#d5d5d5]">存储</span>
                    <span className="text-white font-mono text-xs">
                      {deployment.persistence.pvcName} ({deployment.persistence.size}) @ {deployment.persistence.mountPath}
                    </span>
                  </div>
                ) : null}
                {deployment.ingressEnabled && deployment.ingressHost ? (
                  <div className="flex items-center justify-between text-sm">
                    <span className="text-[#d5d5d5]">访问地址</span>
                    <a
                      href={`http://${deployment.ingressHost}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="text-[#ff6a3d] hover:underline flex items-center gap-1"
                    >
                      {deployment.ingressHost}
                      <ExternalLink className="w-3 h-3" />
                    </a>
                  </div>
                ) : null}
              </div>

              {/* Footer */}
              <div className="flex items-center justify-between pt-3 border-t border-[#474951]">
                <div className="flex items-center gap-1 text-xs text-[#d5d5d5]">
                  <Clock className="w-3 h-3" />
                  更新于 {new Date(deployment.updatedAt).toLocaleString('zh-CN')}
                </div>
                <div className="flex gap-2">
                  {deployment.status === 'running' && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-yellow-500 hover:text-yellow-400 hover:bg-yellow-500/10"
                      disabled={!canManage}
                      onClick={() => void handleStop(deployment.id)}
                    >
                      <Square className="w-4 h-4" />
                    </Button>
                  )}
                  {(deployment.status === 'stopped' || deployment.status === 'failed') && (
                    <Button
                      size="sm"
                      variant="ghost"
                      className="text-green-500 hover:text-green-400 hover:bg-green-500/10"
                      disabled={!canManage}
                      onClick={() => void handleRestart(deployment.id)}
                    >
                      <Play className="w-4 h-4" />
                    </Button>
                  )}
                  <Button
                    size="sm"
                    variant="ghost"
                    className="text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                    disabled={!canManage}
                    onClick={() => void handleRestart(deployment.id)}
                  >
                    <RotateCcw className="w-4 h-4" />
                  </Button>
                </div>
              </div>
              {selectedDeployment?.id === deployment.id && deploymentEvents[0] ? (
                <div
                  className={cn(
                    'mt-3 rounded-xl p-3 text-xs',
                    deploymentEvents[0].type === 'Warning'
                      ? 'border border-red-500/20 bg-red-500/10 text-red-200'
                      : 'border border-amber-500/20 bg-amber-500/10 text-amber-200'
                  )}
                >
                  最近事件: {deploymentEvents[0].reason} · {deploymentEvents[0].message}
                </div>
              ) : null}
            </CardContent>
          </Card>
        ))}
      </div>

      {selectedDeployment && (
        <Card ref={resourceSectionRef} className="animate-section bg-[#474951]/40 border-[#474951]">
          <CardContent className="p-5 space-y-4">
            <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h2 className="text-lg font-semibold text-white">部署资源视图</h2>
                <p className="mt-1 text-sm text-[#d5d5d5]">
                  当前查看 `{selectedDeployment.name}` 在 `{selectedDeployment.namespace}` 命名空间下的实时资源。
                </p>
              </div>
              <Button
                variant="outline"
                onClick={() => void loadDeploymentResources(selectedDeployment)}
                className="border-[#474951] text-[#d5d5d5] hover:text-white"
              >
                <RefreshCw className={cn('w-4 h-4 mr-2', resourceLoading && 'animate-spin')} />
                刷新资源
              </Button>
            </div>

            {resourceError ? (
              <div className="rounded-2xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
                {resourceError}
              </div>
            ) : null}

            <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4 space-y-4">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="flex items-center gap-2 text-white font-medium">
                    <ShieldCheck className="w-4 h-4 text-[#ff6a3d]" />
                    发布治理
                  </h3>
                  <p className="mt-1 text-xs text-[#d5d5d5]">
                    审批通过后执行镜像发布，所有变更记录可追溯，并支持一键回滚。
                  </p>
                </div>
                <Button
                  variant="outline"
                  onClick={() => void handleRefreshGovernance()}
                  className="border-[#474951] text-[#d5d5d5] hover:text-white"
                >
                  <RefreshCw className={cn('w-4 h-4 mr-2', governanceLoading && 'animate-spin')} />
                  刷新治理
                </Button>
                <Select value={exportTemplate} onValueChange={(value) => setExportTemplate(value as typeof exportTemplate)}>
                  <SelectTrigger className="h-9 w-40 bg-[#1f2129] border-[#474951] text-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent className="bg-[#1f2129] border-[#474951]">
                    <SelectItem value="detailed">运维明细版</SelectItem>
                    <SelectItem value="summary">管理摘要版</SelectItem>
                  </SelectContent>
                </Select>
                <Button
                  variant="outline"
                  onClick={() => void handleExportAudit()}
                  disabled={!canManage || exportSubmitting}
                  className="border-[#474951] text-[#d5d5d5] hover:text-white"
                >
                  <Download className="w-4 h-4 mr-2" />
                  {exportSubmitting ? '导出中...' : '导出审计'}
                </Button>
                <Button
                  variant="outline"
                  onClick={handleResetGovernanceFilters}
                  className="border-[#474951] text-[#d5d5d5] hover:text-white"
                >
                  重置筛选
                </Button>
              </div>

              {governanceError ? (
                <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-3 text-xs text-red-300">
                  {governanceError}
                </div>
              ) : null}

              <div className="grid gap-3 md:grid-cols-3">
                <div className="rounded-xl bg-[#262935] p-3">
                  <p className="text-xs text-[#d5d5d5]">待审批</p>
                  <p className="mt-1 text-lg font-semibold text-white">
                    {pendingRequestTotal}
                  </p>
                </div>
                <div className="rounded-xl bg-[#262935] p-3">
                  <p className="text-xs text-[#d5d5d5]">可回滚版本</p>
                  <p className="mt-1 text-lg font-semibold text-white">{rollbackCandidates.length}</p>
                </div>
                <div className="rounded-xl bg-[#262935] p-3">
                  <p className="text-xs text-[#d5d5d5]">变更记录</p>
                  <p className="mt-1 text-lg font-semibold text-white">{changeLog.length}</p>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3 space-y-3">
                  <p className="text-sm text-white font-medium">提交发布审批</p>
                  {(releaseDraftRestored || Boolean(releaseTargetImage) || Boolean(releaseReason.trim())) ? (
                    <p className="text-xs text-emerald-300">发布参数已自动保存为本地草稿，失败或刷新后可继续提交。</p>
                  ) : null}
                  <Select value={releaseTargetImage} onValueChange={setReleaseTargetImage}>
                    <SelectTrigger className="bg-[#1f2129] border-[#474951] text-white">
                      <SelectValue placeholder="选择目标镜像" />
                    </SelectTrigger>
                    <SelectContent className="bg-[#1f2129] border-[#474951] text-white">
                      {images.map((image) => (
                        <SelectItem key={image.id} value={image.fullName} className="text-white focus:text-white">
                          {image.name}:{image.tag}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Input
                    value={releaseReason}
                    onChange={(event) => setReleaseReason(event.target.value)}
                    className="bg-[#1f2129] border-[#474951] text-white"
                    placeholder="变更原因"
                  />
                  <Button
                    variant="outline"
                    onClick={() => void handleRunReleasePrecheck()}
                    disabled={!canManage || releasePrecheckLoading || !releaseTargetImage}
                    className="w-full border-[#474951] text-[#d5d5d5] hover:text-white"
                  >
                    <RefreshCw className={cn('w-4 h-4 mr-2', releasePrecheckLoading && 'animate-spin')} />
                    {releasePrecheckLoading ? '预检中...' : '执行发布预检'}
                  </Button>
                  {releasePrecheckReport ? (
                    <div className="rounded-lg border border-white/10 bg-[#1f2129] p-2 text-xs space-y-1">
                      {releasePrecheckReport.checks.map((check) => (
                        <p
                          key={check.id}
                          className={
                            check.status === 'failed'
                              ? 'text-red-300'
                              : check.status === 'warning'
                              ? 'text-yellow-300'
                              : 'text-green-300'
                          }
                        >
                          {check.name}: {check.detail}
                        </p>
                      ))}
                    </div>
                  ) : null}
                  <Button
                    onClick={() => void handleCreateReleaseRequest()}
                    disabled={!canManage || releaseSubmitting || !releaseTargetImage || selectedTargetIsCurrentImage || releaseActionBlocked}
                    className="w-full bg-[#ff6a3d] hover:bg-[#ff6a3d]/90 text-white"
                  >
                    提交审批
                  </Button>
                  {releaseActionBlocked ? (
                    <p className="text-xs text-red-300">前置检查未通过，请先完成 Harbor/Kubernetes real 模式配置。</p>
                  ) : null}
                  {selectedTargetIsCurrentImage ? (
                    <p className="text-xs text-amber-300">目标镜像与当前部署镜像相同，无法提交审批。</p>
                  ) : (
                    <p className="text-xs text-[#9ea0a8]">
                      提交审批需要管理员或开发者角色，审批通过/驳回和回滚仅管理员可执行。
                    </p>
                  )}
                </div>

                <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3">
                  <p className="text-sm text-white font-medium">审批队列</p>
                  <div className="mt-2">
                    <Input
                      value={releaseApplicantFilter}
                      onChange={(event) => setReleaseApplicantFilter(event.target.value)}
                      className="bg-[#1f2129] border-[#474951] text-white"
                      placeholder="按申请人过滤"
                    />
                  </div>
                  <div className="mt-3 space-y-2 max-h-48 overflow-auto">
                    {pendingReleaseRequests.slice(0, 5).map((item) => (
                      <div key={item.id} className="rounded-lg bg-[#1f2129] p-3">
                        <p className="text-xs text-[#d5d5d5]">{item.currentImage} → {item.targetImage}</p>
                        <p className="mt-1 text-xs text-[#d5d5d5]">申请人: {item.requestedBy.name}</p>
                        <p className="mt-1 text-xs text-[#d5d5d5]">申请时间: {new Date(item.requestedAt).toLocaleString('zh-CN')}</p>
                        <p className="mt-1 text-xs text-[#9ea0a8]">变更原因: {item.reason}</p>
                        <div className="mt-2 flex gap-2">
                          <Button
                            size="sm"
                            onClick={() => void handleApproveReleaseRequest(item.id)}
                            disabled={releaseSubmitting || !isAdmin}
                            className="bg-green-600 hover:bg-green-700 text-white"
                          >
                            通过
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            onClick={() => void handleRejectReleaseRequest(item.id)}
                            disabled={releaseSubmitting || !isAdmin}
                            className="border-[#474951] text-[#d5d5d5]"
                          >
                            驳回
                          </Button>
                        </div>
                      </div>
                    ))}
                    {!pendingReleaseRequests.length ? (
                      <div className="rounded-lg border border-dashed border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                        当前没有待审批发布请求
                      </div>
                    ) : null}
                    {!isAdmin && pendingReleaseRequests.length > 0 ? (
                      <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-200">
                        当前账号为只读审批视图，审批通过/驳回请使用管理员账号。
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs text-[#d5d5d5]">
                    <span>
                      第 {pendingRequestPage}/{pendingRequestTotalPages} 页 · 共 {pendingRequestTotal} 条
                    </span>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#474951] text-[#d5d5d5]"
                        disabled={pendingRequestPage <= 1}
                        onClick={() => setPendingRequestPage((page) => Math.max(page - 1, 1))}
                      >
                        上一页
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#474951] text-[#d5d5d5]"
                        disabled={pendingRequestPage >= pendingRequestTotalPages}
                        onClick={() => setPendingRequestPage((page) => Math.min(page + 1, pendingRequestTotalPages))}
                      >
                        下一页
                      </Button>
                    </div>
                  </div>
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3">
                  <p className="flex items-center gap-2 text-sm text-white font-medium">
                    <History className="w-4 h-4 text-[#ff6a3d]" />
                    最近变更
                  </p>
                  <div className="mt-3 grid gap-2 sm:grid-cols-2">
                    <Input
                      value={changeOperatorFilter}
                      onChange={(event) => setChangeOperatorFilter(event.target.value)}
                      className="bg-[#1f2129] border-[#474951] text-white"
                      placeholder="按操作者过滤"
                    />
                    <Select value={changeTimeRange} onValueChange={(value) => setChangeTimeRange(value as typeof changeTimeRange)}>
                      <SelectTrigger className="bg-[#1f2129] border-[#474951] text-white">
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent className="bg-[#1f2129] border-[#474951]">
                        <SelectItem value="all">全部时间</SelectItem>
                        <SelectItem value="24h">最近 24 小时</SelectItem>
                        <SelectItem value="7d">最近 7 天</SelectItem>
                        <SelectItem value="30d">最近 30 天</SelectItem>
                      </SelectContent>
                    </Select>
                  </div>
                  <div className="mt-3 space-y-2 max-h-52 overflow-auto">
                    {changeLog.map((record) => (
                      <div key={record.id} className="rounded-lg bg-[#1f2129] p-3 text-xs text-[#d5d5d5]">
                        <p className="text-white">{record.type.toUpperCase()}</p>
                        <p className="mt-1">{record.fromImage || '-'} → {record.toImage || '-'}</p>
                        <p className="mt-1">操作人: {record.operator.name}</p>
                        {record.reason ? <p className="mt-1 text-[#d5d5d5]">原因: {record.reason}</p> : null}
                        <p className="mt-1 text-[#9ea0a8]">{new Date(record.createdAt).toLocaleString('zh-CN')}</p>
                      </div>
                    ))}
                    {!changeLog.length ? (
                      <div className="rounded-lg border border-dashed border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                        当前筛选条件下暂无变更记录
                      </div>
                    ) : null}
                  </div>
                  <div className="mt-3 flex items-center justify-between text-xs text-[#d5d5d5]">
                    <span>
                      第 {changeLogPage}/{changeLogTotalPages} 页 · 共 {changeLogTotal} 条
                    </span>
                    <div className="flex gap-2">
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#474951] text-[#d5d5d5]"
                        disabled={changeLogPage <= 1}
                        onClick={() => setChangeLogPage((page) => Math.max(page - 1, 1))}
                      >
                        上一页
                      </Button>
                      <Button
                        size="sm"
                        variant="outline"
                        className="border-[#474951] text-[#d5d5d5]"
                        disabled={changeLogPage >= changeLogTotalPages}
                        onClick={() => setChangeLogPage((page) => Math.min(page + 1, changeLogTotalPages))}
                      >
                        下一页
                      </Button>
                    </div>
                  </div>
                </div>

                <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3">
                  <p className="flex items-center gap-2 text-sm text-white font-medium">
                    <Undo2 className="w-4 h-4 text-[#ff6a3d]" />
                    回滚候选
                  </p>
                  <div className="mt-3 space-y-2 max-h-52 overflow-auto">
                    {rollbackCandidates.slice(0, 5).map((candidate) => (
                      <div key={candidate.changeId} className="rounded-lg bg-[#1f2129] p-3 text-xs text-[#d5d5d5]">
                        <p className="text-white">{candidate.image}</p>
                        <p className="mt-1">来源: {candidate.type} · {candidate.operatorName}</p>
                        <p className="mt-1 text-[#9ea0a8]">{new Date(candidate.createdAt).toLocaleString('zh-CN')}</p>
                        <Button
                          size="sm"
                          className="mt-2 bg-amber-600 hover:bg-amber-700 text-white"
                          onClick={() => void handleRollback(candidate)}
                          disabled={releaseSubmitting || !isAdmin}
                        >
                          回滚到该版本
                        </Button>
                      </div>
                    ))}
                    {!rollbackCandidates.length ? (
                      <div className="rounded-lg border border-dashed border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                        当前无可回滚目标
                      </div>
                    ) : null}
                    {!isAdmin && rollbackCandidates.length > 0 ? (
                      <div className="rounded-lg border border-amber-500/20 bg-amber-500/10 p-3 text-xs text-amber-200">
                        回滚操作受限，仅管理员可执行。
                      </div>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3">
                <p className="text-sm text-white font-medium">最近审批结果</p>
                <div className="mt-2">
                  <Input
                    value={releaseReviewerFilter}
                    onChange={(event) => setReleaseReviewerFilter(event.target.value)}
                    className="bg-[#1f2129] border-[#474951] text-white"
                    placeholder="按审批人过滤"
                  />
                </div>
                <div className="mt-3 space-y-2 max-h-40 overflow-auto">
                  {reviewedReleaseRequests.slice(0, 4).map((item) => (
                    <div key={item.id} className="rounded-lg bg-[#1f2129] p-3 text-xs text-[#d5d5d5]">
                      <p className="text-white">{item.status === 'approved' ? '已通过' : '已驳回'} · {item.deploymentName}</p>
                      <p className="mt-1">{item.currentImage} → {item.targetImage}</p>
                      <p className="mt-1">审批人: {item.reviewedBy?.name || '-'}</p>
                      <p className="mt-1">审批时间: {item.reviewedAt ? new Date(item.reviewedAt).toLocaleString('zh-CN') : '-'}</p>
                      {item.reviewComment ? <p className="mt-1 text-[#9ea0a8]">备注: {item.reviewComment}</p> : null}
                    </div>
                  ))}
                  {!reviewedReleaseRequests.length ? (
                    <div className="rounded-lg border border-dashed border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                      暂无审批完成记录
                    </div>
                  ) : null}
                </div>
                <div className="mt-3 flex items-center justify-between text-xs text-[#d5d5d5]">
                  <span>
                    第 {reviewedRequestPage}/{reviewedRequestTotalPages} 页 · 共 {reviewedRequestTotal} 条
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-[#474951] text-[#d5d5d5]"
                      disabled={reviewedRequestPage <= 1}
                      onClick={() => setReviewedRequestPage((page) => Math.max(page - 1, 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-[#474951] text-[#d5d5d5]"
                      disabled={reviewedRequestPage >= reviewedRequestTotalPages}
                      onClick={() => setReviewedRequestPage((page) => Math.min(page + 1, reviewedRequestTotalPages))}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              </div>

              <div className="rounded-xl border border-white/10 bg-[#262935]/70 p-3">
                <div className="flex items-center justify-between gap-3">
                  <p className="text-sm text-white font-medium">最近导出历史</p>
                  <Select
                    value={exportStatusFilter}
                    onValueChange={(value) => setExportStatusFilter(value as typeof exportStatusFilter)}
                  >
                    <SelectTrigger className="h-8 w-40 bg-[#1f2129] border-[#474951] text-white">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent className="bg-[#1f2129] border-[#474951]">
                      <SelectItem value="all">全部状态</SelectItem>
                      <SelectItem value="queued">排队中</SelectItem>
                      <SelectItem value="running">处理中</SelectItem>
                      <SelectItem value="succeeded">已完成</SelectItem>
                      <SelectItem value="failed">失败</SelectItem>
                    </SelectContent>
                  </Select>
                </div>

                <div className="mt-3 space-y-2 max-h-48 overflow-auto">
                  {exportTasks.map((task) => (
                    <div key={task.id} className="rounded-lg bg-[#1f2129] p-3 text-xs text-[#d5d5d5]">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-white">{task.fileName || `任务 ${task.id.slice(0, 8)}`}</p>
                        <Badge className="border-0 bg-white/10 text-[#d5d5d5]">
                          {task.status}
                        </Badge>
                      </div>
                      <p className="mt-1">
                        变更 {task.summary.changeRecordCount} 条 · 审批 {task.summary.releaseRequestCount} 条 · 联动 {task.summary.opsAuditCount ?? 0} 条
                      </p>
                      <p className="mt-1 text-[#9ea0a8]">
                        模板: {task.filters.template === 'summary' ? '管理摘要版' : '运维明细版'}
                      </p>
                      {task.artifactDigest ? (
                        <p className="mt-1 text-[#9ea0a8]">
                          SHA-256: {task.artifactDigest.slice(0, 16)}...
                          {task.artifactSizeBytes ? ` · ${task.artifactSizeBytes} bytes` : ''}
                        </p>
                      ) : null}
                      {auditDigestChecks[task.id] ? (
                        <p className={cn(
                          'mt-1',
                          auditDigestChecks[task.id].status === 'passed' && 'text-green-300',
                          auditDigestChecks[task.id].status === 'failed' && 'text-red-300',
                          auditDigestChecks[task.id].status === 'error' && 'text-amber-300'
                        )}>
                          {auditDigestChecks[task.id].message}
                        </p>
                      ) : null}
                      <p className="mt-1 text-[#9ea0a8]">创建时间: {new Date(task.createdAt).toLocaleString('zh-CN')}</p>
                      {task.error ? <p className="mt-1 text-red-300">失败原因: {task.error}</p> : null}
                      {task.status === 'succeeded' ? (
                        <div className="mt-2 flex items-center gap-2">
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-[#474951] text-[#d5d5d5]"
                            onClick={() => void handleDownloadAuditTask(task.id, task.fileName)}
                          >
                            下载文件
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            className="border-[#474951] text-[#d5d5d5]"
                            onClick={() => void handleVerifyAuditDigest(task)}
                            disabled={!task.artifactDigest || auditDigestCheckingTaskId === task.id}
                          >
                            {auditDigestCheckingTaskId === task.id ? '校验中...' : '校验摘要'}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                  {!exportTasks.length ? (
                    <div className="rounded-lg border border-dashed border-white/10 bg-[#1f2129]/70 p-3 text-xs text-[#d5d5d5]">
                      暂无导出任务
                    </div>
                  ) : null}
                </div>

                <div className="mt-3 flex items-center justify-between text-xs text-[#d5d5d5]">
                  <span>
                    第 {exportTaskPage}/{exportTaskTotalPages} 页 · 共 {exportTaskTotal} 条
                  </span>
                  <div className="flex gap-2">
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-[#474951] text-[#d5d5d5]"
                      disabled={exportTaskPage <= 1}
                      onClick={() => setExportTaskPage((page) => Math.max(page - 1, 1))}
                    >
                      上一页
                    </Button>
                    <Button
                      size="sm"
                      variant="outline"
                      className="border-[#474951] text-[#d5d5d5]"
                      disabled={exportTaskPage >= exportTaskTotalPages}
                      onClick={() => setExportTaskPage((page) => Math.min(page + 1, exportTaskTotalPages))}
                    >
                      下一页
                    </Button>
                  </div>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-3">
              <div className="rounded-2xl bg-[#1f2129]/80 p-4">
                <p className="text-xs text-[#d5d5d5]">Pods</p>
                <p className="mt-2 text-lg font-semibold text-white">{deploymentPods.length}</p>
              </div>
              <div className="rounded-2xl bg-[#1f2129]/80 p-4">
                <p className="text-xs text-[#d5d5d5]">Services</p>
                <p className="mt-2 text-lg font-semibold text-white">{deploymentServices.length}</p>
              </div>
              <div className="rounded-2xl bg-[#1f2129]/80 p-4">
                <p className="text-xs text-[#d5d5d5]">Ingresses</p>
                <p className="mt-2 text-lg font-semibold text-white">{deploymentIngresses.length}</p>
              </div>
            </div>

            <div className="grid gap-4 xl:grid-cols-4">
              <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-[#ff6a3d]" />
                  <p className="font-medium text-white">Pods</p>
                </div>
                <div className="mt-4 space-y-3 text-sm">
                  {deploymentPods.length ? deploymentPods.map((pod) => (
                    <div key={pod.name} className="rounded-xl bg-[#262935] p-3">
                      <div className="flex items-start justify-between gap-3">
                        <div>
                          <p className="text-white">{pod.name}</p>
                          <p className="mt-1 text-[#d5d5d5]">状态: {pod.status}</p>
                          <p className="mt-1 text-[#d5d5d5]">节点: {pod.node}</p>
                        </div>
                        <Button
                          size="sm"
                          variant="ghost"
                          className="text-[#ff6a3d] hover:text-[#ff6a3d] hover:bg-[#ff6a3d]/10"
                          onClick={() => void handleOpenPodLog(pod)}
                        >
                          <Terminal className="w-4 h-4 mr-1" />
                          日志
                        </Button>
                      </div>
                    </div>
                  )) : (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#262935] p-3 text-[#d5d5d5]">
                      {resourceLoading ? '正在读取 Pods...' : '未匹配到 Pods'}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center gap-2">
                  <Boxes className="w-4 h-4 text-[#ff6a3d]" />
                  <p className="font-medium text-white">Services</p>
                </div>
                <div className="mt-4 space-y-3 text-sm">
                  {deploymentServices.length ? deploymentServices.map((service) => (
                    <div key={service.name} className="rounded-xl bg-[#262935] p-3">
                      <p className="text-white">{service.name}</p>
                      <p className="mt-1 text-[#d5d5d5]">类型: {service.type}</p>
                      <p className="mt-1 text-[#d5d5d5]">
                        端口: {service.ports.map((port) => `${port.servicePort}:${port.containerPort}`).join(', ')}
                      </p>
                    </div>
                  )) : (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#262935] p-3 text-[#d5d5d5]">
                      {resourceLoading ? '正在读取 Services...' : '未匹配到 Services'}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center gap-2">
                  <Globe className="w-4 h-4 text-[#ff6a3d]" />
                  <p className="font-medium text-white">Ingresses</p>
                </div>
                <div className="mt-4 space-y-3 text-sm">
                  {deploymentIngresses.length ? deploymentIngresses.map((ingress) => (
                    <div key={ingress.name} className="rounded-xl bg-[#262935] p-3">
                      <p className="text-white">{ingress.name}</p>
                      <p className="mt-1 text-[#d5d5d5]">Host: {ingress.host || '-'}</p>
                      <p className="mt-1 text-[#d5d5d5]">
                        后端: {ingress.backend.serviceName}:{ingress.backend.servicePort}
                      </p>
                    </div>
                  )) : (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#262935] p-3 text-[#d5d5d5]">
                      {resourceLoading ? '正在读取 Ingresses...' : '未匹配到 Ingresses'}
                    </div>
                  )}
                </div>
              </div>

              <div className="rounded-2xl border border-white/10 bg-[#1f2129]/80 p-4">
                <div className="flex items-center gap-2">
                  <Siren className="w-4 h-4 text-[#ff6a3d]" />
                  <p className="font-medium text-white">最近事件</p>
                </div>
                <div className="mt-4 space-y-3 text-sm">
                  {deploymentEvents.length ? deploymentEvents.slice(0, 5).map((event) => (
                    <div key={event.id} className="rounded-xl bg-[#262935] p-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-white">{event.reason}</p>
                        <div className="flex items-center gap-2">
                          {event.type === 'Warning' ? (
                            <Button
                              size="sm"
                              variant="ghost"
                              className="h-7 px-2 text-[#ffb093] hover:bg-[#ff6a3d]/10 hover:text-white"
                              onClick={() => void handleOpenEventLog(event)}
                            >
                              <Terminal className="mr-1 h-3.5 w-3.5" />
                              查看相关日志
                            </Button>
                          ) : null}
                          <Badge className={cn(
                            'border-0',
                            event.type === 'Warning' ? 'bg-red-500/20 text-red-300' : 'bg-white/10 text-[#d5d5d5]'
                          )}>
                            {event.type}
                          </Badge>
                        </div>
                      </div>
                      <p className="mt-1 text-[#d5d5d5]">{event.message}</p>
                      <p className="mt-2 text-xs text-[#ffd2c4]">
                        处置提示: {event.hint || '建议结合最近事件与 Pod 日志进一步定位。'}
                      </p>
                      <div className="mt-2 inline-flex items-center rounded-full bg-white/5 px-2.5 py-1 text-xs text-[#d5d5d5]">
                        涉及对象: {event.involvedKind} / {event.involvedName}
                      </div>
                      <p className="mt-1 text-xs text-[#9ea0a8]">
                        {event.involvedKind} / {event.involvedName} · {new Date(event.lastTimestamp).toLocaleString('zh-CN')}
                      </p>
                    </div>
                  )) : (
                    <div className="rounded-xl border border-dashed border-white/10 bg-[#262935] p-3 text-[#d5d5d5]">
                      {resourceLoading ? '正在读取事件...' : '未读取到相关事件'}
                    </div>
                  )}
                </div>
              </div>
            </div>
          </CardContent>
        </Card>
      )}

      {/* Empty State */}
      {filteredDeployments.length === 0 && (
        <div className="animate-section flex flex-col items-center justify-center py-16">
          <div className="w-20 h-20 rounded-full bg-[#1f2129] flex items-center justify-center mb-4">
            <Rocket className="w-10 h-10 text-[#d5d5d5]" />
          </div>
          <h3 className="text-white font-semibold mb-2">未找到部署</h3>
          <p className="text-[#d5d5d5] text-sm">
            尝试调整筛选条件或创建新部署
          </p>
        </div>
      )}

      {/* Delete Dialog */}
      <Dialog open={showDeleteDialog} onOpenChange={setShowDeleteDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <AlertCircle className="w-5 h-5 text-red-500" />
              确认删除部署
            </DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              此操作将删除该部署及其所有关联资源，不可撤销。
            </DialogDescription>
          </DialogHeader>
          {selectedDeployment && (
            <div className="mt-4 p-4 rounded-lg bg-[#2a2c38]">
              <p className="text-white font-medium">{selectedDeployment.name}</p>
              <p className="text-[#d5d5d5] text-sm">
                命名空间: {selectedDeployment.namespace}
              </p>
            </div>
          )}
          <DialogFooter className="mt-6">
            <Button
              variant="outline"
              onClick={() => setShowDeleteDialog(false)}
              className="border-[#474951] text-[#d5d5d5]"
            >
              取消
            </Button>
            <Button
              onClick={handleDelete}
              disabled={!canManage || submitting}
              className="bg-red-500 hover:bg-red-600 text-white"
            >
              <Trash2 className="w-4 h-4 mr-2" />
              确认删除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog open={showPodLogDialog} onOpenChange={setShowPodLogDialog}>
        <DialogContent className="bg-[#1f2129] border-[#474951] text-white max-w-4xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Terminal className="w-5 h-5 text-[#ff6a3d]" />
              Pod 日志
            </DialogTitle>
            <DialogDescription className="text-[#d5d5d5]">
              {podLog ? `${podLog.namespace} / ${podLog.podName}` : '读取当前 Pod 的最近日志输出'}
            </DialogDescription>
          </DialogHeader>
          {podLogError ? (
            <div className="rounded-xl border border-red-500/20 bg-red-500/10 p-4 text-sm text-red-300">
              {podLogError}
            </div>
          ) : null}
          <div className="rounded-xl bg-[#0d0e12] p-4 font-mono text-sm text-[#d5d5d5]">
            <pre className="max-h-[420px] overflow-auto whitespace-pre-wrap break-all">
              {podLogLoading ? '正在读取日志...' : podLog?.content || '暂无日志内容'}
            </pre>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
