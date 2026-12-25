/* Git Graph(Orca 插件)frame 入口:
 * 1. 注入样式 2. 构建 #view 容器 3. 取初始数据并挂全局( initialState/globalState/workspaceState )
 * 4. 动态加载视图模块(view.ts,移植自原 web/main.ts)并初始化。
 */
import { request, getViewState, readWorkspaceContext } from './bridge';
import { initLocale } from './i18n';
import type { BootstrapData } from '../src/protocol';

function injectStyles(): void {
	// 样式合并自原 web/styles/*.css,变量已映射为 --orca-* 主题变量。
	fetch('./styles.css')
		.then((res) => {
			if (!res.ok) throw new Error(String(res.status));
			return res.text();
		})
		.then((css) => {
			const style = document.createElement('style');
			style.textContent = css;
			document.head.append(style);
		})
		.catch((err) => {
			console.error('[Git Graph] 样式加载失败:', err);
		});
}

function buildDom(): void {
	document.title = 'Git Graph';
	const view = document.createElement('div');
	view.id = 'view';
	document.body.append(view);
}

/** getBootstrap 的响应是否有效(bridge.request 失败时返回仅含 error 的降级对象,不含 initialState)。 */
function isBootstrapData(value: unknown): value is BootstrapData {
	return typeof value === 'object' && value !== null && 'initialState' in value && 'globalState' in value;
}

/**
 * 获取 bootstrap 数据。host 对 plugin.request 的 params.input 做 JsonValue 校验,
 * 含显式 `undefined` 属性的请求(如 folder workspace 无 workspaceId 时)会被拒
 * (`invalid_params: input: Invalid input`)且重试无效,故构造请求时剔除 undefined 字段;
 * 残余的瞬时校验失败再以退避重试兜底。
 */
async function requestBootstrapWithRetry(workspaceId: string | undefined, viewRepo: string | undefined): Promise<BootstrapData> {
	const msg = JSON.parse(JSON.stringify({ command: 'getBootstrap', workspaceId: workspaceId, repo: viewRepo })) as GG.RequestMessage;
	const delaysMs = [0, 400, 1000, 2000];
	let lastResult: unknown = null;
	for (let attempt = 0; attempt < delaysMs.length; attempt++) {
		if (delaysMs[attempt] > 0) await new Promise((resolve) => setTimeout(resolve, delaysMs[attempt]));
		lastResult = await request(msg);
		if (isBootstrapData(lastResult)) return lastResult;
		console.error(`[Git Graph] getBootstrap 第 ${attempt + 1} 次尝试失败:`, JSON.stringify(lastResult));
	}
	throw new Error('getBootstrap 多次重试后仍失败: ' + JSON.stringify(lastResult));
}

/** 视图文件内容里记录的仓库路径(视图文件为 `{"plugin":"git-graph","repo":"<path>"}`),解析失败返回 undefined。 */
async function readViewFileRepo(): Promise<string | undefined> {
	try {
		const doc = await orca.document?.get();
		if (doc === undefined || doc.content.kind !== 'text') return undefined;
		const parsed = JSON.parse(doc.content.text) as { repo?: unknown };
		return typeof parsed.repo === 'string' && parsed.repo !== '' ? parsed.repo : undefined;
	} catch {
		return undefined;
	}
}

async function bootstrap(): Promise<void> {
	try {
		injectStyles();
		buildDom();

		// 读取打开来源的 workspace,让 worker 默认选中该项目对应的仓库
		// (folder workspace 聚焦时可能没有 workspaceId,此时由 worker 退回最近使用的仓库)
		const context = await readWorkspaceContext();
		const workspaceId = typeof context?.workspaceId === 'string' && context.workspaceId !== '' ? context.workspaceId : undefined;
		const viewRepo = await readViewFileRepo();
		const boot = await requestBootstrapWithRetry(workspaceId, viewRepo);
		const globalWindow = window as unknown as Record<string, unknown>;
		globalWindow.initialState = boot.initialState;
		globalWindow.globalState = boot.globalState;
		globalWindow.workspaceState = boot.workspaceState;
		globalWindow.workspaceRepos = boot.workspaceRepos ?? null;
		globalWindow.workspacePath = boot.workspacePath ?? null;

		const viewState = await getViewState();

		// 语言:以持久化的全局状态初始化(默认 'en',工作区视图状态不含 locale,直接取 globalState)
		initLocale((globalState as GG.GitGraphViewGlobalState).locale ?? 'en');

		// 页签标题由 view.ts 的 loadRepo 流程设置为仓库名(此处不 import utils,避免 ESM 循环引用)
		const { init } = await import('./view');
		init(viewState);
	} catch (err) {
		console.error('[Git Graph] 初始化失败:', err);
		const errorElem = document.createElement('pre');
		errorElem.style.cssText = 'margin:24px;color:var(--orca-destructive,#f14c4c);font:13px var(--orca-font-mono,monospace);white-space:pre-wrap;';
		errorElem.textContent = 'Git Graph 初始化失败:\n' + (err instanceof Error ? (err.stack ?? err.message) : String(err));
		document.body.append(errorElem);
	}
}

import type * as GG from '../src/types';

void bootstrap();
