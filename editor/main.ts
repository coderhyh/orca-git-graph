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

async function bootstrap(): Promise<void> {
	try {
		injectStyles();
		buildDom();

		// 读取打开来源的 workspace,让 worker 默认选中该项目对应的仓库
		const context = await readWorkspaceContext();
		const boot = (await request({ command: 'getBootstrap', workspaceId: context?.workspaceId } as unknown as GG.RequestMessage)) as unknown as BootstrapData;
		const globalWindow = window as unknown as Record<string, unknown>;
		globalWindow.initialState = boot.initialState;
		globalWindow.globalState = boot.globalState;
		globalWindow.workspaceState = boot.workspaceState;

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
