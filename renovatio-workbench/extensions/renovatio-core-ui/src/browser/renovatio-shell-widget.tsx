import { Message, ReactWidget } from '@theia/core/lib/browser';
import { EnvVariable, EnvVariablesServer } from '@theia/core/lib/common/env-variables';
import { inject, injectable, postConstruct } from '@theia/core/shared/inversify';
import React from '@theia/core/shared/react';
import { DiagramCanvas, type DiagramEdgeVM, type DiagramEvent } from '@renovatio/diagram-canvas/lib/browser';
import type { CSSProperties } from 'react';
import { architectureToDiagram } from './architecture-diagram-mapper';
import { domainModelToDiagram } from './domain-diagram-mapper';
import { domainDiagramViewport, DOMAIN_CATALOG_PAGE_SIZE } from './domain-viewport';
import { ArchitectureNode } from './architecture-node';
import { DomainClassNode } from './domain-class-node';
import { DomainErNode } from './domain-er-node';
import { DomainErMarkerDefs, markerUrl } from './domain-er-markers';

export type RenovatioAreaId = 'project' | 'analysis' | 'domain' | 'architecture' | 'shadow' | 'ai' | 'changes' | 'equivalence';
type ShellState = 'loading' | 'ready' | 'empty' | 'permission-denied' | 'error';

interface RenovatioArea {
    id: RenovatioAreaId;
    coordinate: string;
    label: string;
    summary: string;
}

const AREAS: readonly RenovatioArea[] = [
    { id: 'project', coordinate: 'ACT.01', label: 'Project', summary: 'Sources, copybooks, JCL and project evidence.' },
    { id: 'analysis', coordinate: 'ACT.02', label: 'Analysis', summary: 'Readiness signals, inventory and execution runs.' },
    { id: 'domain', coordinate: 'ACT.03', label: 'Domain', summary: 'Neutral business model, provenance and versioned corrections.' },
    { id: 'architecture', coordinate: 'ACT.04', label: 'Architecture', summary: 'Target architecture views and dependency boundaries.' },
    { id: 'shadow', coordinate: 'ACT.05', label: 'Shadow', summary: 'Pre-generation diff, impact analysis and evidence traceability.' },
    { id: 'ai', coordinate: 'ACT.06', label: 'AI', summary: 'Governed suggestions, provenance and review boundaries.' },
    { id: 'changes', coordinate: 'ACT.07', label: 'Changes', summary: 'Reviewable change sets, approvals, apply and rollback.' },
    { id: 'equivalence', coordinate: 'ACT.08', label: 'Equivalence', summary: 'Evidence, test deltas and acceptance history.' }
];

const PROJECT_ASSETS = [
    { group: 'COBOL sources', items: ['PAYROLL.CBL', 'LEDGER.CBL'] },
    { group: 'Copybooks', items: ['COMMON-RECORDS.CPY'] },
    { group: 'JCL', items: ['NIGHTLY-BATCH.JCL'] },
    { group: 'Models', items: ['payments-domain.json'] },
    { group: 'Runs', items: ['analysis-2026-09-05'] },
    { group: 'Evidence', items: ['equivalence-ledger.md'] }
] as const;
type ProjectAssetItem = { id: string; name: string; writable: boolean };
type ProjectAssetGroup = { group: string; items: ProjectAssetItem[] };
type WorkbenchProject = { id: string; name: string; workspacePath?: string; cobolScanRoot?: string };
type SurfaceCapabilities = { id: string; version: string; capabilities: Array<{ id: string; maturity: string }> };
type WorkbenchAsset = { id: string; name: string; category: string; writable: boolean };
type WorkbenchContext = { activeArea: RenovatioAreaId | null; selectedAssetId: string | null };
type WorkbenchAnalysis = { inventory: Record<string, number>; runs: Array<{ runId: string; dryRun: boolean; startedAt: string }> };
type WorkbenchJob = { id: string; projectId: string; operation: string; status: string; progress: number; result?: unknown; error?: string };
type ArchitectureStyle = 'TRANSACTION_SCRIPT' | 'LAYERED_MVC' | 'HEXAGONAL' | 'CLEAN' | 'LAYERED';
type ModuleGrouping = 'BY_PROGRAM' | 'BY_DOMAIN' | 'SINGLE_MODULE';
type ArchitectureRule = { fromLayer: string; toLayer: string; allowed: boolean; reason: string };
type DiagramLayoutPosition = { x: number; y: number };
type ExcludedNode = { id: string; reason: string };
type ArchitectureProfileDraft = { style: ArchitectureStyle; moduleGrouping: ModuleGrouping; framework: string; persistence: string; packageRoots: Record<string, string>; suffixes: Record<string, string>; classNames: Record<string, string>; dependencyRules: ArchitectureRule[]; layout: Record<string, DiagramLayoutPosition>; excludedNodeIds: ExcludedNode[] };
type ArchitectureCanvasNode = { id: string; layer: string; kind: string; label: string; packageName: string; className: string; componentId: string; excluded?: boolean; exclusionReason?: string };
export type ArchitectureDiagnostic = { severity: string; code: string; fromLayer: string; toLayer: string; message: string };
type ArchitectureManifestEntry = { path: string; role: string; layer: string; className: string; packageName: string; componentId: string };
type ArchitectureVersion = { revision: number; canonicalHash: string; savedAt: string; style: ArchitectureStyle };
type ArchitectureComparison = { added: DomainChange[]; removed: DomainChange[]; changed: DomainChange[] };
export type WorkbenchArchitecture = { revision: number; canonicalHash: string; savedAt: string | null; profile: ArchitectureProfileDraft; preview: { modules: unknown[]; components: unknown[]; relations: unknown[]; diagnostics: unknown[]; hasFallback: boolean }; canvas: ArchitectureCanvasNode[]; dependencyRules: ArchitectureRule[]; dependencyDiagnostics: ArchitectureDiagnostic[]; manifest: ArchitectureManifestEntry[] };
type WorkbenchAiAgent = { id: string; name: string; purpose: string; promptId: string; promptVersion: string; slashCommands: string[]; contextScopes: string[] };
type WorkbenchAiPrompt = { id: string; version: string; agentId: string; variables: string[]; guardrails: string[] };
type WorkbenchAiCommand = { command: string; agentId: string; description: string; toolCall: string; mutates: boolean; humanConfirmationRequired: boolean };
type WorkbenchAiContextSource = { scope: string; reference: string; hash: string; itemCount: number; status: string };
type WorkbenchAiContext = { projectId: string; canonicalHash: string; sources: WorkbenchAiContextSource[] };
type WorkbenchAiPolicy = { directFileWritesAllowed: boolean; mutationsRequireHumanConfirmation: boolean; allowedReadTools: string[]; mutatingTools: string[] };
type WorkbenchAiItem = { id: string; category: string; source: string; status: string; confidence: number; evidenceCount: number; llmFailed: boolean; promptId: string; promptVersion: string; question: string; chosenOption: string; rationale: string; evidence: string[]; reviewActions: string[]; approvalStatus: string; targetType?: string; targetId?: string; options: string[]; defaultOption: string; revision: number };
type WorkbenchAiAudit = { id: string; suggestionId: string; model: string; promptId: string; promptVersion: string; contextHash: string; responseHash: string; toolCalls: string[]; status: string; approvalRequired: boolean; approvalStatus: string };
type WorkbenchAi = { agents: WorkbenchAiAgent[]; prompts: WorkbenchAiPrompt[]; slashCommands: WorkbenchAiCommand[]; context: WorkbenchAiContext; toolPolicy: WorkbenchAiPolicy; items: WorkbenchAiItem[]; auditTrail: WorkbenchAiAudit[]; limits: string[] };
type ChangeSetFile = { path: string; action: string; beforeHash: string; afterHash: string; proposedContent: string };
type ChangeSetDiff = { summary: string; requiredBeforeApproval: string[]; files: Array<{ path: string; action: string; beforeHash: string; afterHash: string; preview: string }> };
type ChangeSetAudit = { actor: string; action: string; at: string; reason: string; manifestHash: string };
type WorkbenchChangeSet = { id: string; projectId: string; title: string; state: string; dangerous: boolean; manifestHash: string; approvedManifestHash: string | null; files: ChangeSetFile[]; decisions: string[]; evidence: string[]; diff: ChangeSetDiff; history: ChangeSetAudit[] };
type DataMigrationColumn = { property: string; targetColumn: string; sourceColumn: string | null; sourceDataset: string | null; sourceType: string; targetType: string; key: boolean; transformation: string };
type DataMigrationTable = { domainNodeId: string; targetTable: string; sourceDataset: string | null; state: string; columns: DataMigrationColumn[]; transformations: Array<{ column: string; kind: string; description: string }>; risks: string[] };
type WorkbenchDataMigration = { projectId: string; status: string; tables: DataMigrationTable[]; dryRun: { status: string; sampledRows: number; previewRows: Array<{ table: string; cells: Array<{ column: string; sourceValue: string; transformedValue: string }> }>; warnings: string[] }; gaps: string[]; evidence: string[] };
type EquivalenceFixture = { id: string; name: string; sourceId: string; baselineId: string; candidateId: string; inputs: { fields: Record<string, string>; sequentialFiles: Array<{ ddName: string; contentHash: string; preview: string }>; db2Responses: Array<{ statementId: string; sqlState: string; rows: Record<string, string>[] }> }; evidenceRefs: string[]; reproducibilityHash: string };
type EquivalenceDivergence = { id: string; kind: string; severity: string; evidenceRef: string; summary: string; triageStatus: string; triageReason: string };
type EquivalenceRun = { id: string; fixtureId: string; state: string; progress: number; startedAt: string; finishedAt: string | null; baselineHash: string; candidateHash: string; commit: string; profileHash: string; changeSetId: string; logs: string[]; comparison: { state: string; outputsMatch: boolean; filesMatch: boolean; sqlMatches: boolean; comparedArtifacts: string[] }; divergences: EquivalenceDivergence[]; reportHash: string };
type EquivalenceGate = { promotable: boolean; status: string; blockers: string[]; readinessReason: string };
type WorkbenchEquivalence = { evidence: Array<{ id: string; name: string }>; generatedTargets: Array<{ id: string; name: string }>; verdicts: Array<{ fixtureId: string; classification: string; reason: string; blocksRelease: boolean }>; fixtures: EquivalenceFixture[]; runs: EquivalenceRun[]; gate: EquivalenceGate; history: Array<{ actor: string; action: string; at: string; targetId: string; reason: string; hash: string }> };
type ShadowStage = { name: string; revision: number; hash: string; itemCount: number; status: string };
type ShadowSourceImpact = { sourcePath: string; kind: string; symbolCount: number; domainElementIds: string[]; artifactPaths: string[] };
type ShadowArtifactImpact = { path: string; role: string; layer: string; componentId: string; status: string; determinism: string; sourceRefs: string[]; domainElementIds: string[]; evidenceRefs: string[] };
type ShadowDiff = { plannedArtifacts: string[]; existingTargets: string[]; added: string[]; removed: string[]; changed: string[]; unresolvedEvidence: string[] };
type WorkbenchShadowImpact = { schemaVersion: string; canonicalHash: string; source: ShadowStage; domain: ShadowStage; architecture: ShadowStage; sourceImpacts: ShadowSourceImpact[]; artifactImpacts: ShadowArtifactImpact[]; diff: ShadowDiff; report: Record<string, unknown> };
type SourceSymbol = { id: string; kind: string; name: string; line: number; column: number; parentId: string | null; irCoordinate: string };
type SourceDiagnostic = { severity: string; message: string; line: number };
type SourceFile = { id: string; name: string; kind: string; path: string; hash: string; encoding: string; analysisStatus: string; symbols: SourceSymbol[]; diagnostics: SourceDiagnostic[] };
type SourceExplorer = { files: SourceFile[]; datasets: Array<{ id: string; name: string; referencedBy: string[] }> };
type SourceExcerpt = { path: string; focusedLine: number; lines: Array<{ number: number; text: string }> };
type AreaState = 'idle' | 'loading' | 'ready' | 'empty' | 'permission-denied' | 'error';
export type DomainEvidence = { sourceRef: string; provenance: string; rationale: string };
export type DomainProperty = { name: string; type: string; required: boolean; evidence: DomainEvidence[]; isKey?: boolean; columnName?: string | null; sourceColumn?: string | null; sourceDataset?: string | null };
export type DomainNode = { id: string; kind: string; name: string; properties: DomainProperty[]; evidence: DomainEvidence[]; origin: string; confidence: number; tableName?: string | null; sourceDataset?: string | null };
export type DomainRelation = { id: string; fromId: string; toId: string; kind: string; sourceCardinality: string; targetCardinality: string; foreignKey?: { property: string; referencesProperty: string } | null };
export type DomainInvariant = { id: string; subjectId: string; expression: string; evidence: DomainEvidence[]; origin: string; confidence: number };
export type DomainModel = { schemaVersion: string; projectId: string; nodes: DomainNode[]; relations: DomainRelation[]; invariants: DomainInvariant[]; layout: Record<string, DiagramLayoutPosition>; excludedNodeIds: ExcludedNode[] };
export type DomainDiagnostic = { severity: string; code: string; targetId: string; message: string };
type DomainSuggestion = { id: string; targetType: string; targetId: string; name: string; status: string; decidedRevision: number | null; decidedAt: string | null };
type RelationSuggestion = { id: string; fromNodeId: string; toNodeId: string; evidenceField: string; cardinality: string | null; rationale: string; confidence: number; sourceSpans: Array<{ path: string; startLine: number; endLine: number }>; sourceHash: string; promptId: string; schemaHash: string; model: string; modelRevision: string; status: string; decidedRevision: number | null; decidedAt: string | null };
type DomainModelView = { revision: number; canonicalHash: string; savedAt: string | null; model: DomainModel; diagnostics: DomainDiagnostic[]; suggestions: DomainSuggestion[]; relationSuggestions?: RelationSuggestion[] };
type DomainVersion = { revision: number; canonicalHash: string; savedAt: string };
type DomainChange = { targetType: string; targetId: string; beforeValue: unknown; afterValue: unknown };
type DomainComparison = { added: DomainChange[]; removed: DomainChange[]; changed: DomainChange[] };
type DomainState = AreaState | 'saving' | 'conflict';
type DomainItemType = 'node' | 'relation' | 'invariant';

const DOMAIN_KINDS = ['ENTITY', 'VALUE_OBJECT', 'AGGREGATE', 'USE_CASE', 'DOMAIN_SERVICE', 'REPOSITORY', 'EXTERNAL_SYSTEM', 'EVENT', 'BOUNDED_CONTEXT'] as const;
const RELATION_KINDS = ['CONTAINS', 'USES', 'IMPLEMENTS', 'DEPENDS_ON', 'PUBLISHES', 'SUBSCRIBES_TO', 'ASSOCIATES_WITH', 'MAPS_TO'] as const;
const CARDINALITIES = ['ONE', 'ZERO_OR_ONE', 'ONE_OR_MORE', 'ZERO_OR_MORE'] as const;
const MVC_LAYERS = ['controller', 'service', 'model'] as const;

const ACTIVE_AREA_KEY = 'renovatio.workbench.active-area';
const SELECTED_PROJECT_KEY = 'renovatio.workbench.selected-project';

class DomainDiagramErrorBoundary extends React.Component<{ fallback: React.ReactNode; children: React.ReactNode }, { hasError: boolean }> {
    state = { hasError: false };

    static getDerivedStateFromError(): { hasError: boolean } {
        return { hasError: true };
    }

    override render(): React.ReactNode {
        return this.state.hasError ? this.props.fallback : this.props.children;
    }
}

@injectable()
export class RenovatioShellWidget extends ReactWidget {
    static readonly ID = 'renovatio.shell.widget';
    static readonly LABEL = 'Renovatio Control Deck';

    @inject(EnvVariablesServer)
    protected readonly envVariables!: EnvVariablesServer;

    protected activeArea: RenovatioAreaId = 'project';
    protected dashboardUrl = 'http://127.0.0.1:5173/';
    protected backendUrl = 'http://127.0.0.1:8080';
    protected projects: WorkbenchProject[] = [];
    protected capabilities?: SurfaceCapabilities;
    protected projectAssets: ProjectAssetGroup[] = PROJECT_ASSETS.map(group => ({ group: group.group, items: group.items.map(name => ({ id: name, name, writable: false })) }));
    protected loading = true;
    protected selectedAsset = 'PAYROLL.CBL';
    protected selectedAssetId = 'PAYROLL.CBL';
    protected selectedAssetWritable = false;
    protected assetContent = '';
    protected assetContentState: 'idle' | 'loading' | 'ready' | 'saving' | 'error' = 'idle';
    protected selectedProject = 'payroll-modernization';
    protected shellState: ShellState = 'loading';
    protected shellBusy = false;
    protected analysis?: WorkbenchAnalysis;
    protected analysisState: 'idle' | 'loading' | 'ready' | 'empty' | 'error' = 'idle';
    protected analysisJob?: WorkbenchJob;
    protected analysisNotice = '';
    protected analysisBusy = false;
    protected analysisScanRoot = '';
    protected analysisPollToken = 0;
    protected architecture?: WorkbenchArchitecture;
    protected architectureDraft?: ArchitectureProfileDraft;
    protected architectureState: 'idle' | 'loading' | 'ready' | 'empty' | 'permission-denied' | 'saving' | 'conflict' | 'error' = 'idle';
    protected architectureVersions: ArchitectureVersion[] = [];
    protected architectureComparison?: ArchitectureComparison;
    protected architectureDirty = false;
    protected architectureNotice = '';
    protected selectedArchitectureLayer = 'controller';
    protected selectedArchitectureNodeId: string | null = null;
    protected architectureCompareFrom = 0;
    protected architectureCompareTo = 0;
    protected architecturePreviewRequest = 0;
    protected architectureViewMode: 'diagram' | 'table' = 'diagram';
    protected ai?: WorkbenchAi;
    protected aiState: AreaState = 'idle';
    protected changeSets: WorkbenchChangeSet[] = [];
    protected changeSetState: AreaState = 'idle';
    protected changeSetNotice = '';
    protected equivalence?: WorkbenchEquivalence;
    protected equivalenceState: 'idle' | 'loading' | 'ready' | 'empty' | 'error' = 'idle';
    protected equivalenceNotice = '';
    protected shadowImpact?: WorkbenchShadowImpact;
    protected shadowImpactState: AreaState = 'idle';
    protected shadowImpactRequest = 0;
    protected sourceExplorer?: SourceExplorer;
    protected sourceExplorerState: AreaState = 'idle';
    protected selectedSourceFileId: string | null = null;
    protected selectedSourceLine: number | null = null;
    protected sourceExcerpt?: SourceExcerpt;
    protected sourceExcerptState: AreaState = 'idle';
    protected symbolSearch = '';
    protected domain?: DomainModelView;
    protected domainCanModify = false;
    protected domainDraft?: DomainModel;
    protected domainState: DomainState = 'idle';
    protected domainVersions: DomainVersion[] = [];
    protected domainComparison?: DomainComparison;
    protected selectedDomainType: DomainItemType = 'node';
    protected selectedDomainId: string | null = null;
    protected domainFilter = '';
    protected domainCatalogPage = 0;
    protected domainDiagnosticPage = 0;
    /** 'diagram' shows the DiagramCanvas (UML class boxes); 'list' keeps the
     * original catalog/form editor from issue #179. See issue #265. */
    protected domainViewMode: 'diagram' | 'der' | 'list' = 'diagram';
    protected domainSuggestionsOnly = false;
    protected architectureSuggestionsOnly = false;
    protected dataMigration?: WorkbenchDataMigration;
    protected dataMigrationState: AreaState = 'idle';
    protected dataMigrationNotice = '';
    /** In-memory only for now (issue #265 scope) — persisting positions to
     * the backend DomainModel is issue #268. Lost on reload by design. */
    protected domainLayoutHints: Record<string, { x: number; y: number }> = {};
    protected domainDirty = false;
    protected domainNotice = '';
    protected relationReviewId: string | null = null;
    protected relationReviewDraft?: DomainRelation;
    protected relationDecisionBusy = false;
    protected compareFrom = 0;
    protected compareTo = 0;

    @postConstruct()
    protected init(): void {
        this.id = RenovatioShellWidget.ID;
        this.title.label = RenovatioShellWidget.LABEL;
        this.title.caption = 'Renovatio IDE shell';
        this.title.closable = true;
        this.title.iconClass = 'codicon codicon-layout';
        this.addClass('renovatio-workbench-widget');
        this.addClass('renovatio-shell-widget');
        this.node.tabIndex = 0;
        this.restoreShellState();
        void this.loadRuntimeConfig();
    }

    activateArea(area: RenovatioAreaId): void {
        this.activeArea = area;
        this.persistShellState();
        void this.persistContext();
        if (area === 'analysis') void this.loadAnalysis();
        if (area === 'domain') void this.loadDomainModel();
        if (area === 'architecture') void this.loadArchitecture();
        if (area === 'shadow') void this.loadShadowImpact();
        if (area === 'ai') void this.loadAi();
        if (area === 'changes') void this.loadChangeSets();
        if (area === 'equivalence') void this.loadEquivalence();
        if (area === 'project') void this.loadSourceExplorer();
        this.update();
    }

    protected async loadRuntimeConfig(): Promise<void> {
        const dashboard = await this.readEnv('RENOVATIO_DASHBOARD_URL');
        const backend = await this.readEnv('RENOVATIO_BACKEND_URL');
        this.dashboardUrl = dashboard ?? this.dashboardUrl;
        this.backendUrl = (backend ?? this.backendUrl).replace(/\/$/, '');
        void this.loadCapabilities();
        await this.loadProjects();
        this.loading = false;
        if (this.shellState === 'loading') this.shellState = 'ready';
        if (this.activeArea === 'analysis') void this.loadAnalysis();
        if (this.activeArea === 'architecture') void this.loadArchitecture();
        if (this.activeArea === 'shadow') void this.loadShadowImpact();
        if (this.activeArea === 'ai') void this.loadAi();
        if (this.activeArea === 'changes') void this.loadChangeSets();
        if (this.activeArea === 'equivalence') void this.loadEquivalence();
        void this.loadSourceExplorer();
        void this.loadDomainModel();
        this.update();
    }

    protected async loadCapabilities(): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/v1/capabilities`);
            if (!response.ok) throw new Error(`Capability adapter returned ${response.status}`);
            this.capabilities = await response.json() as SurfaceCapabilities;
            this.update();
        } catch {
            this.capabilities = undefined;
        }
    }

    protected async loadProjects(): Promise<void> {
        this.shellBusy = false;
        try {
            const response = await fetch(`${this.backendUrl}/api/workbench/projects`);
            if (response.status === 401 || response.status === 403) { this.shellState = 'permission-denied'; return; }
            if (response.status === 503) this.shellBusy = await this.isSQLiteBusyResponse(response);
            if (!response.ok) throw new Error(`Project adapter returned ${response.status}`);
            this.projects = await response.json() as WorkbenchProject[];
            if (!this.projects.length) { this.shellState = 'empty'; return; }
            if (!this.projects.some(project => project.id === this.selectedProject)) this.selectedProject = this.projects[0].id;
            await this.loadAssets();
            await this.loadContext();
            if (this.shellState === 'loading' || this.shellState === 'error') this.shellState = 'ready';
        } catch {
            this.shellState = 'error';
        }
    }

    protected async loadAssets(): Promise<void> {
        const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/assets`);
        if (!response.ok) throw new Error(`Asset adapter returned ${response.status}`);
        const assets = await response.json() as WorkbenchAsset[];
        this.projectAssets = assets.reduce<ProjectAssetGroup[]>((groups, asset) => {
            const group = groups.find(candidate => candidate.group === asset.category);
            const item = { id: asset.id, name: asset.name, writable: asset.writable };
            if (group) group.items.push(item); else groups.push({ group: asset.category, items: [item] });
            return groups;
        }, []);
        const first = assets[0];
        if (first) { this.selectedAsset = first.name; this.selectedAssetId = first.id; this.selectedAssetWritable = first.writable; }
    }

    protected async loadContext(): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/context`);
            if (response.status === 401 || response.status === 403) { this.shellState = 'permission-denied'; return; }
            if (!response.ok) throw new Error(`Context adapter returned ${response.status}`);
            const context = await response.json() as WorkbenchContext;
            if (context.activeArea && AREAS.some(area => area.id === context.activeArea)) this.activeArea = context.activeArea;
            const asset = this.projectAssets.flatMap(group => group.items).find(item => item.id === context.selectedAssetId)
                ?? this.projectAssets.flatMap(group => group.items)[0];
            if (asset) await this.selectAsset(asset, false);
        } catch { this.persistShellState(); }
    }

    protected async persistContext(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject) || !this.selectedAssetId) return;
        try {
            await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/context`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ activeArea: this.activeArea, selectedAssetId: this.selectedAssetId })
            });
        } catch { this.persistShellState(); }
    }

    protected async loadAnalysis(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        const recovering = this.analysisBusy;
        this.analysisBusy = false;
        this.analysisState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/analysis`);
            if (!response.ok) {
                this.analysisBusy = await this.isSQLiteBusyResponse(response);
                throw new Error(`Analysis adapter returned ${response.status}`);
            }
            this.analysis = await response.json() as WorkbenchAnalysis;
            if (recovering) {
                const jobsResponse = await fetch(`${this.backendUrl}/api/workbench/projects/${encodeURIComponent(this.selectedProject)}/jobs`);
                if (!jobsResponse.ok) {
                    this.analysisBusy = await this.isSQLiteBusyResponse(jobsResponse);
                    throw new Error(`Analysis jobs returned ${jobsResponse.status}`);
                }
                const jobs = await jobsResponse.json() as WorkbenchJob[];
                const latestAnalyze = jobs.find(job => job.operation === 'analyze');
                if (latestAnalyze && (!this.analysisJob || this.analysisJob.id !== latestAnalyze.id)) {
                    this.analysisJob = latestAnalyze;
                    if (['PENDING', 'QUEUED', 'RUNNING'].includes(latestAnalyze.status.toUpperCase())) void this.pollAnalysisJob(latestAnalyze.id);
                }
            }
            this.analysisState = Object.keys(this.analysis.inventory).length || this.analysis.runs.length ? 'ready' : 'empty';
            if (recovering) this.analysisNotice = 'Database available again. Analysis status was refreshed.';
            this.analysisBusy = false;
        } catch {
            this.analysisState = 'error';
            this.analysisNotice = this.analysisBusy
                ? 'The project database is temporarily busy in another process. Release the lock, then retry loading analysis.'
                : 'Analysis is unavailable. Check the scan root and API status.';
        }
        this.update();
    }

    protected async isSQLiteBusyResponse(response: Response): Promise<boolean> {
        if (response.status !== 503) return false;
        try { return (await response.json() as { code?: string }).code === 'SQLITE_BUSY'; }
        catch { return false; }
    }

    protected async loadArchitecture(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.architecturePreviewRequest++;
        this.architectureState = 'loading'; this.architectureNotice = ''; this.update();
        try {
            const base = `${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas`;
            const [canvasResponse, versionsResponse] = await Promise.all([fetch(base), fetch(`${base}/versions`)]);
            if ([canvasResponse.status, versionsResponse.status].some(status => status === 401 || status === 403)) {
                this.architectureState = 'permission-denied'; this.update(); return;
            }
            if (!canvasResponse.ok || !versionsResponse.ok) throw new Error('Architecture canvas adapter is unavailable');
            this.architecture = await canvasResponse.json() as WorkbenchArchitecture;
            this.architectureVersions = await versionsResponse.json() as ArchitectureVersion[];
            this.architectureDraft = this.cloneArchitectureProfile(this.architecture.profile);
            this.architectureState = this.architecture.canvas.length || this.architecture.manifest.length ? 'ready' : 'empty';
            this.architectureDirty = false;
            this.selectedArchitectureLayer = this.architectureDraft.dependencyRules[0]?.fromLayer ?? 'controller';
            this.architectureCompareFrom = this.architectureVersions[this.architectureVersions.length - 1]?.revision ?? 0;
            this.architectureCompareTo = this.architectureVersions[0]?.revision ?? 0;
            void this.loadAi();
        } catch { this.architectureState = 'error'; }
        this.update();
    }

    protected cloneArchitectureProfile(profile: ArchitectureProfileDraft): ArchitectureProfileDraft {
        const clone = JSON.parse(JSON.stringify(profile)) as ArchitectureProfileDraft;
        return { ...clone, layout: clone.layout ?? {}, excludedNodeIds: clone.excludedNodeIds ?? [] };
    }

    protected markArchitectureChanged(profile: ArchitectureProfileDraft): void {
        this.architectureDraft = profile;
        this.architectureDirty = true;
        this.architectureNotice = 'Architecture profile has unsaved changes.';
        this.update();
        void this.previewArchitectureDraft(profile);
    }

    protected async previewArchitectureDraft(profile: ArchitectureProfileDraft): Promise<void> {
        const requestId = ++this.architecturePreviewRequest;
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas:preview`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ profile })
            });
            if (requestId !== this.architecturePreviewRequest) return;
            if (response.status === 401 || response.status === 403) {
                this.architectureState = 'permission-denied';
                this.architectureNotice = 'You do not have permission to preview architecture profiles.';
                this.update();
                return;
            }
            if (!response.ok) return;
            this.architecture = await response.json() as WorkbenchArchitecture;
            this.architectureDraft = this.cloneArchitectureProfile(this.architecture.profile);
            this.architectureDirty = true;
            this.architectureState = this.architecture.canvas.length || this.architecture.manifest.length ? 'ready' : 'empty';
            this.architectureNotice = 'Architecture profile has unsaved changes; shadow preview is up to date.';
            this.update();
        } catch {
            if (requestId === this.architecturePreviewRequest) {
                this.architectureNotice = 'Architecture draft changed, but live preview could not refresh.';
                this.update();
            }
        }
    }

    protected updateArchitectureProfile(patch: Partial<ArchitectureProfileDraft>): void {
        if (!this.architectureDraft) return;
        this.markArchitectureChanged({ ...this.architectureDraft, ...patch });
    }

    protected updateArchitectureMap(section: 'packageRoots' | 'suffixes' | 'classNames', key: string, value: string): void {
        if (!this.architectureDraft) return;
        this.markArchitectureChanged({ ...this.architectureDraft, [section]: { ...this.architectureDraft[section], [key]: value } });
    }

    protected updateArchitectureRule(index: number, patch: Partial<ArchitectureRule>): void {
        if (!this.architectureDraft) return;
        this.markArchitectureChanged({ ...this.architectureDraft, dependencyRules: this.architectureDraft.dependencyRules.map((rule, candidate) => candidate === index ? { ...rule, ...patch } : rule) });
    }

    protected async saveArchitectureProfile(): Promise<void> {
        if (!this.architecture || !this.architectureDraft || !this.architectureDirty || this.architectureState === 'saving') return;
        this.architecturePreviewRequest++;
        this.architectureState = 'saving';
        this.architectureNotice = 'Saving architecture profile revision...';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedRevision: this.architecture.revision, profile: this.architectureDraft })
            });
            if (response.status === 401 || response.status === 403) { this.architectureState = 'permission-denied'; this.architectureNotice = 'You do not have permission to save architecture profiles.'; this.update(); return; }
            if (response.status === 409) { this.architectureState = 'conflict'; this.architectureNotice = 'A newer architecture profile exists. Reload before applying these changes.'; this.update(); return; }
            if (!response.ok) {
                const error = await response.json() as { message?: string; diagnostics?: ArchitectureDiagnostic[] };
                this.architectureNotice = error.diagnostics?.map(item => item.message).join(' · ') || error.message || 'Architecture profile validation failed.';
                this.architectureState = 'error'; this.update(); return;
            }
            this.architecture = await response.json() as WorkbenchArchitecture;
            this.architectureDraft = this.cloneArchitectureProfile(this.architecture.profile);
            this.architectureDirty = false;
            this.architectureState = this.architecture.canvas.length || this.architecture.manifest.length ? 'ready' : 'empty';
            this.architectureNotice = `Saved architecture revision ${this.architecture.revision}.`;
            await this.refreshArchitectureVersions();
        } catch { this.architectureState = 'error'; this.architectureNotice = 'The architecture profile could not be saved.'; }
        this.update();
    }

    protected async refreshArchitectureVersions(): Promise<void> {
        const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas/versions`);
        if (response.ok) this.architectureVersions = await response.json() as ArchitectureVersion[];
    }

    protected async restoreArchitectureVersion(revision: number): Promise<void> {
        if (!this.architecture || this.architectureDirty) { this.architectureNotice = 'Save or reload the draft before restoring history.'; this.update(); return; }
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas/versions/${revision}:restore`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: this.architecture.revision })
            });
            if (response.status === 409) { this.architectureState = 'conflict'; this.architectureNotice = 'A newer profile exists. Reload before restoring.'; this.update(); return; }
            if (response.status === 401 || response.status === 403) { this.architectureState = 'permission-denied'; this.architectureNotice = 'You do not have permission to restore profiles.'; this.update(); return; }
            if (!response.ok) throw new Error('Restore failed');
            this.architecture = await response.json() as WorkbenchArchitecture;
            this.architectureDraft = this.cloneArchitectureProfile(this.architecture.profile);
            this.architectureDirty = false;
            this.architectureState = this.architecture.canvas.length || this.architecture.manifest.length ? 'ready' : 'empty';
            this.architectureNotice = `Restored architecture revision ${revision} as revision ${this.architecture.revision}.`;
            await this.refreshArchitectureVersions();
        } catch { this.architectureState = 'error'; this.architectureNotice = 'The historical architecture profile could not be restored.'; }
        this.update();
    }

    protected async compareArchitectureVersions(): Promise<void> {
        if (!this.architectureCompareFrom || !this.architectureCompareTo) { this.architectureNotice = 'Choose two persisted profile revisions to compare.'; this.update(); return; }
        try {
            const base = `${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas/compare`;
            const response = await fetch(`${base}?from=${this.architectureCompareFrom}&to=${this.architectureCompareTo}`);
            if (!response.ok) throw new Error('Comparison failed');
            this.architectureComparison = await response.json() as ArchitectureComparison;
            this.architectureNotice = `Compared architecture revisions ${this.architectureCompareFrom} and ${this.architectureCompareTo}.`;
        } catch { this.architectureState = 'error'; this.architectureNotice = 'The architecture comparison could not be loaded.'; }
        this.update();
    }

    protected handleArchitectureDiagramEvent = (event: DiagramEvent): void => {
        if (event.type === 'nodeSelected' && event.id && this.architecture) {
            this.selectedArchitectureNodeId = event.id.startsWith('architecture-layer:') ? null : event.id;
            const selectedNode = this.architecture.canvas.find(node => node.id === event.id);
            const layer = selectedNode?.layer ?? event.id.replace(/^architecture-layer:/, '');
            if (layer) {
                this.selectedArchitectureLayer = layer;
                this.update();
            }
            return;
        }
        if (event.type === 'nodeMoved' && this.architectureDraft && !event.id.startsWith('architecture-layer:')) {
            this.markArchitectureChanged({
                ...this.architectureDraft,
                layout: { ...(this.architectureDraft.layout ?? {}), [event.id]: { x: event.x, y: event.y } }
            });
            return;
        }
        if (event.type === 'nodesPruned') {
            this.toggleArchitecturePrune(event.ids);
        }
    };

    protected toggleArchitecturePrune(ids: string[]): void {
        if (!this.architectureDraft || !this.architecture || !ids.length) return;
        const canvasIds = new Set(this.architecture.canvas.map(node => node.id));
        const targetIds = ids.filter(id => canvasIds.has(id));
        if (!targetIds.length) return;
        const current = new Map((this.architectureDraft.excludedNodeIds ?? []).map(value => [value.id, value.reason]));
        const allExcluded = targetIds.every(id => current.has(id));
        if (allExcluded) {
            targetIds.forEach(id => current.delete(id));
        } else {
            const reason = window.prompt('Reason for excluding selected architecture nodes from generation?', 'Out of generation scope');
            if (reason === null) return;
            targetIds.forEach(id => current.set(id, reason.trim() || 'Excluded from generation'));
        }
        this.markArchitectureChanged({ ...this.architectureDraft, excludedNodeIds: Array.from(current, ([id, reason]) => ({ id, reason })) });
    }

    protected async generateArchitectureChangeSet(): Promise<void> {
        if (!this.architecture || this.architectureDirty || this.architectureState !== 'ready') return;
        if (this.architecture.dependencyDiagnostics.some(diagnostic => diagnostic.severity === 'error')) {
            this.architectureNotice = 'Resolve blocking architecture diagnostics before generating.';
            this.update();
            return;
        }
        if (!window.confirm('Generate a reviewable change set from the saved architecture profile?')) return;
        this.architectureNotice = 'Generating reviewable change set from architecture profile...';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/architecture/canvas:generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
            if (response.status === 401 || response.status === 403) {
                this.architectureState = 'permission-denied';
                this.architectureNotice = 'You do not have permission to generate change sets.';
                this.update();
                return;
            }
            if (!response.ok) {
                const error = await response.json() as { message?: string; diagnostics?: ArchitectureDiagnostic[] };
                this.architectureNotice = error.diagnostics?.map(item => item.message).join(' · ') || error.message || 'Architecture generation was rejected.';
                this.update();
                return;
            }
            const changeSet = await response.json() as WorkbenchChangeSet;
            this.changeSets = [changeSet, ...this.changeSets.filter(candidate => candidate.id !== changeSet.id)];
            this.changeSetNotice = `Generated change set ${changeSet.id} from architecture profile.`;
            this.activateArea('changes');
        } catch {
            this.architectureNotice = 'Architecture generation failed before a change set was created.';
            this.update();
        }
    }

    protected architectureEdgeStyle = (edge: DiagramEdgeVM): CSSProperties => {
        const hasDiagnostics = Array.isArray(edge.data?.diagnostics) && edge.data.diagnostics.length > 0;
        return {
            stroke: hasDiagnostics ? '#ff6b5f' : edge.kind === 'ALLOWED_DEPENDENCY' ? '#7ee787' : '#ff6b5f',
            strokeDasharray: hasDiagnostics || edge.kind === 'DENIED_DEPENDENCY' ? '6 5' : undefined,
            strokeWidth: hasDiagnostics ? 3 : 2
        };
    };

    protected async loadAi(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.aiState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/ai`);
            if (response.status === 401 || response.status === 403) { this.aiState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`AI adapter returned ${response.status}`);
            this.ai = await response.json() as WorkbenchAi;
            this.aiState = this.ai.agents.length || this.ai.items.length ? 'ready' : 'empty';
        } catch { this.aiState = 'error'; }
        this.update();
    }

    protected async decideAiItem(item: WorkbenchAiItem, action: 'accept' | 'reject' | 'fallback' | 'edit', option?: string): Promise<void> {
        if (!window.confirm(`Record ${action} for this governed AI suggestion?`)) return;
        this.aiState = 'loading';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/ai/items/${encodeURIComponent(item.id)}:decide`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, option, revision: item.revision })
            });
            if (response.status === 401 || response.status === 403) { this.aiState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`AI decision rejected ${response.status}`);
            this.ai = await response.json() as WorkbenchAi;
            this.aiState = this.ai.agents.length || this.ai.items.length ? 'ready' : 'empty';
            this.architectureNotice = action === 'accept'
                ? 'AI suggestion accepted as a governed decision. Architecture profile edits remain explicit.'
                : `AI suggestion recorded as ${action}.`;
        } catch {
            this.aiState = 'error';
            this.architectureNotice = 'The governed AI decision could not be recorded.';
        }
        this.update();
    }

    protected async loadChangeSets(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.changeSetState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/change-sets`);
            if (response.status === 401 || response.status === 403) { this.changeSetState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`Change set adapter returned ${response.status}`);
            this.changeSets = await response.json() as WorkbenchChangeSet[];
            this.changeSetState = this.changeSets.length ? 'ready' : 'empty';
            this.changeSetNotice = this.changeSets.length ? 'History is loaded; approving still requires a viewed diff and role authorization.' : 'No change sets have been proposed for this project.';
        } catch { this.changeSetState = 'error'; this.changeSetNotice = 'Change set history is unavailable.'; }
        this.update();
    }

    protected async changeSetAction(changeSet: WorkbenchChangeSet, action: 'submit-review' | 'approve' | 'reject' | 'apply' | 'rollback'): Promise<void> {
        const body = action === 'approve'
            ? { diffReviewed: true, confirmationPhrase: changeSet.dangerous ? 'APPROVE DANGEROUS CHANGE SET' : '', reason: 'Reviewed in Theia workbench' }
            : action === 'apply'
                ? { confirmationPhrase: 'APPLY APPROVED CHANGE SET', reason: 'Apply approved manifest from Theia workbench' }
                : action === 'rollback'
                    ? { confirmationPhrase: 'ROLL BACK APPLIED CHANGE SET', reason: 'Rollback from Theia workbench' }
                    : { reason: 'Updated from Theia workbench' };
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/change-sets/${encodeURIComponent(changeSet.id)}:${action}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
            });
            if (response.status === 401 || response.status === 403) { this.changeSetState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`Change set action returned ${response.status}`);
            await this.loadChangeSets();
        } catch {
            this.changeSetState = 'error';
            this.changeSetNotice = 'Change set action was rejected; no unapproved mutation was applied.';
            this.update();
        }
    }

    protected async loadEquivalence(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.equivalenceState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/equivalence`);
            if (!response.ok) throw new Error(`Equivalence adapter returned ${response.status}`);
            this.equivalence = await response.json() as WorkbenchEquivalence;
            this.equivalenceState = this.equivalence.evidence.length || this.equivalence.generatedTargets.length || this.equivalence.verdicts.length || this.equivalence.fixtures.length || this.equivalence.runs.length ? 'ready' : 'empty';
            this.equivalenceNotice = this.equivalence.gate.promotable ? 'Equivalence gate is ready for promotion.' : this.equivalence.gate.readinessReason;
        } catch { this.equivalenceState = 'error'; this.equivalenceNotice = 'Equivalence Lab is unavailable; no promotion gate can pass.'; }
        this.update();
    }

    protected async startEquivalenceRun(fixture: EquivalenceFixture): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/equivalence/runs`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ fixtureId: fixture.id, baselineId: fixture.baselineId, candidateId: fixture.candidateId, inputOverrides: fixture.inputs.fields })
            });
            if (!response.ok) throw new Error(`Equivalence run rejected ${response.status}`);
            await this.loadEquivalence();
        } catch { this.equivalenceState = 'error'; this.equivalenceNotice = 'The equivalence run was rejected or could not start.'; this.update(); }
    }

    protected async repeatEquivalenceRun(run: EquivalenceRun): Promise<void> {
        await this.postEquivalenceRunAction(run, 'repeat');
    }

    protected async cancelEquivalenceRun(run: EquivalenceRun): Promise<void> {
        await this.postEquivalenceRunAction(run, 'cancel');
    }

    protected async triageEquivalenceDivergence(run: EquivalenceRun, divergence: EquivalenceDivergence, action: 'accepted-difference' | 'defect' | 'needs-ai-analysis'): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/equivalence/runs/${encodeURIComponent(run.id)}/divergences/${encodeURIComponent(divergence.id)}:triage`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, reason: `Marked ${action} from Theia Equivalence Lab` })
            });
            if (!response.ok) throw new Error(`Triage rejected ${response.status}`);
            await this.loadEquivalence();
        } catch { this.equivalenceState = 'error'; this.equivalenceNotice = 'Divergence triage was rejected; promotion remains blocked.'; this.update(); }
    }

    protected async postEquivalenceRunAction(run: EquivalenceRun, action: 'repeat' | 'cancel'): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/equivalence/runs/${encodeURIComponent(run.id)}:${action}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }
            });
            if (!response.ok) throw new Error(`Equivalence ${action} rejected ${response.status}`);
            await this.loadEquivalence();
        } catch { this.equivalenceState = 'error'; this.equivalenceNotice = `Equivalence ${action} was rejected.`; this.update(); }
    }

    protected async exportEquivalenceReport(run: EquivalenceRun): Promise<void> {
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/equivalence/runs/${encodeURIComponent(run.id)}/report`);
            if (!response.ok) throw new Error('Report unavailable');
            const report = await response.json();
            const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const anchor = document.createElement('a');
            anchor.href = url;
            anchor.download = `renovatio-equivalence-${this.selectedProject}-${run.reportHash.slice(7, 19)}.json`;
            anchor.click();
            URL.revokeObjectURL(url);
        } catch { this.equivalenceNotice = 'Equivalence report export failed.'; this.update(); }
    }

    protected async loadShadowImpact(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        const projectId = this.selectedProject;
        const requestId = ++this.shadowImpactRequest;
        this.shadowImpactState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(projectId)}/workbench/shadow-impact`);
            if (requestId !== this.shadowImpactRequest || projectId !== this.selectedProject) return;
            if (response.status === 401 || response.status === 403) { this.shadowImpactState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`Shadow impact adapter returned ${response.status}`);
            this.shadowImpact = await response.json() as WorkbenchShadowImpact;
            if (requestId !== this.shadowImpactRequest || projectId !== this.selectedProject) return;
            this.shadowImpactState = this.shadowImpact.artifactImpacts.length || this.shadowImpact.sourceImpacts.length ? 'ready' : 'empty';
        } catch {
            if (requestId !== this.shadowImpactRequest || projectId !== this.selectedProject) return;
            this.shadowImpactState = 'error';
        }
        this.update();
    }

    protected async loadProjectDetails(): Promise<WorkbenchProject | undefined> {
        const current = this.projects.find(project => project.id === this.selectedProject);
        try {
            const response = await fetch(`${this.backendUrl}/api/workbench/projects/${encodeURIComponent(this.selectedProject)}`);
            if (!response.ok) return current;
            const project = await response.json() as WorkbenchProject;
            this.projects = this.projects.map(candidate => candidate.id === project.id ? { ...candidate, ...project } : candidate);
            return { ...current, ...project };
        } catch {
            return current;
        }
    }

    protected async resolveAnalysisScanRoot(): Promise<string> {
        const project = await this.loadProjectDetails();
        const scanRoot = project?.cobolScanRoot || project?.workspacePath || '';
        this.analysisScanRoot = scanRoot;
        return scanRoot;
    }

    protected async startAnalysis(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        if (this.analysisBusy || (this.analysisJob && ['PENDING', 'QUEUED', 'RUNNING'].includes(this.analysisJob.status.toUpperCase()))) return;
        const workspacePath = await this.resolveAnalysisScanRoot();
        if (!workspacePath) {
            this.analysisState = 'error';
            this.analysisNotice = 'Configure a COBOL scan root before running analysis.';
            this.update();
            return;
        }
        this.analysisState = 'loading';
        this.analysisNotice = 'Starting analysis...';
        this.analysisBusy = false;
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/workbench/projects/${encodeURIComponent(this.selectedProject)}/jobs`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ operation: 'analyze', params: { workspacePath } })
            });
            if (!response.ok) {
                this.analysisBusy = await this.isSQLiteBusyResponse(response);
                throw new Error(`Analyze job returned ${response.status}`);
            }
            this.analysisJob = await response.json() as WorkbenchJob;
            this.analysisNotice = 'Analysis queued.';
            this.update();
            void this.pollAnalysisJob(this.analysisJob.id);
        } catch {
            this.analysisState = 'error';
            this.analysisNotice = this.analysisBusy
                ? 'The project database is temporarily busy in another process. Release the lock, then retry loading analysis.'
                : 'Analysis could not be started. Check the scan root and API status.';
            this.update();
        }
    }

    protected async pollAnalysisJob(jobId: string): Promise<void> {
        const pollToken = ++this.analysisPollToken;
        let attempt = 0;
        while (pollToken === this.analysisPollToken) {
            await this.delay(attempt++ < 3 ? 1000 : 2500);
            try {
                const response = await fetch(`${this.backendUrl}/api/workbench/jobs/${encodeURIComponent(jobId)}`);
                if (!response.ok) throw new Error(`Job adapter returned ${response.status}`);
                this.analysisJob = await response.json() as WorkbenchJob;
                const status = this.analysisJob.status.toUpperCase();
                if (status === 'COMPLETED' || status === 'FAILED' || status === 'CANCELLED') {
                    this.analysisNotice = status === 'COMPLETED'
                        ? 'Analysis completed.'
                        : `Analysis ${status.toLowerCase()}${this.analysisJob.error ? `: ${this.analysisJob.error}` : '.'}`;
                    await this.loadAnalysis();
                    this.update();
                    return;
                }
                this.analysisNotice = `Analysis ${this.analysisJob.status.toLowerCase()} · ${Math.round((this.analysisJob.progress ?? 0) * 100)}%.`;
                this.update();
            } catch {
                if (pollToken === this.analysisPollToken) {
                    this.analysisNotice = 'Analysis was queued, but status polling is unavailable.';
                    this.update();
                }
            }
        }
    }

    protected delay(ms: number): Promise<void> {
        return new Promise(resolve => window.setTimeout(resolve, ms));
    }

    protected exportShadowImpact(): void {
        if (!this.shadowImpact) return;
        const blob = new Blob([JSON.stringify(this.shadowImpact.report, null, 2)], { type: 'application/json' });
        const url = URL.createObjectURL(blob);
        const anchor = document.createElement('a');
        anchor.href = url;
        anchor.download = `renovatio-shadow-impact-${this.selectedProject}-${this.shadowImpact.canonicalHash.slice(7, 19)}.json`;
        anchor.click();
        URL.revokeObjectURL(url);
    }

    protected async loadSourceExplorer(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) {
            this.sourceExplorerState = this.projects.length ? 'error' : 'idle';
            this.update();
            return;
        }
        this.sourceExplorerState = 'loading'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/source-explorer`);
            if (response.status === 401 || response.status === 403) { this.sourceExplorerState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`Source explorer adapter returned ${response.status}`);
            this.sourceExplorer = await response.json() as SourceExplorer;
            if (this.sourceExplorer.files.length) {
                if (!this.sourceExplorer.files.some(file => file.id === this.selectedSourceFileId)) {
                    this.selectedSourceFileId = this.sourceExplorer.files[0].id;
                }
                this.sourceExplorerState = 'ready';
            } else {
                this.selectedSourceFileId = null;
                this.sourceExplorerState = 'empty';
            }
        } catch { this.sourceExplorerState = 'error'; }
        this.update();
    }

    protected selectSourceFile(id: string): void { this.selectedSourceFileId = id; this.update(); }
    protected updateSymbolSearch(event: React.ChangeEvent<HTMLInputElement>): void { this.symbolSearch = event.target.value; this.update(); }

    protected get selectedSourceFile(): SourceFile | undefined {
        return this.sourceExplorer?.files.find(file => file.id === this.selectedSourceFileId);
    }

    protected symbolMatches(): Array<{ file: SourceFile; symbol: SourceSymbol }> {
        const term = this.symbolSearch.trim().toLowerCase();
        if (!term || !this.sourceExplorer) return [];
        return this.sourceExplorer.files.flatMap(file => file.symbols
            .filter(symbol => symbol.name.toLowerCase().includes(term) || symbol.kind.toLowerCase().includes(term))
            .map(symbol => ({ file, symbol })));
    }

    protected cloneDomainModel(model: DomainModel): DomainModel {
        const clone = JSON.parse(JSON.stringify(model)) as DomainModel;
        return { ...clone, layout: clone.layout ?? {}, excludedNodeIds: clone.excludedNodeIds ?? [] };
    }

    protected async loadDomainModel(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.domainState = 'loading';
        this.domainNotice = '';
        this.update();
        try {
            const base = `${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model`;
            const [modelResponse, versionsResponse] = await Promise.all([fetch(base), fetch(`${base}/versions`)]);
            if ([modelResponse.status, versionsResponse.status].some(status => status === 401 || status === 403)) {
                this.domainState = 'permission-denied';
                this.update();
                return;
            }
            if (!modelResponse.ok || !versionsResponse.ok) throw new Error('DomainModel adapter is unavailable');
            this.domainCanModify = modelResponse.headers.get('X-Can-Modify-Domain-Model') === 'true';
            this.domain = await modelResponse.json() as DomainModelView;
            this.domainVersions = await versionsResponse.json() as DomainVersion[];
            this.domainDraft = this.cloneDomainModel(this.domain.model);
            this.domainState = this.domain.model.nodes.length || this.domain.model.relations.length || this.domain.model.invariants.length ? 'ready' : 'empty';
            this.domainDirty = false;
            const selectedExists = this.selectedDomainId && [
                ...this.domainDraft.nodes, ...this.domainDraft.relations, ...this.domainDraft.invariants
            ].some(item => item.id === this.selectedDomainId);
            if (!selectedExists) {
                const first = this.domainDraft.nodes[0] ?? this.domainDraft.relations[0] ?? this.domainDraft.invariants[0];
                this.selectedDomainId = first?.id ?? null;
                this.selectedDomainType = this.domainDraft.nodes.length ? 'node' : this.domainDraft.relations.length ? 'relation' : 'invariant';
            }
            this.compareFrom = this.domainVersions[this.domainVersions.length - 1]?.revision ?? 0;
            this.compareTo = this.domainVersions[0]?.revision ?? 0;
            void this.loadAi();
            void this.loadDataMigration();
        } catch {
            this.domainState = 'error';
        }
        this.update();
    }

    protected async loadDataMigration(): Promise<void> {
        if (!this.projects.some(project => project.id === this.selectedProject)) return;
        this.dataMigrationState = 'loading';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/data-migration`);
            if (response.status === 401 || response.status === 403) { this.dataMigrationState = 'permission-denied'; this.update(); return; }
            if (!response.ok) throw new Error(`Data migration adapter returned ${response.status}`);
            this.dataMigration = await response.json() as WorkbenchDataMigration;
            this.dataMigrationState = this.dataMigration.tables.length ? 'ready' : 'empty';
            this.dataMigrationNotice = this.dataMigration.gaps.length
                ? `${this.dataMigration.gaps.length} mapping gap(s) before dry-run can pass.`
                : 'Data migration dry-run is ready for review.';
        } catch {
            this.dataMigrationState = 'error';
            this.dataMigrationNotice = 'Data migration plan is unavailable.';
        }
        this.update();
    }

    protected async generateDataMigrationChangeSet(): Promise<void> {
        if (!this.dataMigration?.tables.length) return;
        if (!window.confirm('Generate a dangerous reviewable data-migration dry-run change set?')) return;
        this.dataMigrationNotice = 'Generating data migration change set...';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/data-migration:generate`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' }
            });
            if (response.status === 401 || response.status === 403) {
                this.dataMigrationState = 'permission-denied';
                this.dataMigrationNotice = 'You do not have permission to generate data migration change sets.';
                this.update();
                return;
            }
            if (!response.ok) {
                const error = await response.json() as { message?: string };
                this.dataMigrationNotice = error.message || 'Data migration generation was rejected.';
                this.update();
                return;
            }
            const changeSet = await response.json() as WorkbenchChangeSet;
            this.changeSets = [changeSet, ...this.changeSets.filter(candidate => candidate.id !== changeSet.id)];
            this.changeSetNotice = `Generated data migration change set ${changeSet.id}.`;
            this.activateArea('changes');
        } catch {
            this.dataMigrationState = 'error';
            this.dataMigrationNotice = 'Data migration generation failed before a change set was created.';
            this.update();
        }
    }

    protected async refreshDomainVersions(): Promise<void> {
        const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model/versions`);
        if (response.ok) this.domainVersions = await response.json() as DomainVersion[];
    }

    protected selectDomainItem(type: DomainItemType, id: string): void {
        this.selectedDomainType = type;
        this.selectedDomainId = id;
        this.update();
    }

    protected markDomainChanged(model: DomainModel): void {
        if (this.relationDecisionBusy) { this.domainNotice = 'Wait for the relation decision before editing the Domain Model.'; this.update(); return; }
        this.domainDraft = model;
        this.domainState = model.nodes.length || model.relations.length || model.invariants.length ? 'ready' : 'empty';
        this.domainDirty = true;
        this.domainNotice = 'Unsaved domain changes.';
        this.update();
    }

    protected updateDomainNode(id: string, patch: Partial<DomainNode>): void {
        if (!this.domainDraft) return;
        this.markDomainChanged({ ...this.domainDraft, nodes: this.domainDraft.nodes.map(node => node.id === id ? { ...node, ...patch } : node) });
    }

    protected updateDomainRelation(id: string, patch: Partial<DomainRelation>): void {
        if (!this.domainDraft) return;
        this.markDomainChanged({ ...this.domainDraft, relations: this.domainDraft.relations.map(relation => relation.id === id ? { ...relation, ...patch } : relation) });
    }

    protected relationForeignKey(
        relation: DomainRelation,
        patch: Partial<{ property: string; referencesProperty: string }>
    ): DomainRelation['foreignKey'] {
        const next = { property: relation.foreignKey?.property ?? '', referencesProperty: relation.foreignKey?.referencesProperty ?? '', ...patch };
        const property = next.property.trim();
        const referencesProperty = next.referencesProperty.trim();
        return property || referencesProperty ? { property, referencesProperty } : null;
    }

    protected updateDomainInvariant(id: string, patch: Partial<DomainInvariant>): void {
        if (!this.domainDraft) return;
        this.markDomainChanged({ ...this.domainDraft, invariants: this.domainDraft.invariants.map(invariant => invariant.id === id ? { ...invariant, ...patch } : invariant) });
    }

    protected addDomainItem(type: DomainItemType): void {
        if (!this.domainDraft) return;
        const allIds = new Set([...this.domainDraft.nodes, ...this.domainDraft.relations, ...this.domainDraft.invariants].map(item => item.id));
        let suffix = 1;
        while (allIds.has(`${type}-${suffix}`)) suffix++;
        const id = `${type}-${suffix}`;
        if (type === 'node') {
            this.markDomainChanged({ ...this.domainDraft, nodes: [...this.domainDraft.nodes, { id, kind: 'ENTITY', name: 'New domain element', properties: [], evidence: [], origin: 'HUMAN', confidence: 1 }] });
        } else if (type === 'relation') {
            if (this.domainDraft.nodes.length < 1) { this.domainNotice = 'Create a domain element before adding a relation.'; this.update(); return; }
            const nodeId = this.domainDraft.nodes[0].id;
            this.markDomainChanged({ ...this.domainDraft, relations: [...this.domainDraft.relations, { id, fromId: nodeId, toId: nodeId, kind: 'ASSOCIATES_WITH', sourceCardinality: 'ONE', targetCardinality: 'ONE' }] });
        } else {
            if (this.domainDraft.nodes.length < 1) { this.domainNotice = 'Create a domain element before adding an invariant.'; this.update(); return; }
            this.markDomainChanged({ ...this.domainDraft, invariants: [...this.domainDraft.invariants, { id, subjectId: this.domainDraft.nodes[0].id, expression: 'Describe the business rule', evidence: [], origin: 'HUMAN', confidence: 1 }] });
        }
        this.selectedDomainType = type;
        this.selectedDomainId = id;
    }

    /** Bound once so React Flow's props identity stays stable across renders
     * (an inline arrow in JSX would remount the canvas's memoized callbacks
     * every update). Handles every DiagramEvent the canvas can emit. */
    protected handleDomainDiagramEvent = (event: DiagramEvent): void => {
        if (event.type === 'nodeSelected') {
            if (event.id) {
                this.selectDomainItem('node', event.id);
            } else {
                this.selectedDomainId = null;
                this.update();
            }
            return;
        }
        if (event.type === 'nodeMoved') {
            this.domainLayoutHints = { ...this.domainLayoutHints, [event.id]: { x: event.x, y: event.y } };
            if (this.domainDraft) {
                this.markDomainChanged({ ...this.domainDraft, layout: { ...(this.domainDraft.layout ?? {}), [event.id]: { x: event.x, y: event.y } } });
            } else {
                this.update();
            }
            return;
        }
        if (event.type === 'edgeCreated') {
            this.createDomainRelationFromDrag(event.source, event.target);
            return;
        }
        if (event.type === 'nodesPruned') {
            this.toggleDomainPrune(event.ids);
        }
    };

    protected toggleDomainPrune(ids: string[]): void {
        if (!this.domainDraft || !ids.length) return;
        const nodeIds = new Set(this.domainDraft.nodes.map(node => node.id));
        const targetIds = ids.filter(id => nodeIds.has(id));
        if (!targetIds.length) return;
        const current = new Map((this.domainDraft.excludedNodeIds ?? []).map(value => [value.id, value.reason]));
        const allExcluded = targetIds.every(id => current.has(id));
        if (allExcluded) {
            targetIds.forEach(id => current.delete(id));
        } else {
            const reason = window.prompt('Reason for excluding selected nodes from generation?', 'Out of generation scope');
            if (reason === null) return;
            targetIds.forEach(id => current.set(id, reason.trim() || 'Excluded from generation'));
        }
        this.markDomainChanged({ ...this.domainDraft, excludedNodeIds: Array.from(current, ([id, reason]) => ({ id, reason })) });
    }

    protected createDomainRelationFromDrag(fromId: string, toId: string): void {
        if (!this.domainDraft) return;
        const allIds = new Set([...this.domainDraft.nodes, ...this.domainDraft.relations, ...this.domainDraft.invariants].map(item => item.id));
        let suffix = 1;
        while (allIds.has(`relation-${suffix}`)) suffix++;
        const id = `relation-${suffix}`;
        this.markDomainChanged({ ...this.domainDraft, relations: [...this.domainDraft.relations, { id, fromId, toId, kind: 'ASSOCIATES_WITH', sourceCardinality: 'ONE', targetCardinality: 'ONE' }] });
        this.selectedDomainType = 'relation';
        this.selectedDomainId = id;
    }

    protected removeSelectedDomainItem(): void {
        if (!this.domainDraft || !this.selectedDomainId) return;
        const id = this.selectedDomainId;
        if (this.selectedDomainType === 'node') {
            const referenced = this.domainDraft.relations.some(relation => relation.fromId === id || relation.toId === id)
                || this.domainDraft.invariants.some(invariant => invariant.subjectId === id);
            if (referenced) { this.domainNotice = 'Remove relations and invariants that reference this element first.'; this.update(); return; }
            const { [id]: _removed, ...layout } = this.domainDraft.layout ?? {};
            this.markDomainChanged({
                ...this.domainDraft,
                nodes: this.domainDraft.nodes.filter(node => node.id !== id),
                layout,
                excludedNodeIds: (this.domainDraft.excludedNodeIds ?? []).filter(node => node.id !== id)
            });
        } else if (this.selectedDomainType === 'relation') {
            this.markDomainChanged({ ...this.domainDraft, relations: this.domainDraft.relations.filter(relation => relation.id !== id) });
        } else {
            this.markDomainChanged({ ...this.domainDraft, invariants: this.domainDraft.invariants.filter(invariant => invariant.id !== id) });
        }
        this.selectedDomainId = null;
    }

    protected addDomainProperty(node: DomainNode): void {
        let suffix = node.properties.length + 1;
        const names = new Set(node.properties.map(property => property.name));
        while (names.has(`property${suffix}`)) suffix++;
        this.updateDomainNode(node.id, { properties: [...node.properties, { name: `property${suffix}`, type: 'string', required: false, evidence: [] }] });
    }

    protected updateDomainProperty(node: DomainNode, index: number, patch: Partial<DomainProperty>): void {
        this.updateDomainNode(node.id, { properties: node.properties.map((property, candidate) => candidate === index ? { ...property, ...patch } : property) });
    }

    protected async saveDomainModel(): Promise<void> {
        if (!this.domain || !this.domainDraft || !this.domainDirty || this.domainState === 'saving' || this.relationDecisionBusy) return;
        this.domainState = 'saving';
        this.domainNotice = 'Saving domain revision…';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model`, {
                method: 'PUT', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ expectedRevision: this.domain.revision, model: this.domainDraft })
            });
            if (response.status === 401 || response.status === 403) { this.domainState = 'permission-denied'; this.domainNotice = 'You do not have permission to save this DomainModel.'; this.update(); return; }
            if (response.status === 409) { this.domainState = 'conflict'; this.domainNotice = 'A newer revision exists. Reload before applying these changes.'; this.update(); return; }
            if (!response.ok) {
                const error = await response.json() as { message?: string; diagnostics?: DomainDiagnostic[] };
                this.domainNotice = error.diagnostics?.map(item => item.message).join(' · ') || error.message || 'DomainModel validation failed.';
                this.domainState = 'error'; this.update(); return;
            }
            this.domain = await response.json() as DomainModelView;
            this.domainDraft = this.cloneDomainModel(this.domain.model);
            this.domainDirty = false;
            this.domainState = this.domain.model.nodes.length || this.domain.model.relations.length || this.domain.model.invariants.length ? 'ready' : 'empty';
            this.domainNotice = `Saved immutable revision ${this.domain.revision}.`;
            await this.refreshDomainVersions();
        } catch { this.domainState = 'error'; this.domainNotice = 'The DomainModel could not be saved.'; }
        this.update();
    }

    protected async compareDomainVersions(): Promise<void> {
        if (!this.compareFrom || !this.compareTo) { this.domainNotice = 'Choose two persisted revisions to compare.'; this.update(); return; }
        try {
            const base = `${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model/compare`;
            const response = await fetch(`${base}?from=${this.compareFrom}&to=${this.compareTo}`);
            if (!response.ok) throw new Error('Comparison failed');
            this.domainComparison = await response.json() as DomainComparison;
            this.domainNotice = `Compared revisions ${this.compareFrom} and ${this.compareTo}.`;
        } catch { this.domainState = 'error'; this.domainNotice = 'The revision comparison could not be loaded.'; }
        this.update();
    }

    protected async restoreDomainVersion(revision: number): Promise<void> {
        if (!this.domain || this.domainDirty) { this.domainNotice = 'Save or reload the current draft before restoring history.'; this.update(); return; }
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model/versions/${revision}:restore`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ expectedRevision: this.domain.revision })
            });
            if (response.status === 409) { this.domainState = 'conflict'; this.domainNotice = 'A newer revision exists. Reload before restoring.'; this.update(); return; }
            if (response.status === 401 || response.status === 403) { this.domainState = 'permission-denied'; this.domainNotice = 'You do not have permission to restore revisions.'; this.update(); return; }
            if (!response.ok) throw new Error('Restore failed');
            this.domain = await response.json() as DomainModelView;
            this.domainDraft = this.cloneDomainModel(this.domain.model);
            this.domainDirty = false;
            this.domainState = this.domain.model.nodes.length || this.domain.model.relations.length || this.domain.model.invariants.length ? 'ready' : 'empty';
            this.domainNotice = `Restored revision ${revision} as revision ${this.domain.revision}.`;
            await this.refreshDomainVersions();
        } catch { this.domainState = 'error'; this.domainNotice = 'The historical revision could not be restored.'; }
        this.update();
    }

    protected async decideDomainSuggestion(suggestion: DomainSuggestion, action: 'accepted' | 'edited' | 'rejected'): Promise<void> {
        if (!this.domain || !this.domainDraft) return;
        if (this.domainDirty && action !== 'edited') { this.domainNotice = 'Save or reload the draft before accepting or rejecting a suggestion.'; this.update(); return; }
        const editedNode = action === 'edited' && suggestion.targetType === 'node' ? this.domainDraft.nodes.find(node => node.id === suggestion.targetId) : undefined;
        const editedInvariant = action === 'edited' && suggestion.targetType === 'invariant' ? this.domainDraft.invariants.find(invariant => invariant.id === suggestion.targetId) : undefined;
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/domain-model/suggestions/${encodeURIComponent(suggestion.id)}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, expectedRevision: this.domain.revision, editedNode, editedInvariant })
            });
            if (response.status === 409) { this.domainState = 'conflict'; this.domainNotice = 'The suggestion was decided against another revision. Reload required.'; this.update(); return; }
            if (response.status === 401 || response.status === 403) { this.domainState = 'permission-denied'; this.domainNotice = 'You do not have permission to decide suggestions.'; this.update(); return; }
            if (!response.ok) {
                const error = await response.json() as { message?: string; diagnostics?: DomainDiagnostic[] };
                this.domainNotice = error.diagnostics?.map(item => item.message).join(' · ') || error.message || 'Suggestion decision failed.';
                this.update(); return;
            }
            this.domain = await response.json() as DomainModelView;
            this.domainDraft = this.cloneDomainModel(this.domain.model);
            this.domainDirty = false;
            this.domainState = this.domain.model.nodes.length || this.domain.model.relations.length || this.domain.model.invariants.length ? 'ready' : 'empty';
            this.domainNotice = `Suggestion ${suggestion.id} recorded as ${action}.`;
            await this.refreshDomainVersions();
        } catch { this.domainState = 'error'; this.domainNotice = 'The suggestion decision could not be recorded.'; }
        this.update();
    }

    protected proposedRelation(suggestion: RelationSuggestion): DomainRelation {
        const [sourceCardinality, targetCardinality] = suggestion.cardinality?.split('_TO_') ?? [];
        return { id: `relation:llm:${suggestion.id.slice('suggestion:relation:'.length)}`,
            fromId: suggestion.fromNodeId, toId: suggestion.toNodeId, kind: 'ASSOCIATES_WITH',
            sourceCardinality: sourceCardinality === 'MANY' ? 'ZERO_OR_MORE' : 'ONE',
            targetCardinality: targetCardinality === 'MANY' ? 'ZERO_OR_MORE' : 'ONE' };
    }

    protected startRelationCorrection(suggestion: RelationSuggestion): void {
        this.relationReviewId = suggestion.id;
        this.relationReviewDraft = this.proposedRelation(suggestion);
        this.update();
    }

    protected async decideRelationSuggestion(suggestion: RelationSuggestion, action: 'accepted' | 'edited' | 'rejected'): Promise<void> {
        if (!this.domain || this.domainDirty || this.relationDecisionBusy
            || (suggestion.status !== 'pending' && !(suggestion.status === 'stale' && action === 'rejected'))) return;
        if (action === 'edited' && (this.relationReviewId !== suggestion.id || !this.relationReviewDraft)) return;
        this.relationDecisionBusy = true;
        const projectId = this.selectedProject;
        this.domainNotice = 'Recording relation decision…';
        this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(projectId)}/workbench/domain-model/suggestions/${encodeURIComponent(suggestion.id)}`, {
                method: 'POST', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action, expectedRevision: this.domain.revision,
                    editedRelation: action === 'edited' ? this.relationReviewDraft : null })
            });
            if (this.selectedProject !== projectId) return;
            if (response.status === 409) {
                this.domainState = 'conflict'; this.domainNotice = 'The source or DomainModel changed. Reload before reviewing this relation.'; return;
            }
            if (response.status === 401 || response.status === 403) {
                this.domainState = 'permission-denied'; this.domainNotice = 'You do not have permission to decide relations.'; return;
            }
            if (!response.ok) {
                const error = await response.json() as { message?: string; diagnostics?: DomainDiagnostic[] };
                this.domainNotice = error.diagnostics?.map(item => item.message).join(' · ') || error.message || 'Relation decision failed.';
                return;
            }
            this.domain = await response.json() as DomainModelView;
            this.domainDraft = this.cloneDomainModel(this.domain.model);
            this.domainDirty = false;
            this.domainState = this.domain.model.nodes.length || this.domain.model.relations.length || this.domain.model.invariants.length ? 'ready' : 'empty';
            this.domainNotice = `Relation suggestion ${action}.`;
            this.relationReviewId = null;
            this.relationReviewDraft = undefined;
            await this.refreshDomainVersions();
        } catch { this.domainNotice = 'The relation decision could not be recorded.'; }
        finally { this.relationDecisionBusy = false; this.update(); }
    }

    protected aiItemsForTargetIds(targetIds: readonly string[]): WorkbenchAiItem[] {
        const ids = new Set(targetIds.filter(Boolean));
        return (this.ai?.items ?? []).filter(item => item.targetId && ids.has(item.targetId));
    }

    protected aiAuditForItem(item: WorkbenchAiItem): WorkbenchAiAudit | undefined {
        return this.ai?.auditTrail.find(event => event.suggestionId === item.id);
    }

    protected isPendingAiItem(item: WorkbenchAiItem): boolean {
        return !['CONFIRMED', 'confirmed', 'OVERRIDDEN', 'overridden', 'approved'].includes(item.status)
            && item.approvalStatus !== 'approved';
    }

    protected renderAiProposalDetails(items: readonly WorkbenchAiItem[]): React.ReactNode {
        const visible = items.filter(item => this.isPendingAiItem(item));
        if (!visible.length) return <p>No governed LLM proposal is attached to this selection.</p>;
        return <ol className='renovatio-llm-proposals'>{visible.map(item => {
            const audit = this.aiAuditForItem(item);
            return <li key={item.id}>
                <strong>{item.category} · {item.status}</strong>
                <span>{item.question}</span>
                <p>{item.chosenOption}</p>
                <small>{item.source} · confidence {(item.confidence * 100).toFixed(0)}% · evidence {item.evidenceCount} · approval {item.approvalStatus}</small>
                <p>{item.rationale || 'No rationale recorded.'}</p>
                {item.evidence.length ? <ul>{item.evidence.slice(0, 4).map((evidence, index) => <li key={`${item.id}:evidence:${index}`}>{evidence}</li>)}</ul> : <small>No evidence references recorded.</small>}
                {audit && <small>prompt {audit.promptId}@{audit.promptVersion} · context {audit.contextHash.slice(0, 24)}… · response {audit.responseHash.slice(0, 24)}…</small>}
                <div className='renovatio-llm-actions'>
                    <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'accept')}>Accept</button>
                    <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'fallback')}>Fallback</button>
                    <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'reject')}>Reject</button>
                    {item.options.filter(option => option !== item.chosenOption && option !== item.defaultOption).map(option =>
                        <button key={`${item.id}:${option}`} type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'edit', option)}>Use {option}</button>)}
                </div>
            </li>;
        })}</ol>;
    }

    protected renderDomainSuggestionActions(suggestion: DomainSuggestion): React.ReactNode {
        if (suggestion.status !== 'pending') return null;
        const isSelected = this.selectedDomainId === suggestion.targetId;
        return <div className='renovatio-llm-actions'>
            <button type='button' disabled={this.domainDirty} onClick={() => void this.decideDomainSuggestion(suggestion, 'accepted')}>Accept</button>
            <button type='button' disabled={!this.domainDirty || !isSelected} onClick={() => void this.decideDomainSuggestion(suggestion, 'edited')}>Fallback / keep edits</button>
            <button type='button' disabled={this.domainDirty} onClick={() => void this.decideDomainSuggestion(suggestion, 'rejected')}>Reject</button>
        </div>;
    }

    protected renderRelationSuggestion(suggestion: RelationSuggestion): React.ReactNode {
        const draft = this.relationReviewId === suggestion.id ? this.relationReviewDraft : undefined;
        const from = this.domain?.model.nodes.find(node => node.id === suggestion.fromNodeId)?.name ?? suggestion.fromNodeId;
        const to = this.domain?.model.nodes.find(node => node.id === suggestion.toNodeId)?.name ?? suggestion.toNodeId;
        const canDecide = this.domainCanModify && suggestion.status === 'pending' && !this.domainDirty && !this.relationDecisionBusy
            && this.domainState !== 'permission-denied' && this.domainState !== 'conflict';
        return <li key={suggestion.id} className='renovatio-relation-proposal'>
            <div className='renovatio-relation-proposal-heading'><strong>{from} → {to}</strong><span>{suggestion.status}</span></div>
            <p>Field {suggestion.evidenceField} · {suggestion.cardinality ?? 'cardinality unspecified'} · confidence {(suggestion.confidence * 100).toFixed(0)}%</p>
            <p>{suggestion.rationale}</p>
            <small>Prompt {suggestion.promptId} · schema {suggestion.schemaHash.slice(0, 12)}… · model {suggestion.model}@{suggestion.modelRevision}</small>
            <small>Source {suggestion.sourceHash.slice(0, 12)}… {suggestion.decidedRevision != null ? `· decided in revision ${suggestion.decidedRevision}` : ''}</small>
            <ul aria-label={`COBOL evidence for ${from} to ${to}`}>{suggestion.sourceSpans.map((span, index) => <li key={`${span.path}:${span.startLine}:${index}`}>
                <button type='button' onClick={() => this.navigateToSource(`${span.path}:${span.startLine}`)}>View COBOL · {span.path}:{span.startLine}{span.endLine !== span.startLine ? `–${span.endLine}` : ''}</button>
            </li>)}</ul>
            {suggestion.status === 'stale' && <p role='status'>The COBOL source changed. This proposal cannot be accepted; rerun analysis.</p>}
            {suggestion.status === 'stale' && this.domainCanModify && <button type='button' disabled={this.domainDirty || this.relationDecisionBusy} onClick={() => void this.decideRelationSuggestion(suggestion, 'rejected')}>Discard stale proposal</button>}
            {suggestion.status === 'pending' && this.domainCanModify && <div className='renovatio-llm-actions'>
                <button type='button' disabled={!canDecide} onClick={() => void this.decideRelationSuggestion(suggestion, 'accepted')}>Accept</button>
                <button type='button' disabled={!canDecide} aria-expanded={!!draft} onClick={() => this.startRelationCorrection(suggestion)}>Correct</button>
                <button type='button' disabled={!canDecide} onClick={() => void this.decideRelationSuggestion(suggestion, 'rejected')}>Reject</button>
            </div>}
            {draft && suggestion.status === 'pending' && <div className='renovatio-relation-correction' role='group' aria-label='Correct proposed relation'>
                <p>Source and destination are fixed by the COBOL evidence. Adjust the relation type or cardinality before recording your correction.</p>
                <label>Relation type<select value={draft.kind} onChange={event => { this.relationReviewDraft = { ...draft, kind: event.target.value }; this.update(); }}>{RELATION_KINDS.map(kind => <option key={kind} value={kind}>{kind}</option>)}</select></label>
                <label>Source cardinality<select value={draft.sourceCardinality} onChange={event => { this.relationReviewDraft = { ...draft, sourceCardinality: event.target.value }; this.update(); }}>{CARDINALITIES.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
                <label>Target cardinality<select value={draft.targetCardinality} onChange={event => { this.relationReviewDraft = { ...draft, targetCardinality: event.target.value }; this.update(); }}>{CARDINALITIES.map(value => <option key={value} value={value}>{value}</option>)}</select></label>
                <button type='button' disabled={!canDecide} onClick={() => void this.decideRelationSuggestion(suggestion, 'edited')}>Save correction</button>
                <button type='button' onClick={() => { this.relationReviewId = null; this.relationReviewDraft = undefined; this.update(); }}>Cancel</button>
            </div>}
        </li>;
    }

    protected renderSelectedDomainSuggestions(): React.ReactNode {
        if (!this.selectedDomainId) return <p>Select a node or invariant to inspect governed suggestions.</p>;
        const suggestions = (this.domain?.suggestions ?? []).filter(suggestion =>
            suggestion.targetId === this.selectedDomainId && suggestion.targetType === this.selectedDomainType);
        const aiItems = this.aiItemsForTargetIds([this.selectedDomainId]);
        const relations = (this.domain?.relationSuggestions ?? []).filter(suggestion =>
            suggestion.fromNodeId === this.selectedDomainId || suggestion.toNodeId === this.selectedDomainId);
        if (!suggestions.length && !aiItems.length && !relations.length) return <p>No governed LLM proposal is attached to this selection.</p>;
        return <>
            {this.renderAiProposalDetails(aiItems)}
            {relations.length ? <ol className='renovatio-llm-proposals'>{relations.map(suggestion => this.renderRelationSuggestion(suggestion))}</ol> : null}
            {suggestions.length ? <ol className='renovatio-llm-proposals'>{suggestions.map(suggestion => <li key={suggestion.id}>
                <strong>{suggestion.name}</strong>
                <span>{suggestion.targetType} · {suggestion.status}</span>
                <small>target {suggestion.targetId} · decided revision {suggestion.decidedRevision ?? 'pending'}</small>
                {this.renderDomainSuggestionActions(suggestion)}
            </li>)}</ol> : null}
        </>;
    }

    protected renderSelectedArchitectureSuggestions(view: WorkbenchArchitecture): React.ReactNode {
        const selectedNode = this.selectedArchitectureNodeId
            ? view.canvas.find(node => node.id === this.selectedArchitectureNodeId)
            : undefined;
        const targetIds = [
            this.selectedArchitectureNodeId ?? '',
            selectedNode?.componentId ?? '',
            selectedNode?.layer ?? this.selectedArchitectureLayer,
            `architecture-layer:${this.selectedArchitectureLayer}`
        ];
        const items = this.aiItemsForTargetIds(targetIds);
        return <section><span className='renovatio-coordinate'>LLM REVIEW</span><h3>Canvas suggestions</h3>
            {this.renderAiProposalDetails(items)}
            {items.some(item => this.isPendingAiItem(item)) && <p className='renovatio-domain-diff'>Accept/reject/fallback records the governed decision; concrete profile edits remain explicit and versioned through the Architecture controls.</p>}
        </section>;
    }

    protected navigateToSource(sourceRef: string): void {
        const fileRef = sourceRef.split('#')[0].replace(/:\d+$/, '');
        const file = this.sourceExplorer?.files.find(candidate => candidate.id === fileRef || candidate.path === fileRef || candidate.name === fileRef);
        const line = sourceRef.match(/:(\d+)$/);
        this.selectedSourceLine = line ? Number(line[1]) : null;
        this.sourceExcerpt = undefined;
        this.sourceExcerptState = this.selectedSourceLine && file ? 'loading' : 'idle';
        this.activeArea = 'project';
        if (file) this.selectedSourceFileId = file.id;
        this.symbolSearch = sourceRef.includes('#') ? sourceRef.slice(sourceRef.indexOf('#') + 1) : '';
        this.persistShellState();
        void this.persistContext();
        if (file && this.selectedSourceLine) void this.loadSourceExcerpt(file.path, this.selectedSourceLine);
        this.update();
    }

    protected async loadSourceExcerpt(path: string, line: number): Promise<void> {
        const projectId = this.selectedProject;
        try {
            const params = new URLSearchParams({ path, line: String(line) });
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(projectId)}/workbench/source-explorer/excerpt?${params}`);
            if (this.selectedProject !== projectId || this.selectedSourceLine !== line
                || this.sourceExplorer?.files.find(file => file.id === this.selectedSourceFileId)?.path !== path) return;
            if (response.status === 401 || response.status === 403) this.sourceExcerptState = 'permission-denied';
            else if (!response.ok) this.sourceExcerptState = 'error';
            else {
                const excerpt = await response.json() as SourceExcerpt;
                if (this.selectedProject !== projectId) return;
                this.sourceExcerpt = excerpt; this.sourceExcerptState = 'ready';
            }
        } catch { if (this.selectedProject === projectId) this.sourceExcerptState = 'error'; }
        this.update();
    }

    protected relatedDomainNodes(file: SourceFile): DomainNode[] {
        return this.domain?.model.nodes.filter(node => node.evidence.some(evidence => {
            const ref = evidence.sourceRef.split('#')[0].replace(/:\d+$/, '');
            return ref === file.id || ref === file.path || ref === file.name;
        })) ?? [];
    }

    protected validateDomainDraft(model: DomainModel): DomainDiagnostic[] {
        const diagnostics: DomainDiagnostic[] = [];
        const add = (severity: string, code: string, targetId: string, message: string): void => {
            diagnostics.push({ severity, code, targetId, message });
        };
        if (model.schemaVersion !== '1') add('error', 'INVALID_SCHEMA', model.projectId, 'Only neutral DomainModel schema 1 is supported.');
        const duplicateIds = (items: Array<{ id: string }>, label: string): void => {
            const seen = new Set<string>();
            items.forEach(item => {
                if (!item.id.trim()) add('error', 'BLANK_ID', label, `${label} id is required.`);
                else if (seen.has(item.id)) add('error', 'DUPLICATE_ID', item.id, `Duplicate ${label} id.`);
                seen.add(item.id);
            });
        };
        duplicateIds(model.nodes, 'node');
        duplicateIds(model.relations, 'relation');
        duplicateIds(model.invariants, 'invariant');
        const nodeIds = new Set(model.nodes.map(node => node.id));
        model.nodes.forEach(node => {
            if (!node.name.trim()) add('error', 'BLANK_NAME', node.id, 'Domain element name is required.');
            if (!DOMAIN_KINDS.includes(node.kind as typeof DOMAIN_KINDS[number])) add('error', 'INVALID_KIND', node.id, 'Unsupported domain element kind.');
            if (!node.evidence.length) add('warning', 'MISSING_EVIDENCE', node.id, 'Domain element has no COBOL source evidence.');
            if (!Number.isFinite(node.confidence) || node.confidence < 0 || node.confidence > 1) add('error', 'INVALID_CONFIDENCE', node.id, 'Confidence must be between 0 and 1.');
            else if (node.confidence < 0.5) add('warning', 'LOW_CONFIDENCE', node.id, 'Confidence is below 50%.');
            const propertyNames = new Set<string>();
            node.properties.forEach(property => {
                if (!property.name.trim() || !property.type.trim()) add('error', 'INVALID_PROPERTY', node.id, 'Property name and type are required.');
                if (propertyNames.has(property.name)) add('error', 'DUPLICATE_PROPERTY', node.id, `Duplicate property ${property.name}.`);
                propertyNames.add(property.name);
            });
        });
        model.relations.forEach(relation => {
            if (!nodeIds.has(relation.fromId) || !nodeIds.has(relation.toId)) add('error', 'BROKEN_REFERENCE', relation.id, 'Relation references an unknown domain element.');
            if (!RELATION_KINDS.includes(relation.kind as typeof RELATION_KINDS[number])) add('error', 'INVALID_RELATION_KIND', relation.id, 'Unsupported relation kind.');
            if (!CARDINALITIES.includes(relation.sourceCardinality as typeof CARDINALITIES[number]) || !CARDINALITIES.includes(relation.targetCardinality as typeof CARDINALITIES[number])) add('error', 'INVALID_CARDINALITY', relation.id, 'Unsupported relation cardinality.');
        });
        model.invariants.forEach(invariant => {
            if (!nodeIds.has(invariant.subjectId)) add('error', 'BROKEN_REFERENCE', invariant.id, 'Invariant references an unknown domain element.');
            if (!invariant.expression.trim()) add('error', 'BLANK_INVARIANT', invariant.id, 'Business rule is required.');
            if (!invariant.evidence.length) add('warning', 'MISSING_EVIDENCE', invariant.id, 'Business invariant has no COBOL source evidence.');
        });
        return diagnostics;
    }

    protected navigateToDomainFromSource(file: SourceFile, symbol?: SourceSymbol): void {
        const references = [file.id, file.path, file.name];
        const selected = this.domain?.model.nodes.find(node => node.evidence.some(evidence => {
            const [fileRef, symbolRef] = evidence.sourceRef.split('#');
            return references.includes(fileRef.replace(/:\d+$/, '')) && (!symbol || !symbolRef || symbolRef === symbol.id || symbolRef === symbol.name);
        }));
        this.activeArea = 'domain';
        this.domainFilter = symbol?.name ?? file.name;
        if (selected) {
            this.selectedDomainType = 'node';
            this.selectedDomainId = selected.id;
            this.domainFilter = '';
        }
        this.domainNotice = selected ? `Opened ${selected.name} from ${symbol?.name ?? file.name}.` : `No DomainModel element references ${symbol?.name ?? file.name}.`;
        this.persistShellState();
        void this.persistContext();
        this.update();
    }

    protected openDomainNode(node: DomainNode, context: string): void {
        this.activeArea = 'domain';
        this.selectedDomainType = 'node';
        this.selectedDomainId = node.id;
        this.domainFilter = '';
        this.domainNotice = `Opened ${node.name} from ${context}.`;
        this.persistShellState();
        void this.persistContext();
        this.update();
    }

    protected async readEnv(name: string): Promise<string | undefined> {
        const variable: EnvVariable | undefined = await this.envVariables.getValue(name);
        return variable?.value?.trim() || undefined;
    }

    protected restoreShellState(): void {
        try {
            const storedArea = window.localStorage.getItem(ACTIVE_AREA_KEY) as RenovatioAreaId | null;
            const storedProject = window.localStorage.getItem(SELECTED_PROJECT_KEY);
            if (AREAS.some(area => area.id === storedArea)) {
                this.activeArea = storedArea as RenovatioAreaId;
            }
            if (storedProject) {
                this.selectedProject = storedProject;
            }
        } catch {
            this.shellState = 'error';
        }
    }

    protected persistShellState(): void {
        try {
            window.localStorage.setItem(ACTIVE_AREA_KEY, this.activeArea);
            window.localStorage.setItem(SELECTED_PROJECT_KEY, this.selectedProject);
        } catch {
            this.shellState = 'permission-denied';
        }
    }

    protected async selectAsset(asset: ProjectAssetItem, persist = true): Promise<void> {
        this.selectedAsset = asset.name;
        this.selectedAssetId = asset.id;
        this.selectedAssetWritable = asset.writable;
        this.assetContentState = 'loading';
        if (persist) void this.persistContext();
        this.update();
        if (!this.projects.length) { this.assetContent = 'Live project adapter is unavailable; this fixture is read-only.'; this.assetContentState = 'ready'; this.update(); return; }
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/assets/${this.selectedAssetId.split('/').map(encodeURIComponent).join('/')}`);
            if (!response.ok) throw new Error(`Asset adapter returned ${response.status}`);
            this.assetContent = await response.text();
            this.assetContentState = 'ready';
        } catch { this.assetContentState = 'error'; }
        this.update();
    }

    protected updateAssetContent(event: React.ChangeEvent<HTMLTextAreaElement>): void { this.assetContent = event.target.value; this.update(); }

    protected async saveAsset(): Promise<void> {
        if (!this.selectedAssetWritable || this.assetContentState === 'saving') return;
        this.assetContentState = 'saving'; this.update();
        try {
            const response = await fetch(`${this.backendUrl}/api/projects/${encodeURIComponent(this.selectedProject)}/workbench/assets/${this.selectedAssetId.split('/').map(encodeURIComponent).join('/')}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: this.assetContent });
            if (!response.ok) throw new Error(`Asset adapter returned ${response.status}`);
            this.assetContentState = 'ready';
        } catch { this.assetContentState = 'error'; }
        this.update();
    }

    protected selectProject(project: string): void {
        this.selectedProject = project;
        this.selectedSourceFileId = null;
        this.selectedSourceLine = null;
        this.sourceExcerpt = undefined;
        this.sourceExcerptState = 'idle';
        this.domain = undefined;
        this.domainDraft = undefined;
        this.domainDirty = false;
        this.architecture = undefined;
        this.architectureDraft = undefined;
        this.architectureDirty = false;
        this.shadowImpact = undefined;
        this.shadowImpactRequest++;
        this.selectedDomainId = null;
        this.persistShellState();
        void this.loadAssets().then(() => this.loadContext()).then(() => this.update()).catch(() => { this.shellState = 'error'; this.update(); });
        void this.loadSourceExplorer();
        void this.loadDomainModel();
        void this.loadArchitecture();
        void this.loadShadowImpact();
        this.update();
    }

    protected override onActivateRequest(message: Message): void {
        super.onActivateRequest(message);
        this.node.focus();
    }

    protected renderProjectExplorer(): React.ReactNode {
        return <aside className='renovatio-project-explorer' aria-labelledby='renovatio-project-heading'>
            <div className='renovatio-panel-heading'>
                <span className='renovatio-coordinate'>PROJECT.01</span>
                <h2 id='renovatio-project-heading'>Project explorer</h2>
            </div>
            <div className='renovatio-project-switcher' role='group' aria-label='Selected project'>
                {(this.projects.length ? this.projects : [{ id: 'payroll-modernization', name: 'PAYROLL' }, { id: 'ledger-modernization', name: 'LEDGER' }]).map(project => <button type='button' key={project.id} aria-pressed={this.selectedProject === project.id} onClick={() => this.selectProject(project.id)}>{project.name}</button>)}
            </div>
            <p className='renovatio-selection'>ACTIVE / {this.selectedProject}</p>
            <nav aria-label='Project assets'>
                {this.projectAssets.map(assetGroup => <section className='renovatio-asset-group' key={assetGroup.group} aria-label={assetGroup.group}>
                    <h3>{assetGroup.group}</h3>
                    <ul>{assetGroup.items.map(asset => <li key={asset.id}><button type='button'
                        aria-current={this.selectedAssetId === asset.id ? 'page' : undefined}
                        onClick={() => void this.selectAsset(asset)}>{asset.name}</button></li>)}</ul>
                </section>)}
            </nav>
        </aside>;
    }

    protected renderSourceExplorer(): React.ReactNode {
        const file = this.selectedSourceFile;
        const matches = this.symbolMatches();
        return <section className='renovatio-source-explorer' aria-label='Source explorer'>
            <div className='renovatio-panel-heading'>
                <span className='renovatio-coordinate'>PROJECT.02</span>
                <h3>Source explorer · {this.sourceExplorerState.toUpperCase()}</h3>
            </div>
            {this.sourceExplorerState === 'permission-denied' && <p>Source explorer is not authorized for this role; project navigation remains available.</p>}
            {this.sourceExplorerState === 'error' && <p>Source explorer data is unavailable; project navigation remains available.</p>}
            {this.sourceExplorerState === 'empty' && <p>No COBOL, copybook or JCL assets were found in this project workspace.</p>}
            {this.sourceExplorerState === 'ready' && this.sourceExplorer && <div className='renovatio-source-grid'>
                <nav aria-label='Source files'>
                    <ul>{this.sourceExplorer.files.map(entry => <li key={entry.id}>
                        <button type='button' aria-current={this.selectedSourceFileId === entry.id ? 'true' : undefined}
                            onClick={() => this.selectSourceFile(entry.id)}>{entry.name}</button>
                        <span className='renovatio-file-meta'>{entry.kind} · {entry.encoding} · {entry.analysisStatus} · {entry.hash.slice(0, 14)}…</span>
                    </li>)}</ul>
                </nav>
                <div className='renovatio-source-detail'>
                    {this.selectedSourceLine && file && <p role='status' className='renovatio-source-location'>COBOL evidence: {file.path}:{this.selectedSourceLine}{file.symbols.some(symbol => symbol.line === this.selectedSourceLine) ? ` · ${file.symbols.filter(symbol => symbol.line === this.selectedSourceLine).map(symbol => symbol.name).join(', ')}` : ''}</p>}
                    {this.selectedSourceLine && this.sourceExcerptState === 'loading' && <p role='status'>Loading COBOL evidence…</p>}
                    {this.selectedSourceLine && this.sourceExcerptState === 'error' && <p role='status'>COBOL excerpt unavailable. Reload the project and try again.</p>}
                    {this.selectedSourceLine && this.sourceExcerptState === 'permission-denied' && <p role='status'>You do not have permission to view this source excerpt.</p>}
                    {file && this.sourceExcerpt?.path === file.path && this.sourceExcerptState === 'ready' && <pre className='renovatio-source-excerpt' aria-label={`COBOL source around line ${this.sourceExcerpt.focusedLine}`}>{this.sourceExcerpt.lines.map(entry => <span key={entry.number} className={entry.number === this.sourceExcerpt?.focusedLine ? 'is-focused' : undefined}>{String(entry.number).padStart(5, ' ')}  {entry.text}{'\n'}</span>)}</pre>}
                    <label>Symbol search
                        <input type='search' value={this.symbolSearch} onChange={event => this.updateSymbolSearch(event)} aria-label='Search symbols and references' />
                    </label>
                    {this.symbolSearch.trim()
                        ? <ol className='renovatio-symbol-results' aria-label='Search results'>
                            {matches.length
                                ? matches.map(match => <li key={`${match.file.id}:${match.symbol.id}`}>{match.symbol.kind} · {match.symbol.name} — {match.file.name} {match.symbol.line}:{match.symbol.column}</li>)
                                : <li>No symbol or reference matches “{this.symbolSearch}”.</li>}
                        </ol>
                        : file && <>
                            <ol className='renovatio-outline' aria-label={`Outline of ${file.name}`}>
                                {file.symbols.length
                                ? file.symbols.map(symbol => <li key={symbol.id} aria-current={undefined}>
                                        <button type='button' onClick={() => this.navigateToDomainFromSource(file, symbol)} aria-label={`Open DomainModel references for ${symbol.name}`}>
                                            <span className='renovatio-symbol-kind'>{symbol.kind}</span> {symbol.name}
                                            <span className='renovatio-symbol-pos'>{symbol.line}:{symbol.column}</span>
                                            <span className='renovatio-symbol-ir'>{symbol.irCoordinate}</span>
                                        </button>
                                    </li>)
                                    : <li>This file is shown as “{file.analysisStatus}”; no navigable symbols were extracted.</li>}
                            </ol>
                            <section className='renovatio-problems' aria-label='Problems'>
                                <h4>Problems</h4>
                                {file.diagnostics.length
                                    ? <ul>{file.diagnostics.map((diagnostic, index) => <li key={index}>{diagnostic.severity.toUpperCase()} · line {diagnostic.line} · {diagnostic.message}</li>)}</ul>
                                    : <p>No parse diagnostics for {file.name}.</p>}
                            </section>
                            <section className='renovatio-domain-links' aria-label='Related DomainModel elements'>
                                <h4>DomainModel references</h4>
                                {this.relatedDomainNodes(file).length
                                    ? <ul>{this.relatedDomainNodes(file).map(node => <li key={node.id}><button type='button' onClick={() => this.openDomainNode(node, file.name)}>{node.kind} · {node.name}</button></li>)}</ul>
                                    : <p>No domain element references {file.name}.</p>}
                            </section>
                        </>}
                    {this.sourceExplorer.datasets.length > 0 && <p className='renovatio-datasets'>Datasets: {this.sourceExplorer.datasets.map(dataset => dataset.name).join(', ')}</p>}
                </div>
            </div>}
        </section>;
    }

    protected renderDomainEditor(): React.ReactNode {
        const draft = this.domainDraft;
        const draftDiagnostics = draft ? this.validateDomainDraft(draft) : [];
        const selectedNode = this.selectedDomainType === 'node' ? draft?.nodes.find(node => node.id === this.selectedDomainId) : undefined;
        const selectedRelation = this.selectedDomainType === 'relation' ? draft?.relations.find(relation => relation.id === this.selectedDomainId) : undefined;
        const selectedInvariant = this.selectedDomainType === 'invariant' ? draft?.invariants.find(invariant => invariant.id === this.selectedDomainId) : undefined;
        const selectedEvidence = selectedNode?.evidence ?? selectedInvariant?.evidence ?? [];
        const controlDisabled = this.domainState === 'loading' || this.domainState === 'saving' || !draft || draftDiagnostics.some(diagnostic => diagnostic.severity === 'error');
        return <section className='renovatio-domain-editor' role='region' aria-label='Business DomainModel editor'>
            <header className='renovatio-domain-toolbar'>
                <div>
                    <span className='renovatio-coordinate'>DOMAIN.MODEL / SCHEMA {draft?.schemaVersion ?? '1'}</span>
                    <strong>REV {this.domain?.revision ?? 0} · {this.domain?.canonicalHash?.slice(0, 22) ?? 'UNSAVED'}</strong>
                </div>
                <div className='renovatio-segmented' role='group' aria-label='Domain view mode'>
                    <button type='button' aria-pressed={this.domainViewMode === 'diagram'} onClick={() => { this.domainViewMode = 'diagram'; this.update(); }}>UML</button>
                    <button type='button' aria-pressed={this.domainViewMode === 'der'} onClick={() => { this.domainViewMode = 'der'; this.update(); }}>DER</button>
                    <button type='button' aria-pressed={this.domainViewMode === 'list'} onClick={() => { this.domainViewMode = 'list'; this.update(); }}>List</button>
                </div>
                <div className='renovatio-domain-actions'>
                    <button type='button' onClick={() => void this.loadDomainModel()} disabled={this.domainState === 'loading' || this.domainState === 'saving'}>Reload</button>
                    <button type='button' className='is-primary' onClick={() => void this.saveDomainModel()} disabled={controlDisabled || !this.domainDirty}>Save revision</button>
                </div>
            </header>
            <p className={`renovatio-domain-state state-${this.domainState}`} role='status' aria-live='polite'>
                {this.domainNotice || `DomainModel is ${this.domainState}. ${draftDiagnostics.length} diagnostics.`}
            </p>
            {this.domainState === 'permission-denied' && <p>You may inspect project navigation, but this role cannot load or modify the DomainModel.</p>}
            {this.domainState === 'error' && !draft && <p>The DomainModel adapter is unavailable. Reload to retry.</p>}
            {this.domainState === 'conflict' && <p>Reload the latest revision, then reapply the intended correction. No newer data was overwritten.</p>}
            {draft && <div className='renovatio-domain-grid'>
                {this.domainViewMode === 'diagram'
                    ? <DomainDiagramErrorBoundary fallback={this.renderDomainCatalog(draft)}>{this.renderDomainDiagramSurface(draft)}</DomainDiagramErrorBoundary>
                    : this.domainViewMode === 'der'
                        ? <DomainDiagramErrorBoundary fallback={this.renderDomainCatalog(draft)}>{this.renderDomainDerSurface(draft)}</DomainDiagramErrorBoundary>
                        : this.renderDomainCatalog(draft)}
                {this.renderDomainForm(draft, selectedNode, selectedRelation, selectedInvariant)}
                {this.renderDomainInspector(draftDiagnostics, selectedEvidence)}
            </div>}
        </section>;
    }

    /** The original catalog/list column from issue #179, unchanged — kept
     * behind the 'list' toggle (issue #265) for anyone who prefers it or
     * needs it while the diagram view is still bedding in. */
    protected renderDomainCatalog(draft: DomainModel): React.ReactNode {
        const term = this.domainFilter.trim().toLowerCase();
        const matches = (value: string): boolean => !term || value.toLowerCase().includes(term);
        const nodes = draft.nodes.filter(node => matches(`${node.id} ${node.kind} ${node.name}`));
        const relations = draft.relations.filter(relation => matches(`${relation.id} ${relation.kind} ${relation.fromId} ${relation.toId}`));
        const invariants = draft.invariants.filter(invariant => matches(`${invariant.id} ${invariant.subjectId} ${invariant.expression}`));
        const pageCount = Math.max(1, Math.ceil(Math.max(nodes.length, relations.length, invariants.length) / DOMAIN_CATALOG_PAGE_SIZE));
        const page = Math.min(this.domainCatalogPage, pageCount - 1);
        const start = page * DOMAIN_CATALOG_PAGE_SIZE;
        return <aside className='renovatio-domain-catalog' aria-label='Domain elements'>
            <label>Filter model
                <input type='search' value={this.domainFilter} onChange={event => { this.domainFilter = event.target.value; this.domainCatalogPage = 0; this.update(); }} />
            </label>
            <div className='renovatio-domain-pagination' aria-label='Domain catalog pages'>
                <span>Page {page + 1} of {pageCount}</span>
                <button type='button' disabled={page === 0} onClick={() => { this.domainCatalogPage = page - 1; this.update(); }}>Previous</button>
                <button type='button' disabled={page + 1 >= pageCount} onClick={() => { this.domainCatalogPage = page + 1; this.update(); }}>Next</button>
            </div>
            <div className='renovatio-domain-add' role='group' aria-label='Add model element'>
                <button type='button' onClick={() => this.addDomainItem('node')}>+ Element</button>
                <button type='button' onClick={() => this.addDomainItem('relation')}>+ Relation</button>
                <button type='button' onClick={() => this.addDomainItem('invariant')}>+ Invariant</button>
            </div>
            <section><h3>Elements <span>{nodes.length}</span></h3><ul>
                {nodes.slice(start, start + DOMAIN_CATALOG_PAGE_SIZE).map(node => <li key={node.id}><button type='button' aria-current={this.selectedDomainType === 'node' && this.selectedDomainId === node.id ? 'true' : undefined} onClick={() => this.selectDomainItem('node', node.id)}><span>{node.kind}</span>{node.name}<small>{node.id}</small></button></li>)}
            </ul></section>
            <section><h3>Relations <span>{relations.length}</span></h3><ul>
                {relations.slice(start, start + DOMAIN_CATALOG_PAGE_SIZE).map(relation => <li key={relation.id}><button type='button' aria-current={this.selectedDomainType === 'relation' && this.selectedDomainId === relation.id ? 'true' : undefined} onClick={() => this.selectDomainItem('relation', relation.id)}><span>{relation.kind}</span>{relation.fromId} → {relation.toId}<small>{relation.id}</small></button></li>)}
            </ul></section>
            <section><h3>Invariants <span>{invariants.length}</span></h3><ul>
                {invariants.slice(start, start + DOMAIN_CATALOG_PAGE_SIZE).map(invariant => <li key={invariant.id}><button type='button' aria-current={this.selectedDomainType === 'invariant' && this.selectedDomainId === invariant.id ? 'true' : undefined} onClick={() => this.selectDomainItem('invariant', invariant.id)}><span>RULE</span>{invariant.expression}<small>{invariant.id}</small></button></li>)}
            </ul></section>
            {!nodes.length && !relations.length && !invariants.length && <p className='renovatio-domain-empty'>No matching domain elements.</p>}
        </aside>;
    }

    /** Shared by both diagram surfaces (UML #265 and DER #266): applies the
     * "Suggestions only" filter so it behaves identically in either mode. */
    protected domainVisibleDiagramModel(draft: DomainModel): ReturnType<typeof domainModelToDiagram> {
        const suggestionIds = new Set<string>();
        if (this.domainSuggestionsOnly) {
            for (const suggestion of this.domain?.suggestions ?? []) if (suggestion.targetType === 'node' && suggestion.status === 'pending') suggestionIds.add(suggestion.targetId);
            for (const suggestion of this.domain?.relationSuggestions ?? []) if (suggestion.status === 'pending') {
                suggestionIds.add(suggestion.fromNodeId);
                suggestionIds.add(suggestion.toNodeId);
            }
        }
        const viewport = domainDiagramViewport(draft, this.selectedDomainId, this.selectedDomainType, this.domainFilter, suggestionIds);
        const model = domainModelToDiagram(viewport, this.domainLayoutHints, this.domain?.suggestions ?? [], this.domain?.relationSuggestions ?? []);
        if (!this.domainSuggestionsOnly) return model;
        const nodes = model.nodes.filter(node => Number(node.data?.pendingSuggestionCount ?? 0) > 0);
        const ids = new Set(nodes.map(node => node.id));
        return { nodes, edges: model.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) };
    }

    protected renderDomainViewToolbar(): React.ReactNode {
        return <div className='renovatio-domain-add' role='group' aria-label='Add model element'>
            <button type='button' onClick={() => this.addDomainItem('node')}>+ Element</button>
            <button type='button' aria-pressed={this.domainSuggestionsOnly} onClick={() => { this.domainSuggestionsOnly = !this.domainSuggestionsOnly; this.update(); }}>Suggestions</button>
            <label>Find element<input type='search' value={this.domainFilter} onChange={event => { this.domainFilter = event.target.value; this.domainCatalogPage = 0; this.update(); }} /></label>
            {this.domainDraft && (this.domainDraft.nodes.length > 80 || this.domainDraft.relations.length > 160) &&
                <span>Focused view of {this.domainDraft.nodes.length} elements and {this.domainDraft.relations.length} relations. Search or select an element to change focus.</span>}
        </div>;
    }

    /** Issue #265: the DiagramCanvas (UML class boxes) replacing the catalog
     * column when domainViewMode === 'diagram'. Adding an element still uses
     * the same addDomainItem the list view uses — the diagram view has no
     * separate "add" affordance of its own yet beyond drag-to-connect. */
    protected renderDomainDiagramSurface(draft: DomainModel): React.ReactNode {
        const visibleModel = this.domainVisibleDiagramModel(draft);
        return <div className='renovatio-domain-diagram' aria-label='Domain diagram canvas'>
            {this.renderDomainViewToolbar()}
            <div className='renovatio-domain-diagram-surface'>
                <DiagramCanvas
                    model={visibleModel}
                    onEvent={this.handleDomainDiagramEvent}
                    nodeTypes={{ domainClass: DomainClassNode }}
                    nodeTypeFor={() => 'domainClass'}
                    enablePrune
                />
            </div>
        </div>;
    }

    /** Issue #266: the DER projection of the same DomainModel — table boxes
     * (DomainErNode) with PK markers and crow's-foot cardinality glyphs on
     * every edge (source/target markers from domainErEdgeMarker below).
     * Relations carrying a `foreignKey` render as a solid FK line; plain
     * domain associations without one render dashed, so the two concepts
     * (structural FK vs. domain association) stay visually distinct. */
    protected renderDomainDerSurface(draft: DomainModel): React.ReactNode {
        const visibleModel = this.domainVisibleDiagramModel(draft);
        return <div className='renovatio-domain-diagram renovatio-domain-der' aria-label='Domain DER canvas'>
            {this.renderDomainViewToolbar()}
            <div className='renovatio-domain-diagram-surface'>
                <DiagramCanvas
                    model={visibleModel}
                    onEvent={this.handleDomainDiagramEvent}
                    nodeTypes={{ domainClass: DomainErNode }}
                    nodeTypeFor={() => 'domainClass'}
                    defs={<DomainErMarkerDefs />}
                    edgeMarkerFor={edge => ({
                        markerStart: markerUrl(edge.data?.sourceCardinality as string | undefined),
                        markerEnd: markerUrl(edge.data?.targetCardinality as string | undefined)
                    })}
                    edgeStyleFor={edge => edge.data?.foreignKey ? {} : { strokeDasharray: '4 3' }}
                    enablePrune
                />
            </div>
        </div>;
    }

    protected renderDomainForm(
        draft: DomainModel,
        selectedNode: DomainNode | undefined,
        selectedRelation: DomainRelation | undefined,
        selectedInvariant: DomainInvariant | undefined
    ): React.ReactNode {
        return <section className='renovatio-domain-form' aria-label='Selected domain element editor'>
            <div className='renovatio-domain-section-heading'><div><span className='renovatio-coordinate'>STRUCTURED EDITOR</span><h3>{this.selectedDomainId ?? 'No selection'}</h3></div>
                {this.selectedDomainId && <button type='button' className='is-danger' onClick={() => this.removeSelectedDomainItem()}>Remove</button>}
            </div>
            {selectedNode && <>
                <div className='renovatio-domain-fields'>
                    <label>Stable id<input value={selectedNode.id} readOnly aria-readonly='true' /></label>
                    <label>Kind<select value={selectedNode.kind} onChange={event => this.updateDomainNode(selectedNode.id, { kind: event.target.value })}>{DOMAIN_KINDS.map(kind => <option key={kind}>{kind}</option>)}</select></label>
                    <label className='is-wide'>Name<input value={selectedNode.name} onChange={event => this.updateDomainNode(selectedNode.id, { name: event.target.value })} /></label>
                    <label>Table<input value={selectedNode.tableName ?? ''} onChange={event => this.updateDomainNode(selectedNode.id, { tableName: event.target.value || null })} /></label>
                    <label>Source dataset<input value={selectedNode.sourceDataset ?? ''} onChange={event => this.updateDomainNode(selectedNode.id, { sourceDataset: event.target.value || null })} /></label>
                    <label>Origin<input value={selectedNode.origin} readOnly aria-readonly='true' /></label>
                    <label>Confidence<input type='number' min='0' max='1' step='0.01' value={selectedNode.confidence} onChange={event => this.updateDomainNode(selectedNode.id, { confidence: Number(event.target.value) })} /></label>
                </div>
                <div className='renovatio-domain-properties'><div><h4>Properties</h4><button type='button' onClick={() => this.addDomainProperty(selectedNode)}>+ Property</button></div>
                    {selectedNode.properties.length ? <ol>{selectedNode.properties.map((property, index) => <li key={`${property.name}:${index}`}>
                        <label>Name<input value={property.name} onChange={event => this.updateDomainProperty(selectedNode, index, { name: event.target.value })} /></label>
                        <label>Type<input value={property.type} onChange={event => this.updateDomainProperty(selectedNode, index, { type: event.target.value })} /></label>
                        <label>Column<input value={property.columnName ?? ''} onChange={event => this.updateDomainProperty(selectedNode, index, { columnName: event.target.value || null })} /></label>
                        <label>Source column<input value={property.sourceColumn ?? ''} onChange={event => this.updateDomainProperty(selectedNode, index, { sourceColumn: event.target.value || null })} /></label>
                        <label>Source dataset<input value={property.sourceDataset ?? ''} onChange={event => this.updateDomainProperty(selectedNode, index, { sourceDataset: event.target.value || null })} /></label>
                        <label className='renovatio-checkbox'><input type='checkbox' checked={property.required} onChange={event => this.updateDomainProperty(selectedNode, index, { required: event.target.checked })} />Required</label>
                        <label className='renovatio-checkbox'><input type='checkbox' checked={Boolean(property.isKey)} onChange={event => this.updateDomainProperty(selectedNode, index, { isKey: event.target.checked })} />Key</label>
                        <button type='button' aria-label={`Remove property ${property.name}`} onClick={() => this.updateDomainNode(selectedNode.id, { properties: selectedNode.properties.filter((_, candidate) => candidate !== index) })}>×</button>
                        <div className='renovatio-property-evidence'>Evidence · {property.evidence.length || 'none'}{property.evidence.map(evidence => <button type='button' key={evidence.sourceRef} onClick={() => this.navigateToSource(evidence.sourceRef)}>{evidence.sourceRef}</button>)}</div>
                    </li>)}</ol> : <p>No structured properties.</p>}
                </div>
            </>}
            {selectedRelation && <div className='renovatio-domain-fields'>
                <label>Stable id<input value={selectedRelation.id} readOnly aria-readonly='true' /></label>
                <label>Kind<select value={selectedRelation.kind} onChange={event => this.updateDomainRelation(selectedRelation.id, { kind: event.target.value })}>{RELATION_KINDS.map(kind => <option key={kind}>{kind}</option>)}</select></label>
                <label>From<select value={selectedRelation.fromId} onChange={event => this.updateDomainRelation(selectedRelation.id, { fromId: event.target.value })}>{draft.nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.id}</option>)}</select></label>
                <label>To<select value={selectedRelation.toId} onChange={event => this.updateDomainRelation(selectedRelation.id, { toId: event.target.value })}>{draft.nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.id}</option>)}</select></label>
                <label>Source cardinality<select value={selectedRelation.sourceCardinality} onChange={event => this.updateDomainRelation(selectedRelation.id, { sourceCardinality: event.target.value })}>{CARDINALITIES.map(value => <option key={value}>{value}</option>)}</select></label>
                <label>Target cardinality<select value={selectedRelation.targetCardinality} onChange={event => this.updateDomainRelation(selectedRelation.id, { targetCardinality: event.target.value })}>{CARDINALITIES.map(value => <option key={value}>{value}</option>)}</select></label>
                <label>FK property<input value={selectedRelation.foreignKey?.property ?? ''} onChange={event => this.updateDomainRelation(selectedRelation.id, { foreignKey: this.relationForeignKey(selectedRelation, { property: event.target.value }) })} /></label>
                <label>References property<input value={selectedRelation.foreignKey?.referencesProperty ?? ''} onChange={event => this.updateDomainRelation(selectedRelation.id, { foreignKey: this.relationForeignKey(selectedRelation, { referencesProperty: event.target.value }) })} /></label>
            </div>}
            {selectedInvariant && <div className='renovatio-domain-fields'>
                <label>Stable id<input value={selectedInvariant.id} readOnly aria-readonly='true' /></label>
                <label>Subject<select value={selectedInvariant.subjectId} onChange={event => this.updateDomainInvariant(selectedInvariant.id, { subjectId: event.target.value })}>{draft.nodes.map(node => <option key={node.id} value={node.id}>{node.name} · {node.id}</option>)}</select></label>
                <label className='is-wide'>Business rule<textarea value={selectedInvariant.expression} onChange={event => this.updateDomainInvariant(selectedInvariant.id, { expression: event.target.value })} /></label>
                <label>Origin<input value={selectedInvariant.origin} readOnly aria-readonly='true' /></label>
                <label>Confidence<input type='number' min='0' max='1' step='0.01' value={selectedInvariant.confidence} onChange={event => this.updateDomainInvariant(selectedInvariant.id, { confidence: Number(event.target.value) })} /></label>
            </div>}
            {!selectedNode && !selectedRelation && !selectedInvariant && <div className='renovatio-domain-placeholder'><strong>Select or create an element.</strong><p>Stable ids and evidence references remain immutable; names, kinds, properties and cardinalities are editable.</p></div>}
        </section>;
    }

    protected renderDomainInspector(draftDiagnostics: DomainDiagnostic[], selectedEvidence: DomainEvidence[]): React.ReactNode {
        const diagnosticPageCount = Math.max(1, Math.ceil(draftDiagnostics.length / DOMAIN_CATALOG_PAGE_SIZE));
        const diagnosticPage = Math.min(this.domainDiagnosticPage, diagnosticPageCount - 1);
        return <aside className='renovatio-domain-inspector' aria-label='Domain provenance and history'>
            <section><span className='renovatio-coordinate'>PROVENANCE</span><h3>Source evidence</h3>
                {selectedEvidence.length ? <ul>{selectedEvidence.map((evidence, index) => {
                    const ref = evidence.sourceRef.split('#')[0].replace(/:\d+$/, '');
                    const source = this.sourceExplorer?.files.find(file => file.id === ref || file.path === ref || file.name === ref);
                    return <li key={`${evidence.sourceRef}:${index}`}><button type='button' onClick={() => this.navigateToSource(evidence.sourceRef)}>{evidence.sourceRef}</button><span>{evidence.provenance}</span><p>{evidence.rationale || 'No rationale recorded.'}</p>{source && <><span>{source.kind} · {source.encoding}</span><small>sha256 · {source.hash}</small></>}</li>;
                })}</ul> : <p>No source evidence recorded for this selection.</p>}
            </section>
            <section><span className='renovatio-coordinate'>VALIDATION</span><h3>Diagnostics</h3>
                {draftDiagnostics.length ? <>
                    <div className='renovatio-domain-pagination' aria-label='Domain diagnostic pages'>
                        <span>{draftDiagnostics.length} diagnostics · Page {diagnosticPage + 1} of {diagnosticPageCount}</span>
                        <button type='button' disabled={diagnosticPage === 0} onClick={() => { this.domainDiagnosticPage = diagnosticPage - 1; this.update(); }}>Previous</button>
                        <button type='button' disabled={diagnosticPage + 1 >= diagnosticPageCount} onClick={() => { this.domainDiagnosticPage = diagnosticPage + 1; this.update(); }}>Next</button>
                    </div>
                    <ul>{draftDiagnostics.slice(diagnosticPage * DOMAIN_CATALOG_PAGE_SIZE, (diagnosticPage + 1) * DOMAIN_CATALOG_PAGE_SIZE).map((diagnostic, index) => <li key={`${diagnostic.code}:${diagnostic.targetId}:${index}`} className={`severity-${diagnostic.severity}`}><strong>{diagnostic.code}</strong><span>{diagnostic.targetId}</span><p>{diagnostic.message}</p></li>)}</ul>
                </> : <p>No draft diagnostics.</p>}
            </section>
            <section><span className='renovatio-coordinate'>LLM REVIEW</span><h3>Suggestion queue</h3>
                <div className='renovatio-llm-selected'>
                    <h4>Selected item</h4>
                    {this.renderSelectedDomainSuggestions()}
                </div>
                {this.domain?.suggestions.length ? <ul>{this.domain.suggestions.map(suggestion => <li key={suggestion.id}><button type='button' onClick={() => this.selectDomainItem(suggestion.targetType as DomainItemType, suggestion.targetId)}>{suggestion.name}</button><span>{suggestion.targetType} · {suggestion.status}</span>{suggestion.status === 'pending' && <div>
                    {this.renderDomainSuggestionActions(suggestion)}
                </div>}</li>)}</ul> : null}
                {(this.domain?.relationSuggestions ?? []).length ? <ol className='renovatio-llm-proposals' aria-label='Relation suggestions'>{this.domain?.relationSuggestions?.map(suggestion => this.renderRelationSuggestion(suggestion))}</ol> : null}
                {!this.domain?.suggestions.length && !this.domain?.relationSuggestions?.length && <p>No LLM-origin suggestions await review.</p>}
            </section>
            <section><span className='renovatio-coordinate'>DATA MIGRATION</span><h3>Source to target plan</h3>
                <p>{this.dataMigrationNotice || `Data migration plan is ${this.dataMigrationState}.`}</p>
                {this.dataMigration?.tables.length ? <><ul>{this.dataMigration.tables.map(table => <li key={table.domainNodeId}>
                    <button type='button' onClick={() => this.selectDomainItem('node', table.domainNodeId)}>{table.targetTable}</button>
                    <span>{table.sourceDataset || 'missing source'} · {table.state}</span>
                    <p>{table.columns.length} column mappings · {table.transformations.length} transformations · {table.risks.length} risks</p>
                </li>)}</ul>
                    {this.dataMigration.gaps.length ? <p className='renovatio-domain-diff'>Gaps: {this.dataMigration.gaps.slice(0, 3).join(' · ')}{this.dataMigration.gaps.length > 3 ? ' · ...' : ''}</p> : <p className='renovatio-domain-diff'>Dry-run {this.dataMigration.dryRun.status} · {this.dataMigration.dryRun.sampledRows} preview row(s)</p>}
                    {this.dataMigration.dryRun.previewRows.length > 0 && <details className='renovatio-data-migration-preview' open>
                        <summary>Dry-run preview ({this.dataMigration.dryRun.previewRows.length} row(s))</summary>
                        {this.dataMigration.dryRun.warnings.length > 0 && <p className='renovatio-domain-diff'>Warnings: {this.dataMigration.dryRun.warnings.join(' · ')}</p>}
                        <table className='renovatio-data-migration-preview-table'>
                            <thead><tr><th>Table</th><th>Column</th><th>Source value</th><th>Transformed value</th></tr></thead>
                            <tbody>{this.dataMigration.dryRun.previewRows.flatMap(row => row.cells.map((cell, index) => (
                                <tr key={`${row.table}:${cell.column}:${index}`}>
                                    <td>{row.table}</td>
                                    <td>{cell.column}</td>
                                    <td>{cell.sourceValue}</td>
                                    <td className={cell.sourceValue !== cell.transformedValue ? 'is-transformed' : undefined}>{cell.transformedValue}</td>
                                </tr>
                            )))}</tbody>
                        </table>
                    </details>}
                    <button type='button' disabled={this.domainDirty || this.dataMigrationState === 'loading'} onClick={() => void this.generateDataMigrationChangeSet()}>Generate data migration</button>
                </> : <p>Add table/source metadata to Domain nodes and properties to build a migration plan.</p>}
            </section>
            <section><span className='renovatio-coordinate'>VERSIONS</span><h3>Immutable history</h3>
                {this.domainVersions.length ? <><ul>{this.domainVersions.map(version => <li key={version.revision}><strong>REV {version.revision}</strong><span>{version.savedAt}</span><small>{version.canonicalHash.slice(0, 22)}</small><button type='button' onClick={() => void this.restoreDomainVersion(version.revision)} disabled={version.revision === this.domain?.revision}>Restore</button></li>)}</ul>
                    <div className='renovatio-domain-compare'><label>From<select value={this.compareFrom} onChange={event => { this.compareFrom = Number(event.target.value); this.update(); }}>{this.domainVersions.map(version => <option key={version.revision} value={version.revision}>REV {version.revision}</option>)}</select></label><label>To<select value={this.compareTo} onChange={event => { this.compareTo = Number(event.target.value); this.update(); }}>{this.domainVersions.map(version => <option key={version.revision} value={version.revision}>REV {version.revision}</option>)}</select></label><button type='button' onClick={() => void this.compareDomainVersions()}>Compare</button></div>
                    {this.domainComparison && <p className='renovatio-domain-diff'>Added {this.domainComparison.added.length} · Removed {this.domainComparison.removed.length} · Changed {this.domainComparison.changed.length}</p>}</> : <p>No persisted revisions yet.</p>}
            </section>
        </aside>;
    }

    protected renderArchitectureCanvas(): React.ReactNode {
        const profile = this.architectureDraft;
        const view = this.architecture;
        const layers = profile ? Array.from(new Set([...Object.keys(profile.packageRoots), ...Object.keys(profile.suffixes),
            ...profile.dependencyRules.flatMap(rule => [rule.fromLayer, rule.toLayer]), ...MVC_LAYERS])) : MVC_LAYERS;
        const nodesBySelectedLayer = view?.canvas.filter(node => node.layer === this.selectedArchitectureLayer) ?? [];
        const rules = profile?.dependencyRules ?? [];
        const hasBlockingDiagnostics = Boolean(view?.dependencyDiagnostics.some(diagnostic => diagnostic.severity === 'error'));
        const canGenerate = Boolean(view && view.revision > 0 && !this.architectureDirty && this.architectureState === 'ready' && !hasBlockingDiagnostics);
        return <section className='renovatio-architecture-canvas' aria-label='Architecture Canvas editor' aria-live='polite'>
            <div className='renovatio-architecture-toolbar'>
                <div><span className='renovatio-coordinate'>ARCH.CANVAS</span><strong>REV {view?.revision ?? 0} · {view?.canonicalHash?.slice(0, 22) ?? 'sha256:pending'}</strong></div>
                <div className='renovatio-segmented' role='group' aria-label='Architecture view mode'>
                    <button type='button' aria-pressed={this.architectureViewMode === 'diagram'} onClick={() => { this.architectureViewMode = 'diagram'; this.update(); }}>Diagram</button>
                    <button type='button' aria-pressed={this.architectureViewMode === 'table'} onClick={() => { this.architectureViewMode = 'table'; this.update(); }}>Table</button>
                </div>
                <div className='renovatio-architecture-actions'>
                    <button type='button' onClick={() => void this.loadArchitecture()}>Reload</button>
                    <button type='button' disabled={!canGenerate} onClick={() => void this.generateArchitectureChangeSet()}>Generate</button>
                    <button type='button' className='is-primary' disabled={!this.architectureDirty || this.architectureState === 'saving'} onClick={() => void this.saveArchitectureProfile()}>Save profile</button>
                </div>
            </div>
            <p className={`renovatio-domain-state state-${this.architectureState}`}>{this.architectureNotice || `Architecture canvas ${this.architectureState}.`}</p>
            {profile && view && <div className='renovatio-architecture-grid'>
                <aside className='renovatio-architecture-palette' aria-label='Architecture style and layers'>
                    <section><h3>Style</h3><div className='renovatio-segmented' role='group' aria-label='Architecture style'>
                        {(['LAYERED_MVC', 'HEXAGONAL', 'CLEAN', 'LAYERED', 'TRANSACTION_SCRIPT'] as ArchitectureStyle[]).map(style =>
                            <button type='button' key={style} aria-pressed={profile.style === style} onClick={() => this.updateArchitectureProfile({ style })}>{style.replace('_', ' ')}</button>)}
                    </div></section>
                    <section><h3>Target</h3><label>Module grouping<select value={profile.moduleGrouping} onChange={event => this.updateArchitectureProfile({ moduleGrouping: event.target.value as ModuleGrouping })}>
                        {(['BY_PROGRAM', 'BY_DOMAIN', 'SINGLE_MODULE'] as ModuleGrouping[]).map(value => <option key={value}>{value}</option>)}
                    </select></label><label>Framework<select value={profile.framework} onChange={event => this.updateArchitectureProfile({ framework: event.target.value })}>
                        {['SPRING_BOOT', 'NONE'].map(value => <option key={value}>{value}</option>)}
                    </select></label><label>Persistence<select value={profile.persistence} onChange={event => this.updateArchitectureProfile({ persistence: event.target.value })}>
                        {['IN_MEMORY', 'JPA', 'SPRING_DATA_JDBC', 'PRISMA'].map(value => <option key={value}>{value}</option>)}
                    </select></label></section>
                    <section><h3>Layers <span>{layers.length}</span></h3><ul>
                        {layers.map(layer => {
                            const layerNodes = view.canvas.filter(node => node.layer === layer);
                            return <li key={layer}><button type='button' aria-current={this.selectedArchitectureLayer === layer ? 'true' : undefined} onClick={() => { this.selectedArchitectureLayer = layer; this.selectedArchitectureNodeId = null; this.update(); }}><span>{layer.toUpperCase()}</span>{profile.packageRoots[layer] ?? profile.packageRoots.base}<small>{layerNodes.length ? `${layerNodes.length} nodes` : profile.suffixes[layer] ?? 'no suffix'}</small></button></li>;
                        })}
                    </ul></section>
                </aside>
                {this.architectureViewMode === 'diagram'
                    ? this.renderArchitectureDiagramStage(view)
                    : this.renderArchitectureTableStage(view, profile, layers)}
                <aside className='renovatio-architecture-inspector' aria-label='Architecture profile inspector'>
                    <details open><summary><span className='renovatio-coordinate'>ADVANCED MAPPING</span><strong>{this.selectedArchitectureLayer}</strong></summary>
                        <label>Package<input value={profile.packageRoots[this.selectedArchitectureLayer] ?? ''} onChange={event => this.updateArchitectureMap('packageRoots', this.selectedArchitectureLayer, event.target.value)} /></label>
                        <label>Suffix<input value={profile.suffixes[this.selectedArchitectureLayer] ?? ''} onChange={event => this.updateArchitectureMap('suffixes', this.selectedArchitectureLayer, event.target.value)} /></label>
                        <label>Class override key<input value={profile.classNames[this.selectedArchitectureLayer] ?? ''} onChange={event => this.updateArchitectureMap('classNames', this.selectedArchitectureLayer, event.target.value)} /></label>
                        <p className='renovatio-domain-diff'>{nodesBySelectedLayer.length} canvas nodes in this layer.</p>
                    </details>
                    <section><span className='renovatio-coordinate'>DEPENDENCIES</span><h3>Rules</h3>
                        <ul>{rules.map((rule, index) => <li key={`${rule.fromLayer}:${rule.toLayer}:${index}`} className={rule.allowed ? 'severity-warning' : 'severity-error'}>
                            <label>From<input value={rule.fromLayer} onChange={event => this.updateArchitectureRule(index, { fromLayer: event.target.value })} /></label>
                            <label>To<input value={rule.toLayer} onChange={event => this.updateArchitectureRule(index, { toLayer: event.target.value })} /></label>
                            <label className='renovatio-checkbox'><input type='checkbox' checked={rule.allowed} onChange={event => this.updateArchitectureRule(index, { allowed: event.target.checked })} />Allowed</label>
                            <label>Reason<input value={rule.reason} onChange={event => this.updateArchitectureRule(index, { reason: event.target.value })} /></label>
                        </li>)}</ul>
                        {view.dependencyDiagnostics.length ? <p className='renovatio-domain-diff'>{view.dependencyDiagnostics.length} illegal dependencies visible before generate.</p> : <p>No illegal dependency diagnostics.</p>}
                    </section>
                    {this.renderSelectedArchitectureSuggestions(view)}
                    <section><span className='renovatio-coordinate'>VERSIONS</span><h3>Profile history</h3>
                        {this.architectureVersions.length ? <><ul>{this.architectureVersions.map(version => <li key={version.revision}><strong>REV {version.revision}</strong><span>{version.style}</span><small>{version.canonicalHash.slice(0, 22)}</small><button type='button' onClick={() => void this.restoreArchitectureVersion(version.revision)} disabled={version.revision === view.revision}>Restore</button></li>)}</ul>
                            <div className='renovatio-domain-compare'><label>From<select value={this.architectureCompareFrom} onChange={event => { this.architectureCompareFrom = Number(event.target.value); this.update(); }}>{this.architectureVersions.map(version => <option key={version.revision} value={version.revision}>REV {version.revision}</option>)}</select></label><label>To<select value={this.architectureCompareTo} onChange={event => { this.architectureCompareTo = Number(event.target.value); this.update(); }}>{this.architectureVersions.map(version => <option key={version.revision} value={version.revision}>REV {version.revision}</option>)}</select></label><button type='button' onClick={() => void this.compareArchitectureVersions()}>Compare</button></div>
                            {this.architectureComparison && <p className='renovatio-domain-diff'>Added {this.architectureComparison.added.length} · Removed {this.architectureComparison.removed.length} · Changed {this.architectureComparison.changed.length}</p>}</> : <p>No persisted architecture revisions yet.</p>}
                    </section>
                </aside>
            </div>}
            {this.architectureState === 'empty' && <p>No architecture canvas is available for this project.</p>}
            {this.architectureState === 'permission-denied' && <p>You do not have permission to inspect this architecture profile.</p>}
            {this.architectureState === 'error' && <p>Architecture canvas is unavailable; project navigation remains available.</p>}
        </section>;
    }

    protected renderArchitectureDiagramStage(view: WorkbenchArchitecture): React.ReactNode {
        const model = architectureToDiagram(view, this.ai?.items ?? []);
        const visibleModel = this.architectureSuggestionsOnly
            ? (() => {
                const ids = new Set(model.nodes
                    .filter(node => Number(node.data?.pendingSuggestionCount ?? 0) > 0)
                    .map(node => node.id));
                model.nodes.forEach(node => {
                    if (node.parentId && ids.has(node.id)) ids.add(node.parentId);
                });
                const nodes = model.nodes.filter(node => ids.has(node.id));
                return { nodes, edges: model.edges.filter(edge => ids.has(edge.source) && ids.has(edge.target)) };
            })()
            : model;
        return <section className='renovatio-architecture-stage renovatio-architecture-diagram-stage' aria-label='Editable architecture canvas'>
            <div className='renovatio-architecture-diagram-toolbar' role='group' aria-label='Architecture diagram filters'>
                <button type='button' aria-pressed={this.architectureSuggestionsOnly} onClick={() => { this.architectureSuggestionsOnly = !this.architectureSuggestionsOnly; this.update(); }}>Suggestions</button>
            </div>
            <div className='renovatio-architecture-flow-surface' aria-label='Architecture UML package diagram'>
                <DiagramCanvas
                    model={visibleModel}
                    onEvent={this.handleArchitectureDiagramEvent}
                    nodeTypes={{ architectureNode: ArchitectureNode }}
                    nodeTypeFor={() => 'architectureNode'}
                    edgeStyleFor={this.architectureEdgeStyle}
                    enablePrune
                />
            </div>
            <div className='renovatio-architecture-diagnostics' aria-label='Architecture dependency diagnostics'>
                {view.dependencyDiagnostics.length
                    ? view.dependencyDiagnostics.map((diagnostic, index) => <p key={`${diagnostic.code}:${index}`} className={`severity-${diagnostic.severity}`}>{diagnostic.fromLayer} → {diagnostic.toLayer}: {diagnostic.message}</p>)
                    : <p>No dependency diagnostics on the current graph.</p>}
            </div>
        </section>;
    }

    protected renderArchitectureTableStage(view: WorkbenchArchitecture, profile: ArchitectureProfileDraft, layers: readonly string[]): React.ReactNode {
        return <section className='renovatio-architecture-stage' aria-label='Editable architecture canvas'>
            <div className='renovatio-architecture-rail'>
                {layers.map(layer => <article key={layer} className={this.selectedArchitectureLayer === layer ? 'is-selected' : undefined}>
                    <button type='button' onClick={() => { this.selectedArchitectureLayer = layer; this.selectedArchitectureNodeId = null; this.update(); }} aria-selected={this.selectedArchitectureLayer === layer}><span>{layer}</span><strong>{profile.suffixes[layer] ?? 'Component'}</strong></button>
                    {(view.canvas.filter(node => node.layer === layer).slice(0, 5)).map(node => <div key={node.id} className='renovatio-architecture-node'><span>{node.kind}</span>{node.className}<small>{node.packageName}</small></div>)}
                </article>)}
            </div>
            <div className='renovatio-architecture-manifest' aria-label='Artifact and package manifest preview'><h3>Manifest preview</h3>
                {view.manifest.length ? <ol>{view.manifest.slice(0, 12).map(entry => <li key={entry.path}><code>{entry.path}</code><span>{entry.role} · {entry.layer}</span></li>)}</ol> : <p>No artifact manifest is available for this profile.</p>}
            </div>
        </section>;
    }

    protected renderShadowImpact(): React.ReactNode {
        const view = this.shadowImpact;
        const stages = view ? [view.source, view.domain, view.architecture] : [];
        return <section className='renovatio-shadow-impact' aria-label='Shadow diff and impact analysis'>
            <div className='renovatio-architecture-toolbar'>
                <strong>SHADOW IMPACT · {this.shadowImpactState.toUpperCase()}</strong>
                <button type='button' onClick={() => void this.loadShadowImpact()} disabled={this.shadowImpactState === 'loading'}>Refresh</button>
                <button type='button' onClick={() => this.exportShadowImpact()} disabled={!view}>Export impact report</button>
            </div>
            {view && <div className='renovatio-shadow-grid'>
                <section aria-label='Pipeline stages'>
                    <h3>COBOL → IR → DomainModel → Architecture → Java</h3>
                    <ol>{stages.map(stage => <li key={stage.name}>
                        <strong>{stage.name}</strong>
                        <span>REV {stage.revision} · {stage.itemCount} items · {stage.status}</span>
                        <code>{stage.hash.slice(0, 24)}…</code>
                    </li>)}</ol>
                    <p className='renovatio-domain-diff'>Report hash {view.canonicalHash}. Same sources, DomainModel and profile produce the same report.</p>
                </section>
                <section aria-label='Manifest diff before generation'>
                    <h3>Manifest diff before generate</h3>
                    <p>Added {view.diff.added.length} · Present {view.diff.changed.length} · Existing outside plan {view.diff.removed.length}</p>
                    <ol>{view.diff.added.slice(0, 8).map(path => <li key={path}><code>{path}</code><span>planned artifact</span></li>)}</ol>
                    {view.diff.unresolvedEvidence.length ? <p className='renovatio-domain-diff'>Unresolved evidence: {view.diff.unresolvedEvidence.join(', ')}</p> : <p className='renovatio-domain-diff'>All DomainModel evidence resolves to known source paths.</p>}
                </section>
                <section aria-label='Artifact impact links'>
                    <h3>Artifact impact links</h3>
                    <ol>{view.artifactImpacts.slice(0, 12).map(artifact => <li key={artifact.path}>
                        <code>{artifact.path}</code>
                        <span>{artifact.role} · {artifact.layer} · {artifact.status} · {artifact.determinism}</span>
                        <small>source {artifact.sourceRefs.join(', ') || 'none'} · domain {artifact.domainElementIds.join(', ') || 'none'}</small>
                    </li>)}</ol>
                </section>
                <section aria-label='Source impact links'>
                    <h3>Source impact</h3>
                    <ol>{view.sourceImpacts.slice(0, 12).map(source => <li key={source.sourcePath}>
                        <button type='button' onClick={() => this.navigateToSource(source.sourcePath)}>{source.sourcePath}</button>
                        <span>{source.kind} · {source.symbolCount} symbols · {source.artifactPaths.length} artifacts</span>
                    </li>)}</ol>
                </section>
            </div>}
            {this.shadowImpactState === 'empty' && <p>No shadow impact can be built until source or manifest data exists.</p>}
            {this.shadowImpactState === 'permission-denied' && <p>You do not have permission to inspect shadow impact reports.</p>}
            {this.shadowImpactState === 'error' && <p>Shadow impact analysis is unavailable; no files were generated.</p>}
        </section>;
    }

    protected renderGovernedAi(): React.ReactNode {
        const view = this.ai;
        return <section className='renovatio-governed-ai' aria-label='Governed AI agents and explainability'>
            <div className='renovatio-architecture-toolbar'>
                <strong>GOVERNED AI AGENTS · {this.aiState.toUpperCase()}</strong>
                <button type='button' onClick={() => void this.loadAi()} disabled={this.aiState === 'loading'}>Refresh</button>
            </div>
            {view && <div className='renovatio-ai-grid'>
                <section aria-label='Specialized AI agents'>
                    <h3>Specialized agents</h3>
                    <ol>{view.agents.map(agent => <li key={agent.id} className='renovatio-ai-card'>
                        <strong>{agent.name}</strong>
                        <span>{agent.purpose}</span>
                        <small>{agent.promptId} · {agent.promptVersion}</small>
                        <small>commands {agent.slashCommands.join(', ')}</small>
                        <small>context {agent.contextScopes.join(', ')}</small>
                    </li>)}</ol>
                </section>
                <section aria-label='Slash command catalog'>
                    <h3>Slash commands</h3>
                    <ol>{view.slashCommands.map(command => <li key={command.command} className={command.humanConfirmationRequired ? 'severity-warning' : ''}>
                        <code>{command.command}</code>
                        <span>{command.description}</span>
                        <small>{command.toolCall} · mutates: {String(command.mutates)} · human confirmation: {String(command.humanConfirmationRequired)}</small>
                    </li>)}</ol>
                </section>
                <section aria-label='Reproducible AI context'>
                    <h3>Context snapshot</h3>
                    <p className='renovatio-domain-diff'>Context hash {view.context.canonicalHash}. Responses can be reproduced from this hash, prompt id and prompt version.</p>
                    <ol>{view.context.sources.map(source => <li key={source.scope}>
                        <strong>{source.scope}</strong>
                        <span>{source.reference} · {source.itemCount} items · {source.status}</span>
                        <code>{source.hash ? `${source.hash.slice(0, 24)}…` : 'unavailable'}</code>
                    </li>)}</ol>
                </section>
                <section aria-label='Prompt catalog guardrails'>
                    <h3>Prompt catalog</h3>
                    <ol>{view.prompts.map(prompt => <li key={prompt.id}>
                        <strong>{prompt.id}</strong>
                        <span>{prompt.version} · agent {prompt.agentId}</span>
                        <small>variables {prompt.variables.join(', ')}</small>
                        <small>guardrails {prompt.guardrails.join(' · ')}</small>
                    </li>)}</ol>
                </section>
                <section aria-label='Reviewable AI suggestions'>
                    <h3>Reviewable suggestions</h3>
                    {(this.domain?.relationSuggestions ?? []).length > 0 && <ol aria-label='Domain relation suggestion history'>{this.domain?.relationSuggestions?.map(suggestion => <li key={suggestion.id} className='renovatio-ai-card'>
                        <strong>Domain relation · {suggestion.status}</strong>
                        <span>{suggestion.fromNodeId} → {suggestion.toNodeId} · {suggestion.evidenceField}</span>
                        <small>{suggestion.model}@{suggestion.modelRevision} · {suggestion.promptId} · source {suggestion.sourceHash.slice(0, 12)}…</small>
                        <button type='button' onClick={() => { this.selectDomainItem('node', suggestion.fromNodeId); this.activateArea('domain'); }}>Review in Domain</button>
                    </li>)}</ol>}
                    {view.items.length ? <ol>{view.items.map(item => <li key={item.id} className='renovatio-ai-card'>
                        <strong>{item.category} · {item.status}</strong>
                        <span>{item.question}</span>
                        <small>{item.source} · confidence {(item.confidence * 100).toFixed(0)}% · evidence {item.evidenceCount} · approval {item.approvalStatus}</small>
                        <p>{item.rationale}</p>
                        <div>
                            <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'accept')}>accept</button>
                            <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'fallback')}>fallback</button>
                            <button type='button' disabled={!this.isPendingAiItem(item)} onClick={() => void this.decideAiItem(item, 'reject')}>reject</button>
                        </div>
                    </li>)}</ol> : <p>No governed suggestions are available for this project.</p>}
                    <p className='renovatio-domain-diff'>AI never writes final files directly; accepted, edited or rejected suggestions must go through the human review controls in the owning workbench area.</p>
                </section>
                <section aria-label='AI audit trail and tool policy'>
                    <h3>Audit trail and tool policy</h3>
                    <p>Direct file writes: {String(view.toolPolicy.directFileWritesAllowed)} · Mutations require human confirmation: {String(view.toolPolicy.mutationsRequireHumanConfirmation)}</p>
                    <small>read tools {view.toolPolicy.allowedReadTools.join(', ')}</small>
                    <small>mutating tools {view.toolPolicy.mutatingTools.join(', ')}</small>
                    <ol>{view.auditTrail.slice(0, 8).map(event => <li key={event.id}>
                        <code>{event.suggestionId.slice(0, 12)}</code>
                        <span>{event.model} · {event.promptId} · {event.status} · {event.approvalStatus}</span>
                        <small>response {event.responseHash.slice(0, 24)}… · tools {event.toolCalls.join(', ')}</small>
                    </li>)}</ol>
                    {view.limits.map(limit => <p key={limit} className='renovatio-domain-diff'>{limit}</p>)}
                </section>
            </div>}
            {this.aiState === 'empty' && <p>No governed suggestions are available for this project.</p>}
            {this.aiState === 'permission-denied' && <p>You do not have permission to inspect AI suggestions or audit context.</p>}
            {this.aiState === 'error' && <p>Suggestion data is unavailable; no recommendation can be applied here.</p>}
        </section>;
    }

    protected renderChangeSets(): React.ReactNode {
        return <section className='renovatio-change-sets' aria-label='Reviewable change sets approval and rollback'>
            <div className='renovatio-architecture-toolbar'>
                <strong>CHANGE SETS · {this.changeSetState.toUpperCase()}</strong>
                <button type='button' onClick={() => void this.loadChangeSets()} disabled={this.changeSetState === 'loading'}>Refresh</button>
            </div>
            <p className='renovatio-domain-diff'>No mutating change can run until its diff has been viewed, the manifest hash is approved, and a user with modify permission confirms the action.</p>
            {this.changeSetNotice && <p>{this.changeSetNotice}</p>}
            {this.changeSetState === 'ready' && <div className='renovatio-change-grid'>
                {this.changeSets.map(changeSet => <article key={changeSet.id} className={`renovatio-change-card state-${changeSet.state}`}>
                    <header>
                        <strong>{changeSet.title}</strong>
                        <span>{changeSet.state}{changeSet.dangerous ? ' · dangerous' : ''}</span>
                    </header>
                    <p>Manifest {changeSet.manifestHash}</p>
                    <p>Approved manifest {changeSet.approvedManifestHash ?? 'not approved'}</p>
                    <section aria-label={`Diff for ${changeSet.id}`}>
                        <h3>Mandatory diff</h3>
                        <p>{changeSet.diff.summary}</p>
                        <ol>{changeSet.diff.files.map(file => <li key={file.path}>
                            <strong>{file.action} · {file.path}</strong>
                            <small>{file.beforeHash.slice(0, 24)}… → {file.afterHash.slice(0, 24)}…</small>
                            <code>{file.preview}</code>
                        </li>)}</ol>
                    </section>
                    <section aria-label={`Approval requirements for ${changeSet.id}`}>
                        <h3>Approval requirements</h3>
                        <p>{changeSet.diff.requiredBeforeApproval.join(' · ')}</p>
                        <p>Double confirmation phrases: APPROVE DANGEROUS CHANGE SET · APPLY APPROVED CHANGE SET · ROLL BACK APPLIED CHANGE SET</p>
                    </section>
                    <section aria-label={`Change set audit for ${changeSet.id}`}>
                        <h3>History</h3>
                        <ol>{changeSet.history.map(event => <li key={`${event.action}:${event.at}`}>
                            <strong>{event.action}</strong>
                            <span>{event.actor} · {event.at}</span>
                            <small>{event.reason} · {event.manifestHash.slice(0, 24)}…</small>
                        </li>)}</ol>
                    </section>
                    <div className='renovatio-change-actions'>
                        <button type='button' onClick={() => void this.changeSetAction(changeSet, 'submit-review')} disabled={changeSet.state !== 'draft'}>Submit review</button>
                        <button type='button' onClick={() => void this.changeSetAction(changeSet, 'approve')} disabled={changeSet.state !== 'review'}>Approve diff</button>
                        <button type='button' onClick={() => void this.changeSetAction(changeSet, 'reject')} disabled={!['draft', 'review'].includes(changeSet.state)}>Reject</button>
                        <button type='button' onClick={() => void this.changeSetAction(changeSet, 'apply')} disabled={changeSet.state !== 'approved'}>Apply approved manifest</button>
                        <button type='button' onClick={() => void this.changeSetAction(changeSet, 'rollback')} disabled={changeSet.state !== 'applied'}>Rollback</button>
                    </div>
                </article>)}
            </div>}
            {this.changeSetState === 'empty' && <p>No change sets have been proposed. AI suggestions remain proposal-only until converted into a change set.</p>}
            {this.changeSetState === 'permission-denied' && <p>You do not have permission to inspect change set history.</p>}
            {this.changeSetState === 'error' && <p>Change set data is unavailable; no workspace mutation was applied.</p>}
        </section>;
    }

    protected renderEquivalenceLab(): React.ReactNode {
        const lab = this.equivalence;
        return <section className='renovatio-equivalence-lab' aria-label='Integrated Equivalence Lab'>
            <div className='renovatio-architecture-toolbar'>
                <strong>EQUIVALENCE LAB · {this.equivalenceState.toUpperCase()}</strong>
                <button type='button' onClick={() => void this.loadEquivalence()} disabled={this.equivalenceState === 'loading'}>Refresh</button>
            </div>
            {this.equivalenceNotice && <p>{this.equivalenceNotice}</p>}
            {lab && <div className='renovatio-equivalence-grid'>
                <section aria-label='Equivalence fixture selector'>
                    <h3>Sources, cases, baseline and candidate</h3>
                    <ol>{lab.fixtures.map(fixture => <li key={fixture.id} className='renovatio-equivalence-card'>
                        <strong>{fixture.name}</strong>
                        <span>source {fixture.sourceId} · baseline {fixture.baselineId} · candidate {fixture.candidateId}</span>
                        <small>repeat hash {fixture.reproducibilityHash}</small>
                        <small>evidence {fixture.evidenceRefs.join(', ') || 'none'}</small>
                        <button type='button' onClick={() => void this.startEquivalenceRun(fixture)}>Run COBOL case in Theia</button>
                    </li>)}</ol>
                </section>
                <section aria-label='Generated target evidence'>
                    <h3>Generated targets</h3>
                    {lab.generatedTargets.length ? <ol>{lab.generatedTargets.map(target => <li key={target.id} className='renovatio-equivalence-card'>
                        <strong>{target.name}</strong>
                        <span>{target.id}</span>
                    </li>)}</ol> : <p>No generated target artifacts are linked to this equivalence view.</p>}
                </section>
                <section aria-label='Input editor for sequential files and DB2 responses'>
                    <h3>Inputs, sequential files and DB2 responses</h3>
                    {lab.fixtures.map(fixture => <article key={`${fixture.id}:inputs`} className='renovatio-equivalence-card'>
                        <strong>{fixture.id}</strong>
                        <p>Fields: {Object.entries(fixture.inputs.fields).map(([key, value]) => `${key}=${value}`).join(' · ') || 'none'}</p>
                        <p>Sequential files: {fixture.inputs.sequentialFiles.map(file => `${file.ddName}:${file.contentHash.slice(0, 18)}…`).join(' · ') || 'none'}</p>
                        <p>DB2 responses: {fixture.inputs.db2Responses.map(row => `${row.statementId}:${row.sqlState}`).join(' · ') || 'none'}</p>
                    </article>)}
                </section>
                <section aria-label='Async execution progress logs and cancellation'>
                    <h3>Async runs, progress, logs and cancellation</h3>
                    {lab.runs.length ? <ol>{lab.runs.map(run => <li key={run.id} className={`renovatio-equivalence-card state-${run.state}`}>
                        <strong>{run.fixtureId} · {run.state} · {run.progress}%</strong>
                        <span>commit {run.commit} · profile {run.profileHash} · change set {run.changeSetId}</span>
                        <small>baseline {run.baselineHash.slice(0, 24)}… · candidate {run.candidateHash.slice(0, 24)}… · report {run.reportHash.slice(0, 24)}…</small>
                        <p>{run.logs.join(' | ')}</p>
                        <div>
                            <button type='button' onClick={() => void this.repeatEquivalenceRun(run)}>Repeat exactly</button>
                            <button type='button' onClick={() => void this.cancelEquivalenceRun(run)} disabled={run.state === 'cancelled'}>Cancel run</button>
                            <button type='button' onClick={() => void this.exportEquivalenceReport(run)}>Export audited report</button>
                        </div>
                    </li>)}</ol> : <p>No runs yet. Select a fixture to execute COBOL/candidate equivalence without leaving Theia.</p>}
                </section>
                <section aria-label='State output file SQL comparison and divergences'>
                    <h3>Comparison and divergences</h3>
                    {lab.runs.flatMap(run => run.divergences.map(divergence => ({ run, divergence }))).length ? <ol>{lab.runs.flatMap(run => run.divergences.map(divergence => ({ run, divergence }))).map(({ run, divergence }) =>
                        <li key={`${run.id}:${divergence.id}`} className='renovatio-equivalence-card severity-warning'>
                            <strong>{divergence.kind} · {divergence.severity}</strong>
                            <span>{divergence.summary}</span>
                            <small>evidence {divergence.evidenceRef} · triage {divergence.triageStatus} · {divergence.triageReason}</small>
                            <div>
                                <button type='button' onClick={() => void this.triageEquivalenceDivergence(run, divergence, 'accepted-difference')}>Accept difference</button>
                                <button type='button' onClick={() => void this.triageEquivalenceDivergence(run, divergence, 'defect')}>Mark defect</button>
                                <button type='button' onClick={() => void this.triageEquivalenceDivergence(run, divergence, 'needs-ai-analysis')}>Ask AI analysis</button>
                            </div>
                        </li>)}</ol> : <p>No divergences have been recorded for the selected runs.</p>}
                </section>
                <section aria-label='Equivalence promotion gate and readiness'>
                    <h3>Promotion gate</h3>
                    <p>{lab.gate.status} · promotable: {String(lab.gate.promotable)} · {lab.gate.readinessReason}</p>
                    <ol>{lab.gate.blockers.map(blocker => <li key={blocker}>{blocker}</li>)}</ol>
                    <p>Gate blocks promotion when completed runs are missing or any divergence remains unaccepted.</p>
                </section>
                <section aria-label='Equivalence history linked to commit profile change set and hashes'>
                    <h3>Audit history</h3>
                    <ol>{lab.history.map(event => <li key={`${event.action}:${event.at}`}>
                        <strong>{event.action}</strong>
                        <span>{event.actor} · {event.targetId} · {event.at}</span>
                        <small>{event.reason} · {event.hash.slice(0, 24)}…</small>
                    </li>)}</ol>
                </section>
            </div>}
            {this.equivalenceState === 'empty' && <p>No fixtures, persisted evidence or generated targets are available. This is not an equivalence verdict.</p>}
            {this.equivalenceState === 'error' && <p>Equivalence Lab is unavailable; no comparison, triage or promotion can occur here.</p>}
        </section>;
    }

    protected renderArea(): React.ReactNode {
        const area = AREAS.find(candidate => candidate.id === this.activeArea) ?? AREAS[0];
        return <section className='renovatio-area-content' aria-labelledby='renovatio-area-heading'>
            <span className='renovatio-coordinate'>{area.coordinate}</span>
            <h2 id='renovatio-area-heading'>{this.activeArea === 'project' ? 'Project navigation' : area.label}</h2>
            {this.activeArea !== 'analysis' && <p>{area.summary}</p>}
            {this.activeArea !== 'analysis' && <article className='renovatio-asset-preview' aria-label='Selected shell context'>
                <span>{this.activeArea === 'project' ? 'SELECTED ASSET' : 'WORKBENCH AREA'}</span>
                <strong>{this.activeArea === 'project' ? this.selectedAsset : this.activeArea === 'domain' ? `DOMAINMODEL / REV ${this.domain?.revision ?? 0}` : this.activeArea === 'architecture' && this.architecture ? `ARCHITECTURE / REV ${this.architecture.revision}` : this.activeArea === 'shadow' && this.shadowImpact ? `SHADOW / ${this.shadowImpact.canonicalHash.slice(0, 22)}` : this.activeArea === 'equivalence' && this.equivalenceState === 'ready' ? `EQUIVALENCE LAB / GATE ${this.equivalence?.gate.status.toUpperCase() ?? 'UNKNOWN'}` : `${area.label.toUpperCase()} / READY FOR ADAPTER`}</strong>
                <p>{this.activeArea === 'project'
                    ? 'Source content remains inside the configured workspace boundary.'
                    : this.activeArea === 'architecture' && this.architecture ? 'Editable target architecture profile, shadow manifest and dependency validation are loaded from the governed backend contract.'
                        : this.activeArea === 'shadow' && this.shadowImpact ? 'Read-only impact report links planned artifacts back to source evidence before generation.'
                        : this.activeArea === 'equivalence' && this.equivalenceState === 'ready' ? 'Equivalence Lab can execute, repeat, cancel, triage divergences and export audited runs through the governed backend contract.'
                            : 'UI boundary is available; live data remains governed by the existing backend contract.'}</p>
            </article>}
            {this.activeArea === 'project' && <section className='renovatio-asset-editor' aria-label='Selected asset content'>
                <div><span>ADAPTER CONTENT · {this.assetContentState.toUpperCase()}</span>{this.selectedAssetWritable && <button type='button' onClick={() => void this.saveAsset()} disabled={this.assetContentState === 'saving'}>Save development target</button>}</div>
                <textarea value={this.assetContent} readOnly={!this.selectedAssetWritable} onChange={event => this.updateAssetContent(event)} aria-label={`${this.selectedAsset} content`} spellCheck={false} />
                <p>{this.selectedAssetWritable ? 'Temporary development mode: writing a generated target is enabled. It is not production authorization.' : 'Legacy source and evidence are read-only.'}</p>
            </section>}
            {this.activeArea === 'project' && this.renderSourceExplorer()}
            {this.activeArea === 'domain' && this.renderDomainEditor()}
            {this.activeArea === 'analysis' && (() => {
                const activeProject = this.projects.find(project => project.id === this.selectedProject);
                const scanRoot = this.analysisScanRoot || activeProject?.cobolScanRoot || activeProject?.workspacePath || '';
                const inventory = this.analysis?.inventory ?? {};
                const inventoryEntries = Object.entries(inventory);
                const inventoryTotal = inventoryEntries.reduce((total, [, count]) => total + Number(count), 0);
                const lastJob = this.analysisJob;
                const relationRun = (lastJob?.result as { relationSuggestions?: { queued: number; diagnostics: string[] } } | undefined)?.relationSuggestions;
                const jobDone = lastJob && ['COMPLETED', 'FAILED', 'CANCELLED'].includes(lastJob.status.toUpperCase());
                return <section className='renovatio-asset-editor renovatio-analysis-panel' aria-label='Analysis inventory'>
                    <div className='renovatio-analysis-header'>
                        <span>{this.analysisState === 'loading' ? 'ANALYSIS RUNNING' : 'ANALYSIS'}</span>
                        <button type='button' className='is-primary' onClick={() => void this.startAnalysis()} disabled={this.analysisState === 'loading' || this.analysisBusy || !!(this.analysisJob && ['PENDING', 'QUEUED', 'RUNNING'].includes(this.analysisJob.status.toUpperCase()))}>
                            {this.analysisState === 'loading' ? 'Analyzing...' : 'Analyze'}
                        </button>
                    </div>
                    <dl className='renovatio-analysis-meta'>
                        <div><dt>COBOL scan root</dt><dd><code>{scanRoot || 'Not configured'}</code></dd></div>
                        {lastJob && <div><dt>Last run</dt><dd>{lastJob.status} · {Math.round((lastJob.progress ?? 0) * 100)}%</dd></div>}
                    </dl>
                    {this.analysisNotice && <p role='status'>{this.analysisNotice}</p>}
                    {this.analysisBusy && <button type='button' onClick={() => void this.loadAnalysis()}>Retry loading analysis</button>}
                    {relationRun && <section aria-label='Relation suggestion diagnostics'>
                        <h3>Relation suggestions</h3>
                        <p>{relationRun.queued} proposal(s) queued for Domain review.</p>
                        {relationRun.diagnostics.length > 0 && <ul>{relationRun.diagnostics.map((diagnostic, index) => <li key={`${diagnostic}:${index}`}>{diagnostic}</li>)}</ul>}
                        {relationRun.queued > 0 && <button type='button' onClick={() => this.activateArea('domain')}>Review in Domain</button>}
                    </section>}
                    {this.analysisState === 'ready' && <div className='renovatio-analysis-results'>
                        {inventoryEntries.length ? <dl>{inventoryEntries.map(([category, count]) => <div key={category}><dt>{category}: </dt><dd>{count}</dd></div>)}</dl> : <p>No inventory categories were returned.</p>}
                        <p>{this.analysis?.runs.length ? `Persisted runs: ${this.analysis.runs.map(run => run.runId).join(', ')}` : 'No persisted runs for this project yet.'}</p>
                    </div>}
                    {this.analysisState === 'empty' && <p>{jobDone && inventoryTotal === 0
                        ? 'Analysis completed but found 0 COBOL programs, copybooks or JCL files. Check that the scan root points to the folder that contains your sources.'
                        : 'Run Analyze to inventory COBOL programs, copybooks and JCL from the configured scan root.'}</p>}
                    {this.analysisState === 'error' && <p>Analysis is unavailable. Check the scan root and API status.</p>}
                </section>;
            })()}
            {this.activeArea === 'architecture' && this.renderArchitectureCanvas()}
            {this.activeArea === 'shadow' && this.renderShadowImpact()}
            {this.activeArea === 'ai' && this.renderGovernedAi()}
            {this.activeArea === 'changes' && this.renderChangeSets()}
            {this.activeArea === 'equivalence' && this.renderEquivalenceLab()}
        </section>;
    }

    protected render(): React.ReactNode {
        const showProjectExplorer = this.activeArea === 'project';
        return <main className='renovatio-surface renovatio-shell' aria-labelledby='renovatio-workbench-heading'>
            <header className='renovatio-header renovatio-shell-header'>
                <span className='renovatio-kicker'>IDE SHELL · THEIA WORKBENCH</span>
                <h1 id='renovatio-workbench-heading'>RENOVATIO / CONTROL DECK</h1>
                <p>Navigate governed modernization evidence without leaving the Theia workbench.</p>
                <a className='renovatio-dashboard-link' href={this.dashboardUrl} target='_blank' rel='noreferrer'>Open administrative dashboard</a>
            </header>
            {this.shellBusy && <div className='renovatio-shell-recovery' role='alert'>The project database is temporarily busy in another process. Release the lock, then <button type='button' onClick={() => void this.loadProjects().then(() => this.update())}>Retry loading projects</button>.</div>}
            <div className={showProjectExplorer ? 'renovatio-shell-grid' : 'renovatio-shell-grid is-focused-area'}>
                <nav className='renovatio-activity-rail' aria-label='Renovatio activity areas'>
                    {AREAS.map(area => <button type='button' key={area.id} className={this.activeArea === area.id ? 'is-active' : undefined}
                        aria-pressed={this.activeArea === area.id} onClick={() => this.activateArea(area.id)}><span>{area.coordinate}</span>{area.label}</button>)}
                </nav>
                {showProjectExplorer && this.renderProjectExplorer()}
                {this.renderArea()}
            </div>
            <section className='renovatio-bottom-panel' aria-label='Workbench status panel'>
                <div><span>STATE</span><strong>{this.loading ? 'LOADING' : this.shellState.toUpperCase()}</strong></div>
                <div><span>PROJECT</span><strong>{this.selectedProject}</strong></div>
                <div><span>LAYOUT</span><strong>THEIA TABS + PANELS</strong></div>
            </section>
        </main>;
    }
}
