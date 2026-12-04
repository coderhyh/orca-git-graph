/* Git Graph 插件 worker 入口:注册全部 frame->worker 命令。
 * 命令编排在 handlers.ts(移植自原 src/gitGraphView.ts),git 操作在 src/git/(移植自原 src/dataSource.ts)。
 */
import type { OrcaWorkerApi } from 'orca/worker';
import type * as GG from '../src/types';
import { initLocale } from '../editor/i18n';
import { getBootstrap, getGlobalViewState, handleMessage, openGitGraphView, startCommitWatcher } from './handlers';

/** worker 支持的命令清单(与 web 端 sendMessage 的命令名一一对应)。 */
const COMMANDS: readonly string[] = [
	/* 数据读取 */
	'loadRepos',
	'loadRepoInfo',
	'loadCommits',
	'commitDetails',
	'compareCommits',
	'loadConfig',
	'tagDetails',
	'fetchAvatar',
	/* Git 操作 */
	'addRemote',
	'addTag',
	'applyStash',
	'branchFromStash',
	'checkoutBranch',
	'checkoutCommit',
	'cherrypickCommit',
	'cleanUntrackedFiles',
	'createArchive',
	'createBranch',
	'createPullRequest',
	'deleteBranch',
	'deleteRemote',
	'deleteRemoteBranch',
	'deleteTag',
	'deleteUserDetails',
	'dropCommit',
	'dropStash',
	'editRemote',
	'editUserDetails',
	'fetch',
	'fetchIntoLocalBranch',
	'merge',
	'openFile',
	'popStash',
	'pruneRemote',
	'pullBranch',
	'pushBranch',
	'pushStash',
	'pushTag',
	'rebase',
	'renameBranch',
	'resetFileToRevision',
	'resetToCommit',
	'revertCommit',
	/* 状态持久化 */
	'setGlobalViewState',
	'setWorkspaceViewState',
	'setRepoState',
];

/** 类型适配:orca.panels.handle 的键由空的 PluginRequests 推导,这里放宽为字符串命令。 */
function handleCommand(orca: OrcaWorkerApi, name: string, handler: (input: unknown) => Promise<unknown>): void {
	(orca.panels.handle as (n: string, h: (input: unknown) => Promise<unknown>) => void)(name, handler);
}

export default function activate(orca: OrcaWorkerApi): void {
	handleCommand(orca, 'getBootstrap', (input) => getBootstrap(orca, input as { workspaceId?: unknown }));
	// 「打开 Git Graph」命令(状态栏项 / 命令面板):在来源项目创建并打开以仓库名命名的视图文件
	orca.commands.register('git-graph.open', async () => {
		try {
			await openGitGraphView(orca);
		} catch (err) {
			// Orca only shows a generic failure toast, so keep the cause in the plugin log
			orca.log('git-graph.open failed: ' + (err instanceof Error ? err.message : String(err)));
			throw err;
		}
	});
	for (const command of COMMANDS) {
		handleCommand(orca, command, async (input) => handleMessage(orca, input as GG.RequestMessage));
	}
	startCommitWatcher(orca);
	// worker 侧语言初始化(与 frame 同源:globalState.locale),供 dataSource 等共享层生成翻译文案
	void (async () => {
		try {
			initLocale((await getGlobalViewState(orca)).locale ?? 'en');
		} catch { /* 保持默认 'en' */ }
	})();
}
