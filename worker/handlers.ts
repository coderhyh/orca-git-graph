/* Git Graph 插件 worker 端命令编排层。
 *
 * 移植自原 src/gitGraphView.ts 的 respondToMessage(消息分发)与 getHtmlForWebview(initialState 组装),
 * 替代原 WebviewPanel 消息通道:每个命令接收 GG.RequestMessage,返回同名 GG.ResponseMessage。
 * 视图配置改为固定默认值(无 VS Code 设置系统);头像不访问网络,由 email 本地生成 SVG;
 * 状态持久化见 ./storage.ts;仓库列表来自 orca.host.call('workspace.list')。
 */
import * as cp from 'child_process';
import { createHash } from 'crypto';
import * as fs from 'fs';
import { initLocale } from '../editor/i18n';
import type { OrcaWorkerApi } from 'orca/worker';
import * as path from 'path';
import { DataSource, GitConfigKey } from '../src/git/dataSource';
import type { GitCommitDetailsData } from '../src/git/dataSource';
import { UNCOMMITTED, resolveGitExecutable } from '../src/git/utils';
import type { GitExecutable } from '../src/git/utils';
import { buildGitInvocation, isWslPath, toHostPath } from '../src/git/wsl';
import { pathFromWorkspaceId } from '../src/workspaceId';
import type { BootstrapData } from '../src/protocol';
import {
	CommitDetailsViewLocation,
	CommitOrdering,
	DateFormatType,
	FileViewType,
	GitConfigLocation,
	GitPushBranchMode,
	GitResetMode,
	GraphStyle,
	GraphUncommittedChangesStyle,
	PullRequestProvider,
	RepoDropdownOrder,
	TagType
} from '../src/types';
import type * as GG from '../src/types';
import {
	DEFAULT_REPO_STATE,
	getGlobalViewState,
	getLastActiveRepo,
	getRepoStates,
	getWorkspaceViewState,
	setGlobalViewState,
	setLastActiveRepo,
	setRepoState,
	setWorkspaceViewState
} from './storage';

/* 供 worker/main.ts 使用(worker 侧 i18n 初始化需要读取持久化的语言偏好) */
export { getGlobalViewState } from './storage';

/* 模块级状态 */

/** DataSource 实例(activate 后首次使用时惰性创建)。 */
let dataSource: DataSource | null = null;
/** 解析出的 Git 可执行文件(activate 后首次使用时惰性解析,仅解析一次)。 */
let gitExecutable: GitExecutable | null = null;
let gitExecutableResolved = false;
/** 当前打开的仓库(对应原 GitGraphView.currentRepo,变化时记录 lastActiveRepo)。 */
let currentRepo: string | null = null;
/**
 * Workspace ids seen through `workspace.readContext`. `workspace.list` omits workspaces of remote
 * runtimes (e.g. WSL) for a worker on the Windows host, so these ids are merged into the repo list.
 */
const contextWorkspaceIds = new Set<string>();
/** The most recently remembered context workspace (used when a frame cannot name its workspace). */
let lastContextWorkspaceId: string | null = null;

/** Remember a workspace id reported by `workspace.readContext` so its repository can be listed. */
function rememberContextWorkspace(workspaceId: string | null): void {
	if (workspaceId === null || workspaceId === '') return;
	contextWorkspaceIds.add(workspaceId);
	lastContextWorkspaceId = workspaceId;
}
/** 原 GitGraphView 维护的 refreshId 起点值(bootstrap 返回,前端自行递增)。 */
let loadRepoInfoRefreshId = 0;
let loadCommitsRefreshId = 0;


/**
 * Resolve the Git executable once (lazily after activate) and return it; NULL when none is available.
 */
async function ensureGitExecutable(orca: OrcaWorkerApi): Promise<GitExecutable | null> {
	if (!gitExecutableResolved) {
		try {
			gitExecutable = await resolveGitExecutable();
		} catch {
			gitExecutable = null; // 未找到 Git 可执行文件;DataSource 以 null 初始化,git 调用将报错
		}
		gitExecutableResolved = true;
		orca.log(gitExecutable === null
			? '未找到可用的 Git 可执行文件,Git Graph 的 git 操作将无法执行。'
			: '使用 Git 可执行文件: ' + gitExecutable.path + ' (版本 ' + gitExecutable.version + ')'
				+ (gitExecutable.wslDistro !== null ? ' [WSL: ' + gitExecutable.wslDistro + ']' : ''));
	}
	return gitExecutable;
}

/** WSL distro used to reach POSIX repository paths from a Windows host; NULL when not applicable. */
async function getWslDistro(orca: OrcaWorkerApi): Promise<string | null> {
	return (await ensureGitExecutable(orca))?.wslDistro ?? null;
}

/** Path module matching the repository path style (POSIX for WSL paths on a Windows host). */
function pathApiFor(repoPath: string): path.PlatformPath {
	return isWslPath(repoPath) ? path.posix : path;
}

/**
 * 获取 DataSource 实例(activate 后首次使用时惰性创建并解析 Git 可执行文件)。
 */
async function getDataSource(orca: OrcaWorkerApi): Promise<DataSource> {
	if (dataSource === null) {
		dataSource = new DataSource(await ensureGitExecutable(orca));
	}
	return dataSource;
}


/* 仓库列表(替代原 RepoManager) */

/**
 * 检查路径是否为 git 仓库:.git 目录(普通仓库)或 .git 文件(worktree / 子模块)都算。
 */
function isGitRepoPath(repoPath: string, wslDistro: string | null): boolean {
	try {
		fs.statSync(toHostPath(pathApiFor(repoPath).join(repoPath, '.git'), wslDistro));
		return true;
	} catch {
		return false;
	}
}

/**
 * 从 Orca 的工作区列表组装已知仓库集合:每个含 .git 的 workspace 路径作为一个仓库,
 * per-repo 状态取存储的覆盖值并补齐默认字段(name 始终为 null,对应原 GitRepoSet[name]=null)。
 */
async function listRepos(orca: OrcaWorkerApi): Promise<{ repos: GG.GitRepoSet; repoPathByWorkspaceId: Record<string, string> }> {
	const repos: GG.GitRepoSet = {};
	const repoPathByWorkspaceId: Record<string, string> = {};
	const workspaceRows: { id?: string; path: string }[] = [];
	try {
		const result = await orca.host.call('workspace.list');
		for (const workspace of result.workspaces) {
			workspaceRows.push({ id: workspace.id, path: workspace.path });
		}
	} catch {
		// host 调用失败时仍继续,使用 readContext 记下的工作区
	}
	const listedIds = new Set(workspaceRows.map((row) => row.id));
	for (const workspaceId of contextWorkspaceIds) {
		const workspacePath = pathFromWorkspaceId(workspaceId);
		if (workspacePath !== null && !listedIds.has(workspaceId)) {
			workspaceRows.push({ id: workspaceId, path: workspacePath });
		}
	}
	const savedStates = await getRepoStates(orca);
	const wslDistro = await getWslDistro(orca);
	for (const row of workspaceRows) {
		const repoPath = row.path;
		if (typeof repoPath !== 'string' || repoPath === '' || !isGitRepoPath(repoPath, wslDistro)) continue;
		repos[repoPath] = Object.assign({}, DEFAULT_REPO_STATE, typeof savedStates[repoPath] !== 'undefined' ? savedStates[repoPath] : {}, { name: null });
		if (typeof row.id === 'string' && row.id !== '') repoPathByWorkspaceId[row.id] = repoPath;
	}
	return { repos, repoPathByWorkspaceId };
}


/* 视图配置(固定默认值,替代原 src/config.ts 读取 VS Code 设置) */

/**
 * GitGraphViewConfig 的完整默认值(字段对照 src/types.ts,数值对照 src/config.ts 各设置的默认值)。
 * fetchAvatars 固定为 false:Orca 版头像不访问网络,由 fetchAvatar 命令本地生成。
 */
const DEFAULT_VIEW_CONFIG: GG.GitGraphViewConfig = {
	commitDetailsView: {
		autoCenter: true,
		fileTreeCompactFolders: true,
		fileViewType: FileViewType.Tree,
		location: CommitDetailsViewLocation.Inline
	},
	commitOrdering: CommitOrdering.Date,
	contextMenuActionsVisibility: {
		branch: { checkout: true, rename: true, delete: true, merge: true, rebase: true, push: true, viewIssue: true, createPullRequest: true, createArchive: true, selectInBranchesDropdown: true, unselectInBranchesDropdown: true, copyName: true },
		commit: { addTag: true, createBranch: true, checkout: true, cherrypick: true, revert: true, drop: true, merge: true, rebase: true, reset: true, copyHash: true, copySubject: true },
		commitDetailsViewFile: { viewDiff: true, viewFileAtThisRevision: true, viewDiffWithWorkingFile: true, openFile: true, markAsReviewed: true, markAsNotReviewed: true, resetFileToThisRevision: true, copyAbsoluteFilePath: true, copyRelativeFilePath: true },
		remoteBranch: { checkout: true, delete: true, fetch: true, merge: true, pull: true, viewIssue: true, createPullRequest: true, createArchive: true, selectInBranchesDropdown: true, unselectInBranchesDropdown: true, copyName: true },
		stash: { apply: true, createBranch: true, pop: true, drop: true, copyName: true, copyHash: true },
		tag: { viewDetails: true, delete: true, push: true, createArchive: true, copyName: true },
		uncommittedChanges: { stash: true, reset: true, clean: true, openSourceControlView: true }
	},
	customBranchGlobPatterns: [],
	customEmojiShortcodeMappings: [],
	customPullRequestProviders: [],
	dateFormat: { type: DateFormatType.DateAndTime, iso: false },
	defaultColumnVisibility: { author: true, commit: true, date: true },
	dialogDefaults: {
		addTag: { pushToRemote: false, type: TagType.Annotated },
		applyStash: { reinstateIndex: false },
		cherryPick: { noCommit: false, recordOrigin: false },
		createBranch: { checkout: false },
		deleteBranch: { forceDelete: false },
		fetchIntoLocalBranch: { forceFetch: false },
		fetchRemote: { prune: false, pruneTags: false },
		general: { referenceInputSpaceSubstitution: null },
		merge: { noCommit: false, noFastForward: true, squash: false },
		popStash: { reinstateIndex: false },
		pullBranch: { noFastForward: false, squash: false },
		rebase: { ignoreDate: true, interactive: false },
		resetCommit: { mode: GitResetMode.Mixed },
		resetUncommitted: { mode: GitResetMode.Mixed },
		stashUncommittedChanges: { includeUntracked: true }
	},
	enhancedAccessibility: false,
	fetchAndPrune: false,
	fetchAndPruneTags: false,
	fetchAvatars: false,
	graph: {
		colours: ['#0085d9', '#d9008f', '#00d90a', '#d98500', '#a300d9', '#ff0000', '#00d9cc', '#e138e8', '#85d900', '#dc5b23', '#6f24d6', '#ffcc00'],
		style: GraphStyle.Rounded,
		grid: { x: 16, y: 24, offsetX: 16, offsetY: 12, expandY: 250 },
		uncommittedChanges: GraphUncommittedChangesStyle.OpenCircleAtTheUncommittedChanges
	},
	includeCommitsMentionedByReflogs: false,
	initialLoadCommits: 300,
	keybindings: { find: 'f', refresh: 'r', scrollToHead: 'h', scrollToStash: 's' },
	loadMoreCommits: 100,
	loadMoreCommitsAutomatically: true,
	markdown: true,
	mute: { commitsNotAncestorsOfHead: false, mergeCommits: true },
	onlyFollowFirstParent: false,
	onRepoLoad: { scrollToHead: false, showCheckedOutBranch: false, showSpecificBranches: [] },
	referenceLabels: { branchLabelsAlignedToGraph: false, combineLocalAndRemoteBranchLabels: true, tagLabelsOnRight: false },
	repoDropdownOrder: RepoDropdownOrder.WorkspaceFullPath,
	showRemoteBranches: true,
	showStashes: true,
	showTags: true
};


/* 头像本地生成(替代原 AvatarManager 的网络抓取) */

/**
 * 转义 XML 特殊字符(SVG 文本内容安全)。
 */
function escapeXml(text: string): string {
	return text.replace(/[<>&"']/g, (ch) => {
		switch (ch) {
			case '<': return '&lt;';
			case '>': return '&gt;';
			case '&': return '&amp;';
			case '"': return '&quot;';
			default: return '&apos;';
		}
	});
}

/**
 * 由 email 生成稳定的头像 SVG(data:image/svg+xml;base64):
 * email 哈希(FNV-1a)决定色相,显示 1-2 个首字母。不访问网络。
 */
function generateAvatarImageDataUri(email: string): string {
	let hash = 0x811c9dc5;
	for (let i = 0; i < email.length; i++) {
		hash ^= email.charCodeAt(i);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	const hue = hash % 360;
	const localPart = email.indexOf('@') > 0 ? email.substring(0, email.indexOf('@')) : email;
	const words = localPart.split(/[._\-+]+/).filter((word) => word.length > 0);
	const initials = (words.length >= 2 ? words[0][0] + words[1][0] : (localPart.length > 0 ? localPart.substring(0, 2) : email.substring(0, 1))).toUpperCase();
	const svg = '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64" viewBox="0 0 64 64">'
		+ '<rect width="64" height="64" fill="hsl(' + hue + ',52%,42%)"/>'
		+ '<text x="32" y="41" font-family="sans-serif" font-size="28" font-weight="600" fill="hsla(' + hue + ',100%,92%,0.9)" text-anchor="middle">' + escapeXml(initials) + '</text>'
		+ '</svg>';
	return 'data:image/svg+xml;base64,' + Buffer.from(svg, 'utf8').toString('base64');
}


/* Pull Request URL 构造(移植自原 src/utils.ts 的 createPullRequest,去除 VS Code 打开动作) */

/**
 * 按 Pull Request 配置构造创建 PR 的 URL。
 */
function constructPullRequestUrl(config: GG.PullRequestConfig, sourceOwner: string, sourceRepo: string, sourceBranch: string): string {
	let templateUrl: string;
	switch (config.provider) {
		case PullRequestProvider.Bitbucket:
			templateUrl = '$1/$2/$3/pull-requests/new?source=$2/$3::$4&dest=$5/$6::$8';
			break;
		case PullRequestProvider.Custom:
			templateUrl = config.custom.templateUrl;
			break;
		case PullRequestProvider.GitHub:
			templateUrl = '$1/$5/$6/compare/$8...$2:$4';
			break;
		default: // PullRequestProvider.GitLab
			templateUrl = '$1/$2/$3/-/merge_requests/new?merge_request[source_branch]=$4&merge_request[target_branch]=$8'
				+ (config.destProjectId !== '' ? '&merge_request[target_project_id]=$7' : '');
			break;
	}
	const urlFieldValues = [
		config.hostRootUrl,
		sourceOwner, sourceRepo, sourceBranch,
		config.destOwner, config.destRepo, config.destProjectId, config.destBranch
	];
	return templateUrl.replace(/\$([1-8])/g, (_, index) => urlFieldValues[parseInt(index, 10) - 1]);
}

/**
 * 构造 Pull Request URL 并放入提示信息。shell.openExternal 只允许 frame 调用(需要用户手势),
 * worker 无法直接打开浏览器,把 URL 放入错误信息,由用户手动打开(前端也可本地化处理)。
 */
function openPullRequestUrl(config: GG.PullRequestConfig, sourceOwner: string, sourceRepo: string, sourceBranch: string): Promise<GG.ErrorInfo> {
	const url = constructPullRequestUrl(config, sourceOwner, sourceRepo, sourceBranch);
	return Promise.resolve('请在浏览器中访问以下地址,完成 Pull Request 的创建: ' + url);
}


/* Bootstrap */

/**
 * 组装 frame 启动所需的初始数据(对应原 getHtmlForWebview 中的 initialState/globalState/workspaceState)。
 */
export async function getBootstrap(orca: OrcaWorkerApi, input?: { workspaceId?: unknown }): Promise<BootstrapData> {
	// 在此同步点初始化 worker 侧语言(getBootstrap 是每个页签打开的必经首请求,先于一切文案生成,
	// 避免 activate 的异步初始化与首个 loadCommits 竞态导致 worker 侧文案(如"未提交的变更")语言错误)
	try {
		initLocale((await getGlobalViewState(orca)).locale ?? 'en');
	} catch { /* 保持默认 'en' */ }
	// 打开 Git Graph 页签的来源 workspace 优先作为默认仓库(来自 frame 的 workspace.readContext)
	const requestedWorkspaceId = typeof input?.workspaceId === 'string' ? input.workspaceId : lastContextWorkspaceId;
	rememberContextWorkspace(requestedWorkspaceId);
	const { repos, repoPathByWorkspaceId } = await listRepos(orca);
	const resolvedRepo = requestedWorkspaceId !== null ? repoPathByWorkspaceId[requestedWorkspaceId] : undefined;
	const sourceRepo = resolvedRepo !== undefined && resolvedRepo in repos ? resolvedRepo : null;
	return {
		initialState: {
			config: DEFAULT_VIEW_CONFIG,
			lastActiveRepo: sourceRepo !== null ? sourceRepo : await getLastActiveRepo(orca),
			loadViewTo: null,
			repos: repos,
			loadRepoInfoRefreshId: loadRepoInfoRefreshId,
			loadCommitsRefreshId: loadCommitsRefreshId
		},
		globalState: await getGlobalViewState(orca),
		workspaceState: await getWorkspaceViewState(orca)
	};
}


/**
 * 「打开 Git Graph」命令:在当前聚焦项目的 .git/graph-view/ 下创建(或复用)
 * 以仓库名命名的 .gitgraph 文件,并用 editor.open 打开——页签即显示 "仓库名.gitgraph"。
 */
export async function openGitGraphView(orca: OrcaWorkerApi): Promise<void> {
	const context = (await orca.host.call('workspace.readContext')) as { workspaceId?: string } | null;
	const workspaceId = typeof context?.workspaceId === 'string' ? context.workspaceId : null;
	if (workspaceId === null) {
		throw new Error('没有聚焦的项目,请先在侧边栏选中一个项目。');
	}
	rememberContextWorkspace(workspaceId);
	const { repos, repoPathByWorkspaceId } = await listRepos(orca);
	const repoPath = repoPathByWorkspaceId[workspaceId];
	if (repoPath === undefined || !(repoPath in repos)) {
		throw new Error('当前项目不是 Git 仓库,无法打开 Git Graph。');
	}
	const repoName = repoPath.endsWith('/') ? repoPath.slice(0, -1) : repoPath;
	const slashIdx = repoName.lastIndexOf('/');
	const displayName = slashIdx >= 0 ? repoName.slice(slashIdx + 1) : repoName;
	// 常规仓库:.git 是目录,视图文件放 .git/graph-view/;git worktree 的 .git 是文件(ENOTDIR),
	// 此时放仓库根的 .gitgraph-view/ 并向主仓库 info/exclude 追加忽略,保持 git 状态干净
	// 路径按仓库风格拼接(WSL 仓库用 POSIX),仅在调用 fs 时转换为宿主机可访问的路径
	const wslDistro = await getWslDistro(orca);
	const repoPathApi = pathApiFor(repoPath);
	const hostPath = (p: string) => toHostPath(p, wslDistro);
	let viewDir = repoPathApi.join(repoPath, '.git', 'graph-view');
	let fileKey = displayName;
	try {
		if (!fs.statSync(hostPath(repoPathApi.join(repoPath, '.git'))).isDirectory()) {
			viewDir = repoPathApi.join(repoPath, '.gitgraph-view');
			fileKey = displayName + '.' + createHash('sha256').update(repoPath).digest('hex').slice(0, 8);
			ensureWorktreeExclude(repoPath, wslDistro);
		}
	} catch { /* .git 缺失时 listRepos 已拦截,此处防御 */ }
	fs.mkdirSync(hostPath(viewDir), { recursive: true });
	const filePath = repoPathApi.join(viewDir, fileKey + '.gitgraph');
	fs.writeFileSync(hostPath(filePath), JSON.stringify({ plugin: 'git-graph', repo: repoPath }, null, '\t') + '\n');
	await orca.host.call('editor.open', { workspaceId: workspaceId, path: repoPathApi.relative(repoPath, filePath) });
}

/**
 * worktree 场景:解析 .git 文件的 gitdir(形如 <主仓库>/.git/worktrees/<名>),
 * 向主仓库 .git/info/exclude 追加 /.gitgraph-view/,使视图目录在所有检出中保持 git 忽略。
 * info/exclude 仅本机生效、不进版本库;写入失败时静默跳过(视图文件仍可用,只是出现在 git 状态里)。
 */
function ensureWorktreeExclude(repoPath: string, wslDistro: string | null): void {
	try {
		const repoPathApi = pathApiFor(repoPath);
		const content = fs.readFileSync(toHostPath(repoPathApi.join(repoPath, '.git'), wslDistro), 'utf8');
		const m = /^gitdir:\s*(.+)$/m.exec(content);
		if (m === null) return;
		const mainGitDir = m[1].trim().replace(/\/worktrees\/[^/]+$/, '');
		if (!/\/\.git$/.test(mainGitDir)) return;
		const infoDir = repoPathApi.join(mainGitDir, 'info');
		fs.mkdirSync(toHostPath(infoDir, wslDistro), { recursive: true });
		const excludePath = toHostPath(repoPathApi.join(infoDir, 'exclude'), wslDistro);
		let existing = '';
		try {
			existing = fs.readFileSync(excludePath, 'utf8');
		} catch { /* 文件不存在则新建 */ }
		if (existing.split(/\r?\n/).some((line) => line.trim() === '/.gitgraph-view/')) return;
		fs.appendFileSync(excludePath, (existing !== '' && !existing.endsWith('\n') ? '\n' : '') + '/.gitgraph-view/\n');
	} catch { /* 静默:忽略规则写入失败不影响打开功能 */ }
}


/* 自动刷新:定期检查当前仓库的 HEAD/stash 是否变化,变化时广播 repo.refresh(对应原版的仓库文件监视)。 */

const COMMIT_POLL_INTERVAL_MS = 5000;

/**
 * 启动当前仓库的提交变化监视。worker 常驻运行期间每 5 秒读取一次 HEAD 指向与 stash 列表,
 * 与上次签名不同(新提交/检出/合并/变基/贮藏增删)则向所有打开的 Git Graph 页签广播 repo.refresh。
 * 局限:在仓库外打 tag 等不移 HEAD 的操作不会触发刷新。
 */
export function startCommitWatcher(orca: OrcaWorkerApi): void {
	let lastSignature: { repo: string; value: string } | null = null;
	setInterval(() => {
		void (async () => {
			const repo = currentRepo;
			if (typeof repo !== 'string' || repo === '') return;
			const value = await readRepoSignature(await ensureGitExecutable(orca), repo);
			if (value === null) return;
			if (lastSignature !== null && lastSignature.repo === repo && lastSignature.value !== value) {
				orca.panels.post('repo.refresh', { repo: repo });
			}
			lastSignature = { repo: repo, value: value };
		})();
	}, COMMIT_POLL_INTERVAL_MS);
}

/** 读取仓库的变化签名(HEAD 指向 + stash 列表);仓库不可读(如空仓库)时返回 null。 */
async function readRepoSignature(git: GitExecutable | null, repo: string): Promise<string | null> {
	if (git === null) return null;
	const head = await execGit(git, repo, ['rev-parse', 'HEAD']);
	if (head === null) return null;
	const stashes = await execGit(git, repo, ['stash', 'list', '--format=%H']);
	return head + '\n' + (stashes ?? '');
}

/** 在仓库目录执行 git 命令并返回 stdout;失败(命令不存在/空仓库等)返回 null。 */
function execGit(git: GitExecutable, repo: string, args: string[]): Promise<string | null> {
	const invocation = buildGitInvocation(git.path, args, repo, git.wslDistro);
	return new Promise((resolve) => {
		cp.execFile(invocation.command, invocation.args, { cwd: invocation.cwd, maxBuffer: 1024 * 1024, windowsHide: true }, (err, stdout) => {
			resolve(err === null ? stdout.toString() : null);
		});
	});
}


/* 消息分发(移植自原 src/gitGraphView.ts 的 respondToMessage) */

/**
 * 处理 frame 发来的请求消息,返回同名的响应消息。
 * 原版依赖 VS Code 的分支(dialog.prompt、repoFileWatcher、source control)已由前端处理,这里只做 git 调用与状态存取。
 */
export async function handleMessage(orca: OrcaWorkerApi, msg: GG.RequestMessage): Promise<GG.ResponseMessage> {
	switch (msg.command) {
		/* ---------- 数据读取 ---------- */

		case 'loadRepos': {
			// 仓库列表每次由 workspace.list 现算(自动覆盖原 checkReposExist 的存在性检查),msg.check 无需单独处理。
			const { repos } = await listRepos(orca);
			return {
				command: 'loadRepos',
				repos: repos,
				lastActiveRepo: await getLastActiveRepo(orca),
				loadViewTo: null
			};
		}

		case 'loadRepoInfo': {
			const ds = await getDataSource(orca);
			const repoInfo = await ds.getRepoInfo(msg.repo, msg.showRemoteBranches, msg.showStashes, msg.hideRemotes);
			let isRepo = true;
			if (repoInfo.error) {
				// 发生错误时,确认仓库是否仍然存在
				isRepo = (await ds.repoRoot(msg.repo)) !== null;
				if (!isRepo) repoInfo.error = null; // 由仓库不存在导致的错误,清除错误信息
			}
			loadRepoInfoRefreshId = msg.refreshId;
			if (msg.repo !== currentRepo) {
				currentRepo = msg.repo;
				void setLastActiveRepo(orca, msg.repo);
			}
			return {
				command: 'loadRepoInfo',
				refreshId: msg.refreshId,
				...repoInfo,
				isRepo: isRepo
			};
		}

		case 'loadCommits': {
			const ds = await getDataSource(orca);
			// 编排:先 getRepoInfo 获取最新 stashes(原版由前端缓存传入,Orca 版由 worker 统一获取);
			// remotes / hideRemotes 仍按请求参数传入。
			const repoInfo = await ds.getRepoInfo(msg.repo, msg.showRemoteBranches, true, msg.hideRemotes);
			const stashes = repoInfo.error ? msg.stashes : repoInfo.stashes;
			loadCommitsRefreshId = msg.refreshId;
			return {
				command: 'loadCommits',
				refreshId: msg.refreshId,
				onlyFollowFirstParent: msg.onlyFollowFirstParent,
				...await ds.getCommits(msg.repo, msg.branches, msg.maxCommits, msg.showTags, msg.showRemoteBranches, msg.includeCommitsMentionedByReflogs, msg.onlyFollowFirstParent, msg.commitOrdering, msg.remotes, msg.hideRemotes, stashes)
			};
		}

		case 'commitDetails': {
			const ds = await getDataSource(orca);
			const details: GitCommitDetailsData = msg.commitHash === UNCOMMITTED
				? await ds.getUncommittedDetails(msg.repo)
				: msg.stash === null
					? await ds.getCommitDetails(msg.repo, msg.commitHash, msg.hasParents)
					: await ds.getStashDetails(msg.repo, msg.commitHash, msg.stash);
			return {
				command: 'commitDetails',
				...details,
				avatar: msg.avatarEmail !== null ? generateAvatarImageDataUri(msg.avatarEmail) : null,
				codeReview: null, // Code Review 随 VS Code 专属流程移除,恒为 null
				refresh: msg.refresh
			};
		}

		case 'compareCommits': {
			const ds = await getDataSource(orca);
			return {
				command: 'compareCommits',
				commitHash: msg.commitHash,
				compareWithHash: msg.compareWithHash,
				...await ds.getCommitComparison(msg.repo, msg.fromHash, msg.toHash),
				codeReview: null, // Code Review 随 VS Code 专属流程移除,恒为 null
				refresh: msg.refresh
			};
		}

		case 'loadConfig': {
			const ds = await getDataSource(orca);
			return {
				command: 'loadConfig',
				repo: msg.repo,
				...await ds.getConfig(msg.repo, msg.remotes)
			};
		}

		case 'tagDetails': {
			const ds = await getDataSource(orca);
			return {
				command: 'tagDetails',
				tagName: msg.tagName,
				commitHash: msg.commitHash,
				...await ds.getTagDetails(msg.repo, msg.tagName)
			};
		}

		case 'fetchAvatar': {
			// 不访问网络:由 email 本地生成稳定的 SVG 头像。
			return {
				command: 'fetchAvatar',
				email: msg.email,
				image: generateAvatarImageDataUri(msg.email)
			};
		}

		/* ---------- Git 操作 ---------- */

		case 'addRemote': {
			const ds = await getDataSource(orca);
			return { command: 'addRemote', error: await ds.addRemote(msg.repo, msg.name, msg.url, msg.pushUrl, msg.fetch) };
		}

		case 'addTag': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [await ds.addTag(msg.repo, msg.tagName, msg.commitHash, msg.type, msg.message, msg.force)];
			if (errorInfos[0] === null && msg.pushToRemote !== null) {
				errorInfos.push(...await ds.pushTag(msg.repo, msg.tagName, [msg.pushToRemote], msg.commitHash, msg.pushSkipRemoteCheck));
			}
			return {
				command: 'addTag',
				repo: msg.repo,
				tagName: msg.tagName,
				pushToRemote: msg.pushToRemote,
				commitHash: msg.commitHash,
				errors: errorInfos
			};
		}

		case 'applyStash': {
			const ds = await getDataSource(orca);
			return { command: 'applyStash', error: await ds.applyStash(msg.repo, msg.selector, msg.reinstateIndex) };
		}

		case 'branchFromStash': {
			const ds = await getDataSource(orca);
			return { command: 'branchFromStash', error: await ds.branchFromStash(msg.repo, msg.selector, msg.branchName) };
		}

		case 'checkoutBranch': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [await ds.checkoutBranch(msg.repo, msg.branchName, msg.remoteBranch)];
			if (errorInfos[0] === null && msg.pullAfterwards !== null) {
				errorInfos.push(await ds.pullBranch(msg.repo, msg.pullAfterwards.branchName, msg.pullAfterwards.remote, msg.pullAfterwards.createNewCommit, msg.pullAfterwards.squash));
			}
			return {
				command: 'checkoutBranch',
				pullAfterwards: msg.pullAfterwards,
				errors: errorInfos
			};
		}

		case 'checkoutCommit': {
			const ds = await getDataSource(orca);
			return { command: 'checkoutCommit', error: await ds.checkoutCommit(msg.repo, msg.commitHash) };
		}

		case 'cherrypickCommit': {
			const ds = await getDataSource(orca);
			// 原版在 noCommit 时追加 viewScm()(打开 VS Code 源代码管理视图)——Orca 版移除该分支。
			const errorInfos: GG.ErrorInfo[] = [await ds.cherrypickCommit(msg.repo, msg.commitHash, msg.parentIndex, msg.recordOrigin, msg.noCommit)];
			return { command: 'cherrypickCommit', errors: errorInfos };
		}

		case 'cleanUntrackedFiles': {
			const ds = await getDataSource(orca);
			return { command: 'cleanUntrackedFiles', error: await ds.cleanUntrackedFiles(msg.repo, msg.directories) };
		}

		case 'createArchive': {
			// 原版先弹出保存对话框再导出;文件保存对话框(files.saveAs)只能由 frame 的用户手势触发,
			// worker 无法复现,故此功能在 worker 端不可用,返回提示。
			return { command: 'createArchive', error: '在 Orca 插件中暂不支持导出仓库归档(需要文件保存对话框)。' };
		}

		case 'createBranch': {
			const ds = await getDataSource(orca);
			return { command: 'createBranch', errors: await ds.createBranch(msg.repo, msg.branchName, msg.commitHash, msg.checkout, msg.force) };
		}

		case 'createPullRequest': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [msg.push ? await ds.pushBranch(msg.repo, msg.sourceBranch, msg.sourceRemote, true, GitPushBranchMode.Normal) : null];
			if (errorInfos[0] === null) {
				errorInfos.push(await openPullRequestUrl(msg.config, msg.sourceOwner, msg.sourceRepo, msg.sourceBranch));
			}
			return {
				command: 'createPullRequest',
				push: msg.push,
				errors: errorInfos
			};
		}

		case 'deleteBranch': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [await ds.deleteBranch(msg.repo, msg.branchName, msg.forceDelete)];
			if (errorInfos[0] === null) {
				for (let i = 0; i < msg.deleteOnRemotes.length; i++) {
					errorInfos.push(await ds.deleteRemoteBranch(msg.repo, msg.branchName, msg.deleteOnRemotes[i]));
				}
			}
			return {
				command: 'deleteBranch',
				repo: msg.repo,
				branchName: msg.branchName,
				deleteOnRemotes: msg.deleteOnRemotes,
				errors: errorInfos
			};
		}

		case 'deleteRemote': {
			const ds = await getDataSource(orca);
			return { command: 'deleteRemote', error: await ds.deleteRemote(msg.repo, msg.name) };
		}

		case 'deleteRemoteBranch': {
			const ds = await getDataSource(orca);
			return { command: 'deleteRemoteBranch', error: await ds.deleteRemoteBranch(msg.repo, msg.branchName, msg.remote) };
		}

		case 'deleteTag': {
			const ds = await getDataSource(orca);
			return { command: 'deleteTag', error: await ds.deleteTag(msg.repo, msg.tagName, msg.deleteOnRemote) };
		}

		case 'deleteUserDetails': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [];
			if (msg.name) {
				errorInfos.push(await ds.unsetConfigValue(msg.repo, GitConfigKey.UserName, msg.location));
			}
			if (msg.email) {
				errorInfos.push(await ds.unsetConfigValue(msg.repo, GitConfigKey.UserEmail, msg.location));
			}
			return { command: 'deleteUserDetails', errors: errorInfos };
		}

		case 'dropCommit': {
			const ds = await getDataSource(orca);
			return { command: 'dropCommit', error: await ds.dropCommit(msg.repo, msg.commitHash) };
		}

		case 'dropStash': {
			const ds = await getDataSource(orca);
			return { command: 'dropStash', error: await ds.dropStash(msg.repo, msg.selector) };
		}

		case 'editRemote': {
			const ds = await getDataSource(orca);
			return { command: 'editRemote', error: await ds.editRemote(msg.repo, msg.nameOld, msg.nameNew, msg.urlOld, msg.urlNew, msg.pushUrlOld, msg.pushUrlNew) };
		}

		case 'editUserDetails': {
			const ds = await getDataSource(orca);
			const errorInfos: GG.ErrorInfo[] = [
				await ds.setConfigValue(msg.repo, GitConfigKey.UserName, msg.name, msg.location),
				await ds.setConfigValue(msg.repo, GitConfigKey.UserEmail, msg.email, msg.location)
			];
			if (errorInfos[0] === null && errorInfos[1] === null) {
				if (msg.deleteLocalName) {
					errorInfos.push(await ds.unsetConfigValue(msg.repo, GitConfigKey.UserName, GitConfigLocation.Local));
				}
				if (msg.deleteLocalEmail) {
					errorInfos.push(await ds.unsetConfigValue(msg.repo, GitConfigKey.UserEmail, GitConfigLocation.Local));
				}
			}
			return { command: 'editUserDetails', errors: errorInfos };
		}

		case 'fetch': {
			const ds = await getDataSource(orca);
			return { command: 'fetch', error: await ds.fetch(msg.repo, msg.name, msg.prune, msg.pruneTags) };
		}

		case 'fetchIntoLocalBranch': {
			const ds = await getDataSource(orca);
			return { command: 'fetchIntoLocalBranch', error: await ds.fetchIntoLocalBranch(msg.repo, msg.remote, msg.remoteBranch, msg.localBranch, msg.force) };
		}

		case 'merge': {
			const ds = await getDataSource(orca);
			return { command: 'merge', actionOn: msg.actionOn, error: await ds.merge(msg.repo, msg.obj, msg.actionOn, msg.createNewCommit, msg.squash, msg.noCommit) };
		}

		case 'openFile': {
			// 用 host 的 editor.open 在 Orca 编辑器页签中打开工作区文件(hash 参数为原版协议兼容保留,未使用)
			const { repoPathByWorkspaceId } = await listRepos(orca);
			const workspaceId = Object.keys(repoPathByWorkspaceId).find((id) => repoPathByWorkspaceId[id] === msg.repo) ?? null;
			if (workspaceId === null) {
				return { command: 'openFile', error: '无法定位仓库对应的项目,请确认该仓库仍在 Orca 的项目列表中。' };
			}
			try {
				await orca.host.call('editor.open', { workspaceId: workspaceId, path: msg.filePath });
			} catch (err) {
				return { command: 'openFile', error: err instanceof Error ? err.message : String(err) };
			}
			return { command: 'openFile', error: null };
		}

		case 'popStash': {
			const ds = await getDataSource(orca);
			return { command: 'popStash', error: await ds.popStash(msg.repo, msg.selector, msg.reinstateIndex) };
		}

		case 'pruneRemote': {
			const ds = await getDataSource(orca);
			return { command: 'pruneRemote', error: await ds.pruneRemote(msg.repo, msg.name) };
		}

		case 'pullBranch': {
			const ds = await getDataSource(orca);
			return { command: 'pullBranch', error: await ds.pullBranch(msg.repo, msg.branchName, msg.remote, msg.createNewCommit, msg.squash) };
		}

		case 'pushBranch': {
			const ds = await getDataSource(orca);
			return {
				command: 'pushBranch',
				willUpdateBranchConfig: msg.willUpdateBranchConfig,
				errors: await ds.pushBranchToMultipleRemotes(msg.repo, msg.branchName, msg.remotes, msg.setUpstream, msg.mode)
			};
		}

		case 'pushStash': {
			const ds = await getDataSource(orca);
			return { command: 'pushStash', error: await ds.pushStash(msg.repo, msg.message, msg.includeUntracked) };
		}

		case 'pushTag': {
			const ds = await getDataSource(orca);
			return {
				command: 'pushTag',
				repo: msg.repo,
				tagName: msg.tagName,
				remotes: msg.remotes,
				commitHash: msg.commitHash,
				errors: await ds.pushTag(msg.repo, msg.tagName, msg.remotes, msg.commitHash, msg.skipRemoteCheck)
			};
		}

		case 'rebase': {
			const ds = await getDataSource(orca);
			return { command: 'rebase', actionOn: msg.actionOn, interactive: msg.interactive, error: await ds.rebase(msg.repo, msg.obj, msg.actionOn, msg.ignoreDate, msg.interactive) };
		}

		case 'renameBranch': {
			const ds = await getDataSource(orca);
			return { command: 'renameBranch', error: await ds.renameBranch(msg.repo, msg.oldName, msg.newName) };
		}

		case 'resetFileToRevision': {
			const ds = await getDataSource(orca);
			return { command: 'resetFileToRevision', error: await ds.resetFileToRevision(msg.repo, msg.commitHash, msg.filePath) };
		}

		case 'resetToCommit': {
			const ds = await getDataSource(orca);
			return { command: 'resetToCommit', error: await ds.resetToCommit(msg.repo, msg.commit, msg.resetMode) };
		}

		case 'revertCommit': {
			const ds = await getDataSource(orca);
			return { command: 'revertCommit', error: await ds.revertCommit(msg.repo, msg.commitHash, msg.parentIndex) };
		}

		/* ---------- 状态持久化 ---------- */

		case 'setGlobalViewState': {
			return { command: 'setGlobalViewState', error: await setGlobalViewState(orca, msg.state) };
		}

		case 'setWorkspaceViewState': {
			return { command: 'setWorkspaceViewState', error: await setWorkspaceViewState(orca, msg.state) };
		}

		case 'setRepoState': {
			// 原版无响应消息(repoManager.setRepoState 后不回复);Orca 版 request 需要响应,补一个含 error 字段的结构。
			return { command: 'setRepoState', error: await setRepoState(orca, msg.repo, msg.state) } as unknown as GG.ResponseMessage;
		}

		default:
			// 命令清单由 worker/main.ts 的 COMMANDS 限定,不应出现未知命令
			throw new Error('未知的命令: ' + (<GG.BaseMessage>msg).command);
	}
}
