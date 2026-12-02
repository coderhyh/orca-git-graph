/* Git Graph 插件 worker 端存储层。
 *
 * 替代原 src/extensionState.ts 的 VS Code GlobalState / WorkspaceState(per-repo 状态、
 * 全局/工作区视图状态、lastActiveRepo)。使用 orca.storage(storage:own)以 JSON 键值读写:
 * 读取时与默认值浅合并,保证字段结构完整(对应原 getGlobalViewState 等的 Object.assign 合并)。
 */
import type { JsonValue } from 'orca';
import type { OrcaWorkerApi } from 'orca/worker';
import type { ErrorInfo, GitGraphViewGlobalState, GitGraphViewWorkspaceState, GitRepoSet, GitRepoState } from '../src/types';
import { BooleanOverride, FileViewType, RepoCommitOrdering } from '../src/types';

/** storage 键名。 */
const KEY_GLOBAL_VIEW_STATE = 'gg:globalState';
const KEY_WORKSPACE_VIEW_STATE = 'gg:workspaceState';
const KEY_REPO_STATES = 'gg:repoStates';
const KEY_LAST_ACTIVE_REPO = 'gg:lastActiveRepo';

/** per-repo 状态的默认值(移植自原 src/extensionState.ts 的 DEFAULT_REPO_STATE)。 */
export const DEFAULT_REPO_STATE: GitRepoState = {
	cdvDivider: 0.5,
	cdvHeight: 250,
	columnWidths: null,
	commitOrdering: RepoCommitOrdering.Default,
	fileViewType: FileViewType.Default,
	hideRemotes: [],
	includeCommitsMentionedByReflogs: BooleanOverride.Default,
	issueLinkingConfig: null,
	lastImportAt: 0,
	name: null,
	onlyFollowFirstParent: BooleanOverride.Default,
	onRepoLoadShowCheckedOutBranch: BooleanOverride.Default,
	onRepoLoadShowSpecificBranches: null,
	pullRequestConfig: null,
	showRemoteBranches: true,
	showRemoteBranchesV2: BooleanOverride.Default,
	showStashes: BooleanOverride.Default,
	showTags: BooleanOverride.Default,
	workspaceFolderIndex: null
};

const DEFAULT_GLOBAL_VIEW_STATE: GitGraphViewGlobalState = {
	alwaysAcceptCheckoutCommit: false,
	locale: 'en',
	issueLinkingConfig: null,
	pushTagSkipRemoteCheck: false
};

const DEFAULT_WORKSPACE_VIEW_STATE: GitGraphViewWorkspaceState = {
	findIsCaseSensitive: false,
	findIsRegex: false,
	findOpenCommitDetailsView: false
};


/* 基础读写封装 */

/**
 * 读取 storage 并归一化:Orca 对 storage.get 的返回可能是 null、{ value } 包装或裸 JSON 值。
 * 键不存在或读取失败时返回 null。
 */
async function readStorage(orca: OrcaWorkerApi, key: string): Promise<JsonValue | null> {
	const res = <JsonValue | null>(await orca.storage.get(key));
	if (res === null || res === undefined) return null;
	if (typeof res === 'object' && !Array.isArray(res)) {
		const keys = Object.keys(res);
		if (keys.length === 1 && keys[0] === 'value') {
			return (<{ value?: JsonValue | null }>res).value ?? null;
		}
	}
	return res;
}

/**
 * 读取 storage 中的一个 JSON 对象,并与默认值浅合并(默认字段优先补齐)。
 * 键不存在、值不是对象或读取失败时,返回默认值的副本。
 */
async function getJsonObject<T extends object>(orca: OrcaWorkerApi, key: string, defaults: T): Promise<T> {
	let stored: JsonValue | null = null;
	try {
		stored = await readStorage(orca, key);
	} catch {
		return Object.assign({}, defaults);
	}
	if (stored === null || typeof stored !== 'object' || Array.isArray(stored)) {
		return Object.assign({}, defaults);
	}
	return Object.assign({}, defaults, stored);
}

/**
 * 读取 storage 中的一个原始 JSON 值;键不存在或读取失败时返回 fallback。
 */
async function getRawValue<T extends JsonValue>(orca: OrcaWorkerApi, key: string, fallback: T): Promise<T> {
	try {
		const stored = await readStorage(orca, key);
		return stored === null ? fallback : <T>stored;
	} catch {
		return fallback;
	}
}

/**
 * 写入一个 JSON 值到 storage。失败时返回错误信息(对应原 updateGlobalState/updateWorkspaceState
 * 返回 ErrorInfo 的行为)。
 */
async function setJsonValue(orca: OrcaWorkerApi, key: string, value: unknown): Promise<ErrorInfo> {
	try {
		await orca.storage.set(key, value as JsonValue);
		return null;
	} catch {
		return 'Orca 无法保存 Git Graph 的状态数据。';
	}
}


/* Global View State(原 GlobalState Memento) */

/** 获取 Git Graph View 的全局视图状态。 */
export function getGlobalViewState(orca: OrcaWorkerApi): Promise<GitGraphViewGlobalState> {
	return getJsonObject(orca, KEY_GLOBAL_VIEW_STATE, DEFAULT_GLOBAL_VIEW_STATE);
}

/** 保存 Git Graph View 的全局视图状态(对应 setGlobalViewState 命令)。 */
export function setGlobalViewState(orca: OrcaWorkerApi, state: GitGraphViewGlobalState): Promise<ErrorInfo> {
	return setJsonValue(orca, KEY_GLOBAL_VIEW_STATE, state);
}


/* Workspace View State(原 WorkspaceState Memento) */

/** 获取 Git Graph View 的工作区视图状态。 */
export function getWorkspaceViewState(orca: OrcaWorkerApi): Promise<GitGraphViewWorkspaceState> {
	return getJsonObject(orca, KEY_WORKSPACE_VIEW_STATE, DEFAULT_WORKSPACE_VIEW_STATE);
}

/** 保存 Git Graph View 的工作区视图状态(对应 setWorkspaceViewState 命令)。 */
export function setWorkspaceViewState(orca: OrcaWorkerApi, state: GitGraphViewWorkspaceState): Promise<ErrorInfo> {
	return setJsonValue(orca, KEY_WORKSPACE_VIEW_STATE, state);
}


/* Repo States(per-repo 覆盖,原 WorkspaceState 的 repoStates) */

/** 获取存储的全部 per-repo 状态(不合并默认值)。 */
export async function getRepoStates(orca: OrcaWorkerApi): Promise<GitRepoSet> {
	return getJsonObject(orca, KEY_REPO_STATES, {});
}

/**
 * 保存一个仓库的状态(对应原 RepoManager.setRepoState:整体覆盖该 repo 的状态)。
 */
export async function setRepoState(orca: OrcaWorkerApi, repo: string, state: GitRepoState): Promise<ErrorInfo> {
	const states = await getRepoStates(orca);
	states[repo] = state;
	return setJsonValue(orca, KEY_REPO_STATES, states);
}

/**
 * 获取补齐默认字段后的仓库状态集合(对应原 ExtensionState.getRepos:
 * Object.assign({}, DEFAULT_REPO_STATE, savedState),name 始终为 null)。
 */
export async function getReposWithDefaults(orca: OrcaWorkerApi): Promise<GitRepoSet> {
	const states = await getRepoStates(orca);
	const output: GitRepoSet = {};
	Object.keys(states).forEach((repo) => {
		output[repo] = Object.assign({}, DEFAULT_REPO_STATE, states[repo], { name: null });
	});
	return output;
}


/* Last Active Repo(原 WorkspaceState 的 lastActiveRepo) */

/** 获取当前工作区最后活跃的仓库路径。 */
export function getLastActiveRepo(orca: OrcaWorkerApi): Promise<string | null> {
	return getRawValue(orca, KEY_LAST_ACTIVE_REPO, null);
}

/** 设置当前工作区最后活跃的仓库路径。 */
export function setLastActiveRepo(orca: OrcaWorkerApi, repo: string | null): Promise<ErrorInfo> {
	return setJsonValue(orca, KEY_LAST_ACTIVE_REPO, repo);
}
