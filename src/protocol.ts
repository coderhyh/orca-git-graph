/* Orca 插件 frame 与 worker 的通信契约。
 *
 * 命令沿用原 Git Graph 的消息协议:
 *   - 请求:GG.RequestMessage(command 字段 + 参数)作为 plugin.request 的 input
 *   - 响应:同名 command 的 GG.ResponseMessage(refreshId/结果/error)作为 handler 返回值
 * 已移除的 VS Code 专属命令(viewScm、openTerminal、viewDiff 系列、codeReview 等)不再支持;
 * openFile 改由 worker 调 host 的 editor.open 实现(打开工作区文件);
 * copyToClipboard、copyFilePath、openExternalUrl、showErrorMessage 由 frame 本地处理,不经过 worker。
 */
import type * as GG from './types';

/** frame 启动时向 worker 请求的初始数据(命令名 getBootstrap)。 */
export interface BootstrapData {
	readonly initialState: GG.GitGraphViewInitialState;
	readonly globalState: GG.GitGraphViewGlobalState;
	readonly workspaceState: GG.GitGraphViewWorkspaceState;
	/** 视图所属工作区(多仓库父文件夹)内的仓库,已排序;非多仓库场景为 undefined。下拉置顶分组用。 */
	readonly workspaceRepos?: ReadonlyArray<string>;
	/** 所属工作区的根路径,用于下拉分组标题;与 workspaceRepos 同时返回。 */
	readonly workspacePath?: string;
}

declare module 'orca' {
	interface PluginRequests {
		/* 命令名即 GG.RequestMessage['command'];input 为完整请求消息,output 为对应 GG.ResponseMessage。
		 * 另有 'getBootstrap':input { workspaceId?: string }(frame 的 workspace.readContext 结果,
		 * 用于默认选中打开来源项目对应的仓库),output BootstrapData。 */
	}

	interface PluginPanelEvents {
		/* worker 通知所有 frame 仓库数据已变化(保留给后续自动刷新使用)。 */
		'repo.refresh': { repo: string };
	}
}

export {};
